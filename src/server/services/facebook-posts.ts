import Anthropic from '@anthropic-ai/sdk';
import { and, asc, desc, eq, gte, inArray, lte, ne } from 'drizzle-orm';
import { z } from 'zod';
import { type Db } from '@/db/client';
import {
  attachments,
  dailyReports,
  facebookPosts,
  projects,
  users,
  type FacebookPostStatus,
  type SessionUser,
} from '@/db/schema';
import { DomainError } from '@/domain/errors';
import { assertCan, can } from '@/server/policy';
import { readStoredFile } from './attachments';
import { getSettings } from './settings';
import { defaultLogo, watermarkedName, watermarkPhoto } from './watermark';

/**
 * Facebook Page posts made from project album photos.
 *
 * On each draft day (Monday and Thursday unless FACEBOOK_DRAFT_DAYS says otherwise) every project that has photos
 * uploaded to its albums since its last draft gets one draft: up to MAX_PHOTOS_PER_POST of the new photos and a
 * caption. An admin checks it, edits the words or photos, and approves or skips it. Approved posts go to the page
 * at their scheduled time. Budgets, client names and other figures never go into a caption.
 *
 * Every photo that leaves the system (posted by the system or downloaded to post by hand) carries the company
 * logo as a watermark in its bottom-right corner; the photos in the albums stay as they were.
 */

/** Facebook shows the first few photos of a post; more than this only makes the draft harder to check */
export const MAX_PHOTOS_PER_POST = 10;
const MAX_CAPTION = 5000;
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;
const CAPTION_MODEL = 'claude-sonnet-5-5';
const GRAPH_VERSION = process.env.FACEBOOK_GRAPH_VERSION || 'v23.0';
/**
 * A post a run took longer ago than this was cut off (server restart, deploy) before it finished: it is shown as
 * failed and may be approved again, after checking the page
 */
const POSTING_STALE_MS = 30 * 60 * 1000;
const INTERRUPTED = 'การโพสต์ถูกขัดจังหวะ (เช่น ระบบรีสตาร์ต) กรุณาเปิดเพจดูก่อนว่าโพสต์นี้ขึ้นแล้วหรือยัง ถ้ายังไม่ขึ้นให้กดอนุมัติใหม่ ถ้าขึ้นแล้วให้กด "โพสต์เองแล้ว"';
const isStalePosting = (p: { status: FacebookPostStatus; updatedAt: Date }, now = new Date()) =>
  p.status === 'POSTING' && now.getTime() - p.updatedAt.getTime() > POSTING_STALE_MS;

export const canManageFacebookPosts = (actor: SessionUser) => can(actor, 'settings.manage');

export function isFacebookConfigured() {
  return Boolean(process.env.FACEBOOK_PAGE_ID && process.env.FACEBOOK_PAGE_ACCESS_TOKEN);
}

// ---------------------------------------------------------------------------
// Schedule (Bangkok time)
// ---------------------------------------------------------------------------

/** Days drafts are made, 0 = Sunday … 6 = Saturday */
export function draftDays(): number[] {
  const raw = process.env.FACEBOOK_DRAFT_DAYS ?? '1,4';
  const days = raw
    .split(',')
    .map((d) => Number.parseInt(d.trim(), 10))
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  return days.length > 0 ? days : [1, 4];
}

/** Hour (Bangkok) approved posts of a draft day go out */
export function postHour(): number {
  const h = Number.parseInt(process.env.FACEBOOK_POST_HOUR ?? '9', 10);
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : 9;
}

/** Start of the Bangkok day that holds `now`, and that day's weekday */
export function bangkokDay(now: Date): { start: Date; weekday: number } {
  const local = new Date(now.getTime() + BANGKOK_OFFSET_MS);
  const startLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  return { start: new Date(startLocal - BANGKOK_OFFSET_MS), weekday: local.getUTCDay() };
}

// ---------------------------------------------------------------------------
// Captions
// ---------------------------------------------------------------------------

export interface CaptionInput {
  projectName: string;
  location: string;
  albums: string[];
  photoCaptions: string[];
  /** What the daily reports in the same days say was done */
  workDone: string[];
  from: Date;
  to: Date;
}

