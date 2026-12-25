'use client';

import { useRef, useState } from 'react';
import type { BetaCounts, BetaStatsProblem, BetaStatsResult } from '@/lib/beta/stats';

const COLUMNS: { key: keyof BetaCounts; label: string }[] = [
  { key: 'uploaded', label: 'Uploads' },
  { key: 'downloaded', label: 'Downloads' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'failed', label: 'Failed' },
];

const format = (n: number) => n.toLocaleString('en-US');

function CountsTable({ title, rows }: { title: string; rows: { name: string; counts: BetaCounts }[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="align-bottom text-xs text-gray-500">
            <th scope="col" className="pb-2 pr-2 text-left font-semibold">{title}</th>
            {COLUMNS.map((column) => (
              <th key={column.key} scope="col" className="pb-2 pl-2 text-right font-medium">{column.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name} className="border-t border-gray-100 align-top">
              <th scope="row" className="py-1.5 pr-2 text-left font-normal text-gray-700">{row.name}</th>
              {COLUMNS.map((column) => (
                <td key={column.key} className="py-1.5 pl-2 text-right font-semibold text-gray-900 tabular-nums">
                  {format(row.counts[column.key])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TeamLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      input.current?.select(); // Clipboard blocked: leave it ready for ⌘C.
    }
  };

  return (
    <div className="mt-3 flex gap-2">
      <input
        ref={input}
        readOnly
        value={link}
        onFocus={(e) => e.target.select()}
        aria-label="Private team link"
        className="min-w-0 flex-1 border border-gray-300 rounded-lg px-3 py-2 text-xs text-gray-600 font-mono focus:outline-none focus:ring-2 focus:ring-brand-500"
      />
      <button
        type="button"
        onClick={copy}
        className="shrink-0 rounded-lg bg-brand-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-brand-700"
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

/** Why there are no counts, and what to do about it. */
function Problem({ reason }: { reason: BetaStatsProblem }) {
  if (reason === 'unavailable') {
    return 'The counts could not be loaded. Reload the page, and if it keeps happening check that Supabase is running.';
  }
  return (
    <>
      {reason === 'missing-tables' ? (
        <>
          Nothing is being counted yet: the database tables don’t exist. In the Supabase dashboard, open the SQL Editor,
          paste in the contents of{' '}
          <code className="break-all text-xs">supabase/migrations/20261224000000_beta_events.sql</code> and run it.
        </>
      ) : (
        <>
          Nothing is being counted yet: the database tables exist, but Supabase doesn’t let the site use them. In the
          Supabase dashboard, open the SQL Editor and run{' '}
          <code className="text-xs">GRANT SELECT, INSERT, DELETE ON beta_events, beta_usage TO service_role;</code>
        </>
      )}{' '}
      Then reload this page. Until then the daily photo limit is only approximate.
    </>
  );
}

/** Usage of the free photo tool, and the link that keeps the team's tests out of it. */
export default function AdminBetaPanel({ result, teamLink }: { result: BetaStatsResult; teamLink: string | null }) {
  return (
    <div className="bg-white rounded-2xl border border-gray-100 p-4 sm:p-6 shadow-sm">
      {result.ok ? (
        <>
          <div className="grid gap-x-10 gap-y-6 md:grid-cols-2">
            <CountsTable
              title="Visitors"
              rows={[
                { name: 'Today', counts: result.stats.periods.today },
                { name: 'Last 7 days', counts: result.stats.periods.week },
                { name: 'All time', counts: result.stats.periods.allTime },
              ]}
            />
            <CountsTable title="All time, by document" rows={result.stats.byDocument} />
          </div>
          <p className="mt-4 text-xs text-gray-500">
            Your team’s test uploads, not included above: {format(result.stats.teamUploads.today)} today ·{' '}
            {format(result.stats.teamUploads.week)} in the last 7 days · {format(result.stats.teamUploads.allTime)} all time
          </p>
        </>
      ) : (
        <p className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <Problem reason={result.reason} />
        </p>
      )}

      <div className="mt-6 border-t border-gray-100 pt-5">
        <h3 className="text-sm font-semibold text-gray-900">Private team link</h3>
        <p className="mt-1 text-sm text-gray-500">
          Open it once in every browser your team tests with. Photos from those browsers are counted separately, send no
          email and have no daily limit. Don’t share it outside the team.
        </p>
        {teamLink ? (
          <TeamLink link={teamLink} />
        ) : (
          <p className="mt-2 text-sm text-amber-800">
            Set <code className="text-xs">REVIEW_LINK_SECRET</code> in the site’s environment variables to get a link.
          </p>
        )}
      </div>
    </div>
  );
}
