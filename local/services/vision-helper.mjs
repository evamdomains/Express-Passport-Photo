/**
 * Runs `local/vision/main.swift`, the on-device helper behind the PhotoRoom and
 * Rekognition stand-ins. It is compiled once with Apple's own compiler and kept
 * in <dataDir>/bin until its source changes.
 */
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

const SOURCE = fileURLToPath(new URL('../vision/main.swift', import.meta.url));
const COMPILE_TIMEOUT_MS = 180_000;
/** Usually 1-2 s, but macOS prepares its models on first use, which takes longer. */
const RUN_TIMEOUT_MS = 60_000;

/** `code` is `no_person`, `invalid_image`, `unavailable` or `internal`. */
export class VisionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'VisionError';
    this.code = code;
  }
}

/** One build per data directory, shared by everyone who asks while it runs. */
const helpers = new Map();

/**
 * Compile the helper if needed. Resolves to:
 *   segment(image: Uint8Array): Promise<Buffer>   transparent PNG, same upright size
 *   faces(image: Uint8Array): Promise<object[]>   see `Face` in main.swift
 */
export function ensureVisionHelper({ dataDir, log = console }) {
  const key = path.resolve(dataDir);
  if (!helpers.has(key)) {
    const pending = build(key, log).then(createHelper);
    helpers.set(key, pending);
    // A failure (say, Xcode tools missing) must not stick once it's been fixed.
    pending.catch(() => helpers.delete(key));
  }
  return helpers.get(key);
}

async function build(dataDir, log) {
  if (process.platform !== 'darwin') {
    throw new VisionError('unavailable', 'Local photo processing uses Apple\'s Vision framework, so it only works on a Mac.');
  }
  const hash = createHash('sha256').update(await readFile(SOURCE)).digest('hex').slice(0, 16);
  const binDir = path.join(dataDir, 'bin');
  const binary = path.join(binDir, `vision-helper-${hash}`);
  if (await exists(binary)) return binary;

  log.info('[vision] Compiling the photo helper (only needed once)…');
  await mkdir(binDir, { recursive: true });
  // Build under another name, then rename: a half-written binary is never used.
  const partial = path.join(binDir, `building-${randomUUID()}`);
  try {
    await run('xcrun', ['swiftc', '-O', SOURCE, '-o', partial], { timeout: COMPILE_TIMEOUT_MS });
    await rename(partial, binary);
  } catch (err) {
    await rm(partial, { force: true });
    throw compileError(err);
  }
  for (const name of await readdir(binDir)) {
    if (name.startsWith('vision-helper-') && name !== path.basename(binary)) {
      await rm(path.join(binDir, name), { force: true });
    }
  }
  return binary;
}

function compileError(err) {
  const output = `${err.stderr ?? ''}`.trim();
  if (err.code === 'ENOENT' || /invalid active developer path|unable to find utility|no developer tools/i.test(output)) {
    return new VisionError(
      'unavailable',
      'Apple\'s command line tools are missing. Run `xcode-select --install` in Terminal, finish the installer, then try again.',
    );
  }
  if (/license/i.test(output)) {
    return new VisionError('unavailable', 'Accept the Xcode licence first: run `sudo xcodebuild -license` in Terminal, then try again.');
  }
  return new VisionError('unavailable', `Could not compile local/vision/main.swift:\n${output || err.message}`);
}

const exists = (file) => stat(file).then(() => true, () => false);

function createHelper(binary) {
  return {
    segment: (image) => withInput(image, async (input, dir) => {
      const output = path.join(dir, 'output.png');
      await runHelper(binary, ['segment', input, output]);
      return readFile(output);
    }),
    faces: (image) => withInput(image, async (input) => JSON.parse(await runHelper(binary, ['faces', input])).faces),
  };
}

/** Lend `use` the photo as a private temp file, and always delete it afterwards. */
async function withInput(image, use) {
  const dir = await mkdtemp(path.join(tmpdir(), 'passport-vision-')); // mode 0700
  try {
    const input = path.join(dir, 'input');
    await writeFile(input, image, { mode: 0o600 });
    return await use(input, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function runHelper(binary, args) {
  try {
    const { stdout } = await run(binary, args, { timeout: RUN_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 });
    return stdout;
  } catch (err) {
    if (err.killed) throw new VisionError('internal', `Photo processing took longer than ${RUN_TIMEOUT_MS / 1000} seconds`);
    throw reportedError(err);
  }
}

/** The helper's own {"code","message"}, which is the last thing it prints. */
function reportedError(err) {
  const stderr = `${err.stderr ?? ''}`.trim();
  try {
    const { code, message } = JSON.parse(stderr.split('\n').at(-1));
    return new VisionError(code, message);
  } catch {
    return new VisionError('internal', `The photo helper crashed: ${stderr || err.message}`);
  }
}
