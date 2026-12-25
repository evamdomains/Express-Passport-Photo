import { isTeamVisitor } from './team';
import { recordUsage, visitorCode } from './usage';

export type DailyLimitResult = { allowed: true } | { allowed: false; message: string };

const DEFAULT_DAILY_PHOTOS = 10;

/** BETA_DAILY_PHOTO_LIMIT, or the default if it is unset or not a whole number. */
function dailyPhotoLimit(): number {
  const setting = process.env.BETA_DAILY_PHOTO_LIMIT?.trim() ?? '';
  return /^\d+$/.test(setting) ? Number(setting) : DEFAULT_DAILY_PHOTOS;
}

/** Only used while the database can't be. Each server instance keeps its own, and it empties every day. */
const memory = { day: '', uses: new Map<string, number>() };

function countInMemory(visitorKey: string): number {
  const today = new Date().toISOString().slice(0, 10);
  if (memory.day !== today) {
    memory.day = today;
    memory.uses.clear();
  }
  const uses = (memory.uses.get(visitorKey) ?? 0) + 1;
  memory.uses.set(visitorKey, uses);
  return uses;
}

function limitMessage(limit: number): string {
  // "Tomorrow" would be wrong for many visitors: the day ends at midnight UTC, the afternoon in America.
  const now = new Date();
  const nextDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  const hours = Math.ceil((nextDay - now.getTime()) / 3_600_000);
  return (
    `You've reached today's limit of ${limit} free photo${limit === 1 ? '' : 's'}. ` +
    `Please try again in about ${hours} hour${hours === 1 ? '' : 's'}.`
  );
}

/** Count one generated photo against this visitor's daily allowance. */
export async function takeDailyPhoto(headers: Headers): Promise<DailyLimitResult> {
  if (isTeamVisitor(headers)) return { allowed: true };

  const visitorKey = visitorCode(headers);
  const limit = dailyPhotoLimit();
  let allowed: boolean;
  try {
    allowed = await recordUsage(visitorKey, 'photo', limit);
  } catch (err) {
    // Visitors still get their photo, but every one costs money, so keep a rough limit.
    console.error(
      '[beta] DAILY PHOTO LIMIT IS NOT WORKING, only counting in this server’s memory.',
      'Check that Supabase is up and supabase/migrations/20261224000000_beta_events.sql has been run.',
      err,
    );
    allowed = countInMemory(visitorKey) <= limit;
  }
  return allowed ? { allowed: true } : { allowed: false, message: limitMessage(limit) };
}
