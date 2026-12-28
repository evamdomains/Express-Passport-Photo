import { NextRequest, NextResponse } from 'next/server';
import { isTeamKey, setTeamCookie } from '@/lib/beta/team';

export const dynamic = 'force-dynamic';

/**
 * The private team link, shown on the admin page. Opening it once marks this
 * browser as the team's, so its test photos stay out of the visitor counts,
 * send no email and have no daily limit.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ key: string }> }) {
  const { key } = await ctx.params;
  if (!isTeamKey(key)) {
    return new NextResponse('Not found', { status: 404 });
  }

  const res = NextResponse.redirect(new URL('/', req.url));
  setTeamCookie(res);
  return res;
}
