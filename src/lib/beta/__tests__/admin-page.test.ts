import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FakeSupabase } from './fake-supabase';

const { db } = vi.hoisted(() => ({ db: {} as { current: import('./fake-supabase').FakeSupabase } }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => db.current }));

import AdminPage from '@/app/admin/page';
import { teamLinkPath } from '@/lib/beta/team';

const render = async () => renderToStaticMarkup(await AdminPage());

beforeEach(() => {
  db.current = new FakeSupabase();
  db.current.tables.orders.push({
    id: 'order-1',
    product_sku: 'printed_ready',
    status: 'paid',
    document_type: 'us_passport',
    email: 'customer@example.com',
    created_at: new Date().toISOString(),
  });
  db.current.tables.reviews.push({ id: 'review-1', name: 'Reviewer', rating: 5, comment: 'Waiting for approval', status: 'pending' });
  vi.stubEnv('REVIEW_LINK_SECRET', 'review-secret');
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://example.com');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('admin page', () => {
  it('shows the counts and the full team link', async () => {
    for (let i = 0; i < 1234; i++) await db.current.from('beta_events').insert({ upload_id: i, event_type: 'uploaded', is_team: false });
    const page = await render();
    expect(page).toContain('1,234');
    expect(page).toContain(`https://example.com${teamLinkPath()}`);
  });

  // The code can go live before the migration has been run.
  it.each([
    ['do not exist', 'missing', 'supabase/migrations/20261224000000_beta_events.sql'],
    ['are not open to the site', 'closed', 'GRANT SELECT, INSERT, DELETE ON beta_events, beta_usage TO service_role;'],
  ] as const)('when the beta tables %s, says what to do and still shows orders and reviews', async (_problem, state, fix) => {
    db.current.state = state;
    const page = await render();
    expect(page).toContain(fix);
    expect(page).toContain('customer@example.com');
    expect(page).toContain('Waiting for approval');
  });

  it('still shows orders and reviews when the counts fail', async () => {
    db.current.brokenTable = 'beta_events';
    const page = await render();
    expect(page).toContain('The counts could not be loaded');
    expect(page).toContain('customer@example.com');
    expect(page).toContain('Waiting for approval');
  });

  it('says how to get a team link when its secret is not set', async () => {
    vi.stubEnv('REVIEW_LINK_SECRET', '');
    const page = await render();
    expect(page).toContain('REVIEW_LINK_SECRET');
    expect(page).not.toContain('/team/');
  });
});
