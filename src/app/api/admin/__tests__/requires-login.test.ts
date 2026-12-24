import { readdirSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The page guard in proxy.ts only covers /admin pages, so every admin API route
// has to check the login itself. This finds the routes on disk, so a new one
// that forgets the check fails here.
const createAdminClient = vi.hoisted(() => vi.fn(() => { throw new Error('reached the database'); }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient }));

const ADMIN_API = path.resolve(__dirname, '..');
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

const routes = readdirSync(ADMIN_API, { recursive: true, encoding: 'utf8' })
  .filter((file) => path.basename(file) === 'route.ts')
  .map((file) => path.dirname(file))
  .filter((route) => route !== 'auth'); // the login itself

describe('admin API routes', () => {
  beforeEach(() => { vi.stubEnv('ADMIN_PASSWORD', 'test-only-password'); });
  afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

  it('finds the routes', () => {
    expect(routes).toEqual(expect.arrayContaining(['orders', 'orders/[id]/notify', 'reviews']));
  });

  it.each(routes)('%s refuses visitors who are not logged in', async (route) => {
    const handlers = await import(path.join(ADMIN_API, route, 'route.ts'));
    const methods = METHODS.filter((method) => handlers[method]);
    expect(methods.length).toBeGreaterThan(0);

    for (const method of methods) {
      for (const cookie of ['', 'admin_session=wrong']) {
        const req = new NextRequest('http://localhost/api/admin', { method, headers: cookie ? { cookie } : {} });
        const res = await handlers[method](req, { params: Promise.resolve({ id: 'any' }) });
        expect(res.status, `${method} ${cookie || 'no cookie'}`).toBe(401);
      }
    }
    expect(createAdminClient).not.toHaveBeenCalled();
  });
});
