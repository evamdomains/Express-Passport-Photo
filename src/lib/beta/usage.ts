import crypto from 'crypto';
import { createAdminClient } from '@/lib/supabase/admin';

/** A visitor may be waiting for their photo, so a stuck database can't hold them up for long. */
const QUERY_TIMEOUT_MS = 3000;

/** Rows only matter on the day they were made; see the visitor code below. */
const KEEP_DAYS = 2;

/**
 * The address the request came from. Trustworthy on Vercel, which overwrites
 * these headers with the address that really connected, so nobody can send a
 * made-up one to get a fresh allowance. Check this again before moving to
 * another host: many pass on whatever the client sent.
 */
function clientAddress(headers: Headers): string {
  const address = headers.get('x-real-ip') || headers.get('x-forwarded-for')?.split(',')[0];
  return address?.trim() || 'unknown';
}

/**
 * One-way code for a visitor on one UTC day. It can't be turned back into an
 * address without the server's key, and the next day's code can't be linked to it.
 */
export function visitorCode(headers: Headers): string {
  const day = new Date().toISOString().slice(0, 10);
  // Every deployment has this key. Without it there is no database to store a code in either.
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';
  return crypto.createHmac('sha256', secret).update(`beta-visitor.${day}.${clientAddress(headers)}`).digest('hex');
}

/**
 * Records one use, and tells whether it is within the visitor's limit for the
 * day. Recording comes before counting, so requests sent at the same moment each
 * see their own place in the queue and can't all slip under the limit together.
 * Throws if the database can't answer.
 */
export async function recordUsage(visitorKey: string, kind: 'photo' | 'upload', limit: number): Promise<boolean> {
  const supabase = createAdminClient();
  const signal = AbortSignal.timeout(QUERY_TIMEOUT_MS);

  const { data: use, error: insertError } = await supabase
    .from('beta_usage')
    .insert({ visitor_key: visitorKey, kind })
    .select('id, created_at')
    .abortSignal(signal)
    .single();
  if (insertError) throw new Error(`beta_usage insert failed: ${insertError.message}`);

  const { count, error: countError } = await supabase
    .from('beta_usage')
    .select('id', { count: 'exact', head: true })
    .eq('visitor_key', visitorKey)
    .eq('kind', kind)
    .lte('created_at', use.created_at)
    .abortSignal(signal)
    .retry(false);
  // A HEAD request has no body to carry an error, so some failures only show as a missing count.
  if (countError || count === null) {
    throw new Error(`beta_usage count failed: ${countError?.message || 'no count returned'}`);
  }
  if (count <= limit) return true;

  // Refused uses are taken out again. Otherwise a flood of requests could fill the
  // database, which the paid orders need too.
  const { error } = await supabase.from('beta_usage').delete().eq('id', use.id).abortSignal(signal);
  if (error) console.warn('[beta] could not remove a refused use:', error.message);
  return false;
}

/** For the daily cleanup job. Never throws. */
export async function deleteOldUsage(): Promise<void> {
  try {
    const cutoff = new Date(Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const { error } = await createAdminClient().from('beta_usage').delete().lt('created_at', cutoff);
    if (error) throw new Error(error.message);
  } catch (err) {
    console.error('[cleanup] could not delete old beta_usage rows:', err instanceof Error ? err.message : err);
  }
}
