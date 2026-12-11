import { cookies } from 'next/headers';
import { liveVersion } from '@/server/live';
import { SESSION_COOKIE_NAME, verifySessionToken } from '@/server/auth/session';

/**
 * Live updates: the change counter open pages poll (see server/live.ts). Only the session token is
 * checked, without the database, so polling every few seconds costs next to nothing.
 */
export async function GET() {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token || !(await verifySessionToken(token))) return new Response(null, { status: 401 });
  return Response.json({ v: liveVersion() }, { headers: { 'Cache-Control': 'no-store' } });
}

export const dynamic = 'force-dynamic';