export type CaptionWriter = (input: CaptionInput) => Promise<string>;

const thaiDate = (d: Date) => d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Bangkok' });

/** Used when no AI key is set, or the AI call fails: plain, and always safe to post */
export function templateCaption(input: CaptionInput): string {
  const lines = [`อัปเดตความคืบหน้า โครงการ${input.projectName}${input.location ? ` (${input.location})` : ''}`, ''];
  const done = [...new Set(input.workDone.map((w) => w.trim()).filter(Boolean))].slice(0, 5);
  if (done.length > 0) {
    lines.push('ทีมงาน K Technology Solution ดำเนินงาน');
    for (const w of done) lines.push(`✅ ${w}`);
  } else if (input.albums.length > 0) {
    lines.push(`ภาพหน้างาน: ${input.albums.join(', ')}`);
  }
  lines.push('', `ภาพระหว่างวันที่ ${thaiDate(input.from)} – ${thaiDate(input.to)}`, '', '#KTechnologySolution #รับเหมาก่อสร้าง');
  return lines.join('\n');
}

const CAPTION_SYSTEM = `You write Facebook Page posts in Thai for K Technology Solution co.,Ltd., a Thai construction contractor.
Each post is a short progress update for one project, posted with site photos.
Style: formal, friendly company tone. One headline line naming the project, a blank line, then 2–5 lines starting with ✅ for work done, then one line inviting people to contact the company for construction work, then 2–3 hashtags including #KTechnologySolution.
Only state facts given to you. Never mention money, budgets, prices, contract values, client or official names, people's names, accidents, delays or problems.
Reply with the post text only.`;

let anthropic: Anthropic | null = null;

