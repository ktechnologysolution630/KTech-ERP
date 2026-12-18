import { timingSafeEqual } from 'crypto';
import { getDb } from '@/db/client';
import { createDraftsForNewPhotos, isFacebookConfigured, publishDuePosts } from '@/server/services/facebook-posts';

// Called by a scheduler (Render Cron Job, cron-job.org…) about once an hour, with
// "Authorization: Bearer <CRON_SECRET>". Makes the day's drafts on draft days and posts approved posts that are due.
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(req.headers.get('authorization') ?? '');
  const want = Buffer.from(`Bearer ${secret}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

async function run(req: Request) {
  if (!authorized(req)) return Response.json({ error: 'unauthorized' }, { status: 401 });
  const db = await getDb();
  const now = new Date();
  const drafts = await createDraftsForNewPhotos(db, now);
  const published = isFacebookConfigured() ? await publishDuePosts(db, now) : { posted: [], failed: [], skipped: 'FACEBOOK_NOT_CONFIGURED' };
  return Response.json({ drafts, published }, { headers: { 'Cache-Control': 'no-store' } });
}

export const GET = run;
export const POST = run;
