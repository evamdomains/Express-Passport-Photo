/**
 * Background removal and face detection on this Mac's Vision framework, exercised
 * over HTTP with a real multipart upload and the real AWS SDK.
 *
 *   node --test local/__tests__/vision.test.mjs
 */
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DetectFacesCommand, DetectLabelsCommand, RekognitionClient } from '@aws-sdk/client-rekognition';
import sharp from 'sharp';
import { listen } from '../services/http.mjs';
import { createPhotoRoomService } from '../services/photoroom.mjs';
import { createRekognitionService } from '../services/rekognition.mjs';
import { ensureVisionHelper } from '../services/vision-helper.mjs';

const IMAGES = fileURLToPath(new URL('../../public/images/backgrounds/', import.meta.url));
const sample = (name) => path.join(IMAGES, name);
/** One portrait cut out of a contact sheet, enlarged to roughly passport size. */
const portrait = (sheet, left, top, width, height) =>
  sharp(sample(sheet)).extract({ left, top, width, height }).resize({ width: 700 }).png().toBuffer();

const quiet = { info() {}, error() {} };

describe('vision services', { skip: process.platform !== 'darwin' && 'needs macOS' }, () => {
  let dataDir, server, client, originalTmp, selfie, cutout;

  const segment = async (image) => {
    const form = new FormData();
    form.append('image_file', new Blob([image], { type: 'image/jpeg' }), 'photo.jpg');
    return fetch(`${server.url}/photoroom/v1/segment`, { method: 'POST', headers: { 'x-api-key': 'local' }, body: form });
  };
  const rgba = (image) => sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const detect = async (image) =>
    (await client.send(new DetectFacesCommand({ Image: { Bytes: image }, Attributes: ['ALL'] }))).FaceDetails;

  before(async () => {
    dataDir = await mkdtemp(path.join(tmpdir(), 'vision-test-'));
    originalTmp = process.env.TMPDIR;
    process.env.TMPDIR = dataDir; // so leftover temp photos can be spotted
    server = await listen([createPhotoRoomService({ dataDir, log: quiet }), createRekognitionService({ dataDir, log: quiet })], { log: quiet });
    process.env.AWS_ENDPOINT_URL_REKOGNITION = `${server.url}/rekognition`;
    client = new RekognitionClient({ region: 'us-east-1', credentials: { accessKeyId: 'local', secretAccessKey: 'local' } });

    // A man in a room with a plant, a lamp and a bookshelf.
    selfie = await sharp(sample('1.png')).removeAlpha().png().toBuffer();
    const response = await segment(selfie);
    assert.equal(response.status, 200, await response.clone().text().catch(() => ''));
    assert.equal(response.headers.get('content-type'), 'image/png');
    cutout = Buffer.from(await response.arrayBuffer());
  });

  after(async () => {
    client?.destroy();
    await server?.close();
    delete process.env.AWS_ENDPOINT_URL_REKOGNITION;
    if (originalTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = originalTmp;
    await rm(dataDir, { recursive: true, force: true });
  });

  it('compiles the helper once and shares it between callers', async () => {
    const [a, b] = await Promise.all([ensureVisionHelper({ dataDir, log: quiet }), ensureVisionHelper({ dataDir, log: quiet })]);
    assert.equal(a, b);
    const binaries = await readdir(path.join(dataDir, 'bin'));
    assert.equal(binaries.length, 1);
    assert.match(binaries[0], /^vision-helper-[0-9a-f]{16}$/);
  });

  describe('background removal', () => {
    it('keeps the size, clears the room and leaves the person untouched', async () => {
      const [before, result] = await Promise.all([rgba(selfie), rgba(cutout)]);
      const { width, height } = before.info;
      assert.deepEqual([result.info.width, result.info.height], [width, height]);
      const at = ({ data }, x, y) => [...data.subarray((Math.floor(y * height) * width + Math.floor(x * width)) * 4).subarray(0, 4)];

      // Top corners, picture frame, plant, lamp: gone, and no colour left behind.
      for (const [x, y] of [[0, 0], [0.999, 0], [0.2, 0.35], [0.1, 0.7], [0.83, 0.55]]) {
        assert.deepEqual(at(result, x, y), [0, 0, 0, 0], `background at ${x},${y}`);
      }
      // Forehead, nose, chin, shirt, and the very last row: exactly the original pixels.
      for (const [x, y] of [[0.48, 0.38], [0.48, 0.52], [0.48, 0.68], [0.5, 0.92], [0.5, 0.9999]]) {
        assert.deepEqual(at(result, x, y), at(before, x, y), `person at ${x},${y}`);
      }
    });

    it('has nothing opaque above the hair', async () => {
      // Same rule as measureCrownYNorm in src/lib/sharp-utils.ts.
      const { data, info } = await sharp(cutout).extractChannel(3).raw().toBuffer({ resolveWithObject: true });
      const opaqueIn = (y) => data.subarray(y * info.width, (y + 1) * info.width).filter((a) => a > 40).length;
      let crown = 0;
      while (opaqueIn(crown) < info.width * 0.02) crown++;
      assert.ok(Math.abs(crown / info.height - 0.17) < 0.015, `crown at ${crown / info.height}`);
      for (let y = 0; y < crown - 10; y++) assert.equal(opaqueIn(y), 0, `speck in row ${y}`);
    });

    for (const [orientation, turn] of [[3, 180], [6, 270], [8, 90]]) {
      it(`turns a photo with EXIF orientation ${orientation} upright`, async () => {
        const stored = await sharp(selfie).rotate(turn).withMetadata({ orientation }).jpeg({ quality: 95 }).toBuffer();
        const [upright, result] = await Promise.all([rgba(cutout), segment(stored).then((r) => r.arrayBuffer()).then(rgba)]);
        assert.deepEqual([result.info.width, result.info.height], [upright.info.width, upright.info.height]);
        let difference = 0;
        for (let i = 3; i < upright.data.length; i += 4) difference += Math.abs(upright.data[i] - result.data[i]);
        assert.ok(difference / (upright.data.length / 4) < 2, 'the silhouette is in the same place');
      });
    }

    it('drops a chair behind the person', async () => {
      const scene = (people) => sharp(Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="1400"><rect width="1400" height="1400" fill="#c9bfae"/>
         <rect x="330" y="430" width="740" height="970" rx="60" fill="#6d452a" stroke="#3a2413" stroke-width="20"/></svg>`,
      )).composite(people).jpeg({ quality: 92 }).toBuffer();

      const response = await segment(await scene([{ input: cutout, left: 188, top: 343 }]));
      const { data, info } = await rgba(await response.arrayBuffer());
      const alpha = (x, y) => data[(y * info.width + x) * 4 + 3];
      assert.equal(alpha(380, 600), 0, 'chair, left of the head');
      assert.equal(alpha(1020, 600), 0, 'chair, right of the head');
      assert.equal(alpha(680, 900), 255, 'face');

      const empty = await segment(await scene([]));
      assert.equal(empty.status, 422);
      assert.equal((await empty.json()).error.code, 'no_person');
    });

    it('explains bad requests', async () => {
      const garbage = await segment(Buffer.from('not an image'));
      assert.equal(garbage.status, 400);
      assert.equal((await garbage.json()).error.code, 'invalid_image');

      const missing = await fetch(`${server.url}/photoroom/v1/segment`, { method: 'POST', body: new FormData() });
      assert.equal(missing.status, 400);
      assert.equal((await missing.json()).error.code, 'missing_image');
    });

    it('handles a 12-megapixel photo promptly', async (t) => {
      const big = await sharp(selfie).resize(3000, 4000, { fit: 'cover' }).jpeg({ quality: 92 }).toBuffer();
      const start = performance.now();
      const response = await segment(big);
      const { width, height } = await sharp(await response.arrayBuffer()).metadata();
      const seconds = (performance.now() - start) / 1000;
      t.diagnostic(`12 MP in ${seconds.toFixed(2)} s`);
      assert.deepEqual([width, height], [3000, 4000]);
      assert.ok(seconds < 10, `took ${seconds} s`); // generous: the machine may be busy
    });
  });

  describe('face detection', () => {
    it('passes the compliant sample', async () => {
      const faces = await detect(await sharp(sample('step_compliant.png')).jpeg({ quality: 95 }).toBuffer());
      assert.equal(faces.length, 1);
      const [face] = faces;
      assert.equal(face.EyesOpen.Value, true);
      assert.equal(face.MouthOpen.Value, false);
      assert.ok(Math.abs(face.Pose.Yaw) < 15 && Math.abs(face.Pose.Pitch) < 15 && Math.abs(face.Pose.Roll) < 10);
      assert.ok(face.Quality.Brightness > 35 && face.Quality.Brightness < 85, `brightness ${face.Quality.Brightness}`);
      // Forehead to chin. (This sample is cropped at the ear, so Left is just below 0, as on AWS.)
      const { Left, Top, Width, Height } = face.BoundingBox;
      const near = (value, expected) => assert.ok(Math.abs(value - expected) < 0.06, `${value} is not near ${expected}`);
      near(Top, 0.34);
      near(Top + Height, 0.85);
      near(Left + Width / 2, 0.37);
      // Vision has no opinion about glasses, so neither do we.
      assert.ok(!('Eyeglasses' in face) && !('Sunglasses' in face));
    });

    const poses = [
      ['neutral', [38, 62, 272, 213], { eyes: true, mouth: false }],
      ['narrow open eyes', [38, 402, 272, 208], { eyes: true, mouth: false }],
      ['eyes closed', [958, 402, 238, 208], { eyes: false, mouth: false }],
      ['broad smile', [1234, 402, 236, 208], { eyes: true, mouth: true }],
      ['mouth wide open', [958, 724, 238, 188], { eyes: true, mouth: true }],
    ];
    for (const [name, area, expected] of poses) {
      it(`reads eyes and mouth: ${name}`, async () => {
        const [face] = await detect(await portrait('Pose&Expression.png', ...area));
        assert.deepEqual({ eyes: face.EyesOpen.Value, mouth: face.MouthOpen.Value }, expected);
      });
    }

    it('notices a turned, raised or tilted head', async () => {
      const [side, up, tilted] = await Promise.all([
        [680, 62, 236, 213], [958, 62, 238, 213], [680, 402, 236, 208],
      ].map(async (area) => (await detect(await portrait('Pose&Expression.png', ...area)))[0].Pose));
      assert.ok(Math.abs(side.Yaw) > 15);
      assert.ok(Math.abs(up.Pitch) > 15);
      assert.ok(Math.abs(tilted.Roll) > 10);
    });

    it('reports a dark photo as dark', async () => {
      const dark = await sharp(sample('step_compliant.png')).removeAlpha().linear(0.35, 0).jpeg().toBuffer();
      const [face] = await detect(dark);
      assert.ok(face.Quality.Brightness < 30, `brightness ${face.Quality.Brightness}`);
    });

    it('lists several faces, largest first', async () => {
      const faces = await detect(await portrait('Babies & Toddlers.png', 795, 446, 254, 214)); // a parent and a baby
      assert.equal(faces.length, 2);
      const [first, second] = faces.map(({ BoundingBox: b }) => b.Width * b.Height);
      assert.ok(first >= second);
    });

    it('returns an empty list when nobody is there', async () => {
      const wall = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#d8d0c4' } }).jpeg().toBuffer();
      assert.deepEqual(await detect(wall), []);
    });

    it('fails the way AWS does', async () => {
      await assert.rejects(detect(Buffer.from('not an image')), { name: 'InvalidImageFormatException' });
      const labels = new DetectLabelsCommand({ Image: { Bytes: Buffer.from('x') } });
      await assert.rejects(client.send(labels), { name: 'UnknownOperationException' });
    });
  });

  it('leaves no photos behind in the temp folder', async () => {
    const leftovers = (await readdir(dataDir)).filter((name) => name.startsWith('passport-vision-'));
    assert.deepEqual(leftovers, []);
  });
});