export const claudeCaptionWriter: CaptionWriter = async (input) => {
  if (!process.env.ANTHROPIC_API_KEY) return templateCaption(input);
  try {
    anthropic ??= new Anthropic({ timeout: 60_000, maxRetries: 2 });
    const facts = [
      `Project: ${input.projectName}`,
      input.location ? `Location: ${input.location}` : '',
      `Photo dates: ${thaiDate(input.from)} to ${thaiDate(input.to)}`,
      input.albums.length ? `Photo albums: ${input.albums.join(', ')}` : '',
      input.photoCaptions.length ? `Photo notes: ${input.photoCaptions.join('; ')}` : '',
      input.workDone.length ? `Work done (from daily site reports): ${input.workDone.join('; ')}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const res = await anthropic.messages.create({
      model: CAPTION_MODEL,
      max_tokens: 1000,
      system: CAPTION_SYSTEM,
      messages: [{ role: 'user', content: facts }],
    });
    const text = res.content
      .flatMap((b) => (b.type === 'text' ? [b.text] : []))
      .join('')
      .trim();
    return text ? text.slice(0, MAX_CAPTION) : templateCaption(input);
  } catch (err) {
    console.error('Facebook caption: AI call failed, using the template', err);
    return templateCaption(input);
  }
};

/** Picks up to `max` photos spread evenly over the list, so a long day does not crowd out the others */
export function spreadPick<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const step = items.length / max;
  return Array.from({ length: max }, (_, i) => items[Math.floor(i * step)]!);
}

// ---------------------------------------------------------------------------
// Drafts
// ---------------------------------------------------------------------------

/**
 * Makes one draft per project with album photos not yet in any post. Runs on draft days only, at most once a day
 * per project, so calling it every hour is safe. Returns the drafts made.
 */
export async function createDraftsForNewPhotos(
  db: Db,
  now: Date,
  writeCaption: CaptionWriter = claudeCaptionWriter,
  /** An admin asked for drafts now: any day, and the post time is now */
  opts: { anyDay?: boolean } = {},
): Promise<{ projectId: string; postId: string; photos: number }[]> {
  const { start: today, weekday } = bangkokDay(now);
  if (!opts.anyDay && !draftDays().includes(weekday)) return [];
  const atHour = new Date(today.getTime() + postHour() * 60 * 60 * 1000);
  const scheduledAt = opts.anyDay && atHour < now ? now : atHour;

  const active = await db
    .select({ id: projects.id, name: projects.name, location: projects.location })
    .from(projects)
    .where(and(eq(projects.active, true), eq(projects.status, 'IN_PROGRESS')))
    .orderBy(asc(projects.code));

  const made: { projectId: string; postId: string; photos: number }[] = [];
  for (const p of active) {
    const posts = await db
      .select({ createdAt: facebookPosts.createdAt, sourcePhotoIds: facebookPosts.sourcePhotoIds })
      .from(facebookPosts)
      .where(eq(facebookPosts.projectId, p.id));
    if (posts.some((x) => x.createdAt >= today)) continue;
    const used = new Set(posts.flatMap((x) => x.sourcePhotoIds));

    const photos = (
      await db
        .select({ id: attachments.id, folder: attachments.folder, caption: attachments.caption, createdAt: attachments.createdAt })
        .from(attachments)
        .where(and(eq(attachments.entityType, 'PROJECT'), eq(attachments.entityId, p.id), eq(attachments.kind, 'PHOTO'), lte(attachments.createdAt, now)))
        .orderBy(asc(attachments.createdAt))
    ).filter((x) => !used.has(x.id));
    if (photos.length === 0) continue;

    const from = photos[0]!.createdAt;
    const to = photos[photos.length - 1]!.createdAt;
    const chosen = spreadPick(photos, MAX_PHOTOS_PER_POST);
    const reports = await db
      .select({ work: dailyReports.work, progress: dailyReports.progress })
      .from(dailyReports)
      .where(
        and(
          eq(dailyReports.projectId, p.id),
          eq(dailyReports.status, 'SUBMITTED'),
          gte(dailyReports.reportDate, bangkokDay(from).start.toISOString().slice(0, 10)),
          lte(dailyReports.reportDate, new Date(to.getTime() + BANGKOK_OFFSET_MS).toISOString().slice(0, 10)),
        ),
      );
    const workDone = reports.flatMap((r) => [...r.work.map((w) => w.description), ...r.progress.map((g) => g.detail)]).filter((w) => w.trim());

    const caption = await writeCaption({
      projectName: p.name,
      location: p.location,
      albums: [...new Set(photos.map((x) => x.folder).filter(Boolean))],
      photoCaptions: [...new Set(chosen.map((x) => x.caption).filter(Boolean))],
      workDone: [...new Set(workDone)].slice(0, 20),
      from,
      to,
    });

    const [post] = await db
      .insert(facebookPosts)
      .values({
        projectId: p.id,
        caption: caption.slice(0, MAX_CAPTION),
        photoIds: chosen.map((x) => x.id),
        sourcePhotoIds: photos.map((x) => x.id),
        scheduledAt,
      })
      .returning();
    made.push({ projectId: p.id, postId: post!.id, photos: chosen.length });
  }
  return made;
}

/** The "ร่างโพสต์ตอนนี้" button: today's drafts without waiting for a draft day or the scheduler */
export async function createDraftsNow(db: Db, actor: SessionUser, now = new Date(), writeCaption: CaptionWriter = claudeCaptionWriter) {
  assertCan(actor, 'settings.manage');
  return createDraftsForNewPhotos(db, now, writeCaption, { anyDay: true });
}

// ---------------------------------------------------------------------------
// Admin screen
// ---------------------------------------------------------------------------

export interface FacebookPostPhoto {
  id: string;
  url: string;
  folder: string;
}

export interface FacebookPostDto {
  id: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  status: FacebookPostStatus;
  caption: string;
  photoIds: string[];
  /** Every photo this draft may use: the chosen ones first, then the rest of the new photos */
  photos: FacebookPostPhoto[];
  scheduledAt: string;
  approvedByName: string | null;
  postedAt: string | null;
  facebookPostId: string | null;
  error: string;
  createdAt: string;
}

export async function listFacebookPosts(db: Db, actor: SessionUser, limit = 60): Promise<FacebookPostDto[]> {
  assertCan(actor, 'settings.manage');
  const rows = await db
    .select({
      id: facebookPosts.id,
      projectId: facebookPosts.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      status: facebookPosts.status,
      caption: facebookPosts.caption,
      photoIds: facebookPosts.photoIds,
      sourcePhotoIds: facebookPosts.sourcePhotoIds,
      scheduledAt: facebookPosts.scheduledAt,
      approvedByName: users.name,
      postedAt: facebookPosts.postedAt,
      facebookPostId: facebookPosts.facebookPostId,
      error: facebookPosts.error,
      createdAt: facebookPosts.createdAt,
      updatedAt: facebookPosts.updatedAt,
    })
    .from(facebookPosts)
    .innerJoin(projects, eq(projects.id, facebookPosts.projectId))
    .leftJoin(users, eq(users.id, facebookPosts.approvedBy))
    .orderBy(desc(facebookPosts.createdAt))
    .limit(Math.min(Math.max(limit, 1), 200));

  const ids = [...new Set(rows.flatMap((r) => r.sourcePhotoIds))];
  const photos = ids.length
    ? await db.select({ id: attachments.id, url: attachments.url, folder: attachments.folder }).from(attachments).where(inArray(attachments.id, ids))
    : [];
  const byId = new Map(photos.map((p) => [p.id, p]));

  return rows.map(({ sourcePhotoIds, updatedAt, ...r }) => {
    const order = [...r.photoIds, ...sourcePhotoIds.filter((id) => !r.photoIds.includes(id))];
    const stale = isStalePosting({ status: r.status, updatedAt });
    return {
      ...r,
      status: stale ? ('FAILED' as const) : r.status,
      error: stale ? INTERRUPTED : r.error,
      // A photo deleted from the album since drops out of the post too
      photoIds: r.photoIds.filter((id) => byId.has(id)),
      photos: order.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])),
      scheduledAt: r.scheduledAt.toISOString(),
      postedAt: r.postedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    };
  });
}

const editSchema = z.object({
  caption: z.string().trim().min(1, 'กรุณาใส่ข้อความโพสต์').max(MAX_CAPTION, `ข้อความยาวเกิน ${MAX_CAPTION} ตัวอักษร`),
  photoIds: z
    .array(z.string().uuid())
    .min(1, 'กรุณาเลือกรูปอย่างน้อย 1 รูป')
    .max(MAX_PHOTOS_PER_POST, `เลือกรูปได้ไม่เกิน ${MAX_PHOTOS_PER_POST} รูป`),
});

async function loadEditable(db: Db, id: string) {
  const [post] = await db.select().from(facebookPosts).where(eq(facebookPosts.id, id)).limit(1);
  if (!post) throw new DomainError('NOT_FOUND', 'ไม่พบโพสต์นี้', 404);
  if (post.status === 'POSTED') throw new DomainError('INVALID_STATE', 'โพสต์นี้ขึ้นเพจไปแล้ว แก้ไขในระบบไม่ได้');
  // While a run is putting it on the page, approving or editing it again could post it twice
  if (post.status === 'POSTING' && !isStalePosting(post)) {
    throw new DomainError('INVALID_STATE', 'ระบบกำลังโพสต์ขึ้นเพจอยู่ รอสักครู่แล้วรีเฟรชหน้า');
  }
  return post;
}

/** Saves the words and photos; an approved post goes back to draft so it is approved as it now stands */
export async function saveFacebookPost(db: Db, actor: SessionUser, id: string, input: z.input<typeof editSchema>) {
  assertCan(actor, 'settings.manage');
  const post = await loadEditable(db, id);
  const parsed = editSchema.parse(input);
  const allowed = new Set(post.sourcePhotoIds);
  if (parsed.photoIds.some((p) => !allowed.has(p))) throw new DomainError('INVALID_INPUT', 'เลือกได้เฉพาะรูปของโพสต์นี้');
  await db
    .update(facebookPosts)
    .set({
      caption: parsed.caption,
      photoIds: [...new Set(parsed.photoIds)],
      status: post.status === 'SKIPPED' ? 'SKIPPED' : 'DRAFT',
      approvedBy: null,
      approvedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(facebookPosts.id, id));
}

export async function approveFacebookPost(db: Db, actor: SessionUser, id: string, now = new Date()) {
  assertCan(actor, 'settings.manage');
  const post = await loadEditable(db, id);
  if (post.photoIds.length === 0) throw new DomainError('INVALID_INPUT', 'กรุณาเลือกรูปอย่างน้อย 1 รูป');
  if (!post.caption.trim()) throw new DomainError('INVALID_INPUT', 'กรุณาใส่ข้อความโพสต์');
  await db
    .update(facebookPosts)
    .set({
      status: 'APPROVED',
      approvedBy: actor.id,
      approvedAt: now,
      // Approved after its time: goes out at the next run instead of waiting a day
      scheduledAt: post.scheduledAt < now ? now : post.scheduledAt,
      error: '',
      updatedAt: now,
    })
    .where(eq(facebookPosts.id, id));
}

export async function skipFacebookPost(db: Db, actor: SessionUser, id: string) {
  assertCan(actor, 'settings.manage');
  await loadEditable(db, id);
  await db
    .update(facebookPosts)
    .set({ status: 'SKIPPED', approvedBy: null, approvedAt: null, updatedAt: new Date() })
    .where(eq(facebookPosts.id, id));
}

/**
 * For posting by hand (page not connected yet, or posted from Meta Business Suite): records the post as on the
 * page, so the system never posts it again and its photos stay used.
 */
export async function markFacebookPostPosted(db: Db, actor: SessionUser, id: string, now = new Date()) {
  assertCan(actor, 'settings.manage');
  await loadEditable(db, id);
  await db
    .update(facebookPosts)
    .set({ status: 'POSTED', postedAt: now, facebookPostId: null, approvedBy: actor.id, approvedAt: now, error: '', updatedAt: now })
    .where(and(eq(facebookPosts.id, id), ne(facebookPosts.status, 'POSTED')));
}

// ---------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------

export interface PublishPhoto {
  name: string;
  contentType: string;
  content: Uint8Array;
}

/** Puts one post on the page and returns Facebook's id for it */
export type PagePublisher = (input: { caption: string; photos: PublishPhoto[] }) => Promise<string>;

async function graph(path: string, body: FormData | URLSearchParams): Promise<Record<string, unknown>> {
  const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${path}`, { method: 'POST', body, signal: AbortSignal.timeout(120_000) });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { message?: string } };
  if (!res.ok || json.error) throw new Error(json.error?.message ?? `Facebook ตอบกลับ ${res.status}`);
  return json;
}

