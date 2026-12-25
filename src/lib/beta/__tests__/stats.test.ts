import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FakeSupabase } from './fake-supabase';

const { db } = vi.hoisted(() => ({ db: {} as { current: import('./fake-supabase').FakeSupabase } }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => db.current }));

import { getBetaStats } from '@/lib/beta/stats';

/** Adds `times` events of one kind, as if they happened at `at`. */
function add(times: number, at: string, eventType: string, documentType = 'us_passport', isTeam = false) {
  for (let i = 0; i < times; i++) {
    db.current.tables.beta_events.push({
      upload_id: crypto.randomUUID(),
      event_type: eventType,
      document_type: documentType,
      is_team: isTeam,
      created_at: `${at}.000000+00:00`,
    });
  }
}

beforeEach(() => {
  db.current = new FakeSupabase();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-05-10T15:00:00Z') });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('getBetaStats', () => {
  it('counts outside visitors by period and document, and the team separately', async () => {
    add(1, '2026-05-10T00:00:00', 'uploaded'); // first moment of today
    add(1, '2026-05-09T23:59:59', 'uploaded'); // yesterday
    add(1, '2026-05-04T00:00:00', 'uploaded', 'us_visa'); // first moment of the 7 days
    add(1, '2026-05-03T23:59:59', 'uploaded', 'us_visa'); // just before them
    add(2, '2026-05-10T14:00:00', 'downloaded');
    add(3, '2026-05-09T14:00:00', 'rejected', 'baby_passport');
    add(4, '2026-01-01T14:00:00', 'failed', 'canadian_pr_card');
    add(5, '2026-05-10T14:00:00', 'abandoned');
    add(6, '2026-05-10T14:00:00', 'team_emailed');
    add(7, '2026-05-10T14:00:00', 'uploaded', 'us_passport', true);
    add(8, '2026-01-01T14:00:00', 'uploaded', 'us_visa', true);
    add(9, '2026-05-10T14:00:00', 'downloaded', 'us_passport', true);

    const result = await getBetaStats();
    if (!result.ok) throw new Error(result.reason);
    expect(result.stats.periods).toEqual({
      today: { uploaded: 1, downloaded: 2, rejected: 0, failed: 0 },
      week: { uploaded: 3, downloaded: 2, rejected: 3, failed: 0 },
      allTime: { uploaded: 4, downloaded: 2, rejected: 3, failed: 4 },
    });
    expect(result.stats.teamUploads).toEqual({ today: 7, week: 7, allTime: 15 });
    expect(result.stats.byDocument).toEqual([
      { name: 'US Passport', counts: { uploaded: 2, downloaded: 2, rejected: 0, failed: 0 } },
      { name: 'US Visa', counts: { uploaded: 2, downloaded: 0, rejected: 0, failed: 0 } },
      { name: 'Baby Passport', counts: { uploaded: 0, downloaded: 0, rejected: 3, failed: 0 } },
      { name: 'Canadian Passport', counts: { uploaded: 0, downloaded: 0, rejected: 0, failed: 0 } },
      { name: 'Canadian PR Card', counts: { uploaded: 0, downloaded: 0, rejected: 0, failed: 4 } },
    ]);
  });

  it('is right past the 1000 rows Supabase returns at most', async () => {
    add(1500, '2026-05-10T14:00:00', 'uploaded');
    const result = await getBetaStats();
    expect(result.ok && result.stats.periods.today.uploaded).toBe(1500);
  });

  it.each([
    ['missing', 'missing-tables'],
    ['closed', 'no-access'],
    ['down', 'unavailable'],
  ] as const)('explains instead of throwing when the database is %s', async (state, reason) => {
    db.current.state = state;
    expect(await getBetaStats()).toEqual({ ok: false, reason });
  });

  it('never shows a failed count as a number', async () => {
    const from = db.current.from.bind(db.current);
    let calls = 0;
    // The tables vanish after the first check, so every count comes back without an error.
    vi.spyOn(db.current, 'from').mockImplementation((table) => {
      if (++calls > 2) db.current.state = 'missing';
      return from(table);
    });
    expect(await getBetaStats()).toEqual({ ok: false, reason: 'unavailable' });
  });
});
