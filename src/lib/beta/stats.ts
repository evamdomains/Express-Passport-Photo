import { DOCUMENT_SPEC_LIST } from '@/constants/document-specs';
import { createAdminClient } from '@/lib/supabase/admin';

const COUNTED = ['uploaded', 'downloaded', 'rejected', 'failed'] as const;

export type BetaCounts = Record<(typeof COUNTED)[number], number>;

export interface BetaStats {
  /** Outside visitors only. Periods start at midnight UTC, like the daily limit. */
  periods: { today: BetaCounts; week: BetaCounts; allTime: BetaCounts };
  teamUploads: { today: number; week: number; allTime: number };
  /** Outside visitors, all time. */
  byDocument: { name: string; counts: BetaCounts }[];
}

export type BetaStatsProblem = 'missing-tables' | 'no-access' | 'unavailable';

export type BetaStatsResult = { ok: true; stats: BetaStats } | { ok: false; reason: BetaStatsProblem };

/** PostgREST's and Postgres's own codes for a table that doesn't exist. */
const MISSING_TABLE = ['PGRST205', '42P01'];

/** Since October 2026 Supabase keeps new tables closed, even to the service role, until a GRANT opens them. */
const NO_ACCESS = '42501';

/** The admin panel's numbers. Never throws, so the rest of the admin page always loads. */
export async function getBetaStats(): Promise<BetaStatsResult> {
  try {
    const supabase = createAdminClient();

    // Counts below are HEAD requests, whose errors have no body to say why, so
    // check with a normal read first.
    const checks = await Promise.all(
      ['beta_events', 'beta_usage'].map((table) => supabase.from(table).select('id').limit(1)),
    );
    const problem = checks.find((check) => check.error)?.error;
    if (problem && MISSING_TABLE.includes(problem.code)) return { ok: false, reason: 'missing-tables' };
    if (problem?.code === NO_ACCESS) return { ok: false, reason: 'no-access' };
    if (problem) throw new Error(problem.message);

    // Count in the database: fetching rows to count them stops at 1000.
    const count = async (eventType: string, isTeam: boolean, since?: string, documentType?: string) => {
      let query = supabase
        .from('beta_events')
        .select('id', { count: 'exact', head: true })
        .eq('event_type', eventType)
        .eq('is_team', isTeam);
      if (since) query = query.gte('created_at', since);
      if (documentType) query = query.eq('document_type', documentType);
      const { count: total, error } = await query;
      if (error || total === null) throw new Error(error?.message || 'no count returned');
      return total;
    };
    const outside = async (since?: string, documentType?: string): Promise<BetaCounts> => {
      const [uploaded, downloaded, rejected, failed] = await Promise.all(
        COUNTED.map((eventType) => count(eventType, false, since, documentType)),
      );
      return { uploaded, downloaded, rejected, failed };
    };

    const midnight = new Date();
    midnight.setUTCHours(0, 0, 0, 0);
    const today = midnight.toISOString();
    midnight.setUTCDate(midnight.getUTCDate() - 6); // today and the 6 days before it
    const week = midnight.toISOString();

    const [todayCounts, weekCounts, allTimeCounts, teamToday, teamWeek, teamAllTime, byDocument] = await Promise.all([
      outside(today),
      outside(week),
      outside(),
      count('uploaded', true, today),
      count('uploaded', true, week),
      count('uploaded', true),
      Promise.all(
        DOCUMENT_SPEC_LIST.map(async ({ id, name }) => ({ name, counts: await outside(undefined, id) })),
      ),
    ]);

    return {
      ok: true,
      stats: {
        periods: { today: todayCounts, week: weekCounts, allTime: allTimeCounts },
        teamUploads: { today: teamToday, week: teamWeek, allTime: teamAllTime },
        byDocument,
      },
    };
  } catch (err) {
    console.error('[beta] could not load the counts:', err instanceof Error ? err.message : err);
    return { ok: false, reason: 'unavailable' };
  }
}