/** Uploads each photo unpublished, then makes one post that holds them all */
export const graphPagePublisher: PagePublisher = async ({ caption, photos }) => {
  const pageId = process.env.FACEBOOK_PAGE_ID;
  const token = process.env.FACEBOOK_PAGE_ACCESS_TOKEN;
  if (!pageId || !token) throw new Error('ยังไม่ได้ตั้งค่า FACEBOOK_PAGE_ID / FACEBOOK_PAGE_ACCESS_TOKEN');
  const mediaIds: string[] = [];
  for (const photo of photos) {
    const form = new FormData();
    form.set('access_token', token);
    form.set('published', 'false');
    form.set('source', new Blob([new Uint8Array(photo.content)], { type: photo.contentType }), photo.name);
    const res = await graph(`${pageId}/photos`, form);
    mediaIds.push(String(res.id));
  }
  const feed = new URLSearchParams({ access_token: token, message: caption });
  mediaIds.forEach((id, i) => feed.set(`attached_media[${i}]`, JSON.stringify({ media_fbid: id })));
  const res = await graph(`${pageId}/feed`, feed);
  return String(res.id);
};

async function loadPhotoBytes(db: Db, url: string): Promise<Uint8Array> {
  const stored = /^\/api\/upload\?id=([0-9a-f-]{36})$/.exec(url)?.[1];
  if (stored) {
    const file = await readStoredFile(db, stored);
    if (!file) throw new Error('ไม่พบไฟล์รูป');
    return file.content;
  }
  if (/^https:\/\//.test(url)) {
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`โหลดรูปไม่สำเร็จ (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }
  throw new Error('ไม่รู้จักที่เก็บรูปนี้');
}

/** The company logo set in Settings, else the logo shipped with the app */
async function watermarkLogo(db: Db): Promise<Uint8Array> {
  const url = (await getSettings(db)).logoUrl;
  if (url) {
    try {
      return await loadPhotoBytes(db, url);
    } catch (err) {
      console.error('Facebook watermark: company logo could not be loaded, using the shipped logo', err);
    }
  }
  return defaultLogo();
}

/**
 * One photo of a post with the watermark, for posting it by hand. Only photos the post may use, and only while
 * the post has not gone out.
 */
export async function watermarkedPostPhoto(db: Db, actor: SessionUser, postId: string, photoId: string) {
  assertCan(actor, 'settings.manage');
  const [post] = await db.select().from(facebookPosts).where(eq(facebookPosts.id, postId)).limit(1);
  if (!post || !post.sourcePhotoIds.includes(photoId)) throw new DomainError('NOT_FOUND', 'ไม่พบรูปนี้ในโพสต์', 404);
  const [row] = await db.select({ url: attachments.url, name: attachments.name }).from(attachments).where(eq(attachments.id, photoId)).limit(1);
  if (!row) throw new DomainError('NOT_FOUND', 'รูปนี้ถูกลบไปแล้ว', 404);
  const marked = await watermarkPhoto(await loadPhotoBytes(db, row.url), await watermarkLogo(db));
  return { name: watermarkedName(row.name), ...marked };
}

/** Posts every approved post whose time has come. Each post is claimed first, so two runs never post it twice. */
export async function publishDuePosts(
  db: Db,
  now: Date,
  publish: PagePublisher = graphPagePublisher,
): Promise<{ posted: string[]; failed: string[] }> {
  const due = await db
    .select({ id: facebookPosts.id })
    .from(facebookPosts)
    .where(and(eq(facebookPosts.status, 'APPROVED'), lte(facebookPosts.scheduledAt, now)))
    .orderBy(asc(facebookPosts.scheduledAt));

  const posted: string[] = [];
  const failed: string[] = [];
  for (const { id } of due) {
    // Claim: only one run moves it out of APPROVED
    const claimed = await db
      .update(facebookPosts)
      .set({ status: 'POSTING', error: '', updatedAt: new Date() })
      .where(and(eq(facebookPosts.id, id), eq(facebookPosts.status, 'APPROVED')))
      .returning();
    const post = claimed[0];
    if (!post) continue;
    try {
      const rows = post.photoIds.length
        ? await db
            .select({ id: attachments.id, url: attachments.url, name: attachments.name, contentType: attachments.contentType })
            .from(attachments)
            .where(inArray(attachments.id, post.photoIds))
        : [];
      const byId = new Map(rows.map((r) => [r.id, r]));
      const logo = rows.length ? await watermarkLogo(db) : null;
      const photos: PublishPhoto[] = [];
      for (const pid of post.photoIds) {
        const row = byId.get(pid);
        if (!row || !logo) continue;
        // Every photo goes out with the watermark; a photo that cannot take one stops the post rather than going bare
        let marked;
        try {
          marked = await watermarkPhoto(await loadPhotoBytes(db, row.url), logo);
        } catch (err) {
          throw new Error(`ใส่ลายน้ำรูป ${row.name} ไม่สำเร็จ: ${err instanceof Error ? err.message : String(err)}`);
        }
        photos.push({ name: watermarkedName(row.name), contentType: marked.contentType, content: marked.content });
      }
      if (photos.length === 0) throw new Error('รูปในโพสต์ถูกลบไปหมดแล้ว');
      const facebookPostId = await publish({ caption: post.caption, photos });
      await db
        .update(facebookPosts)
        .set({ status: 'POSTED', facebookPostId, postedAt: new Date(), error: '', updatedAt: new Date() })
        .where(eq(facebookPosts.id, id));
      posted.push(id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('Facebook post failed', id, err);
      await db
        .update(facebookPosts)
        .set({ status: 'FAILED', error: message.slice(0, 1000), updatedAt: new Date() })
        .where(and(eq(facebookPosts.id, id), ne(facebookPosts.status, 'POSTED')));
      failed.push(id);
    }
  }
  return { posted, failed };
}
