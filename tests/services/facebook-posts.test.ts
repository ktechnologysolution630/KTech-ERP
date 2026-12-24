import sharp from 'sharp';
import { describe, expect, test } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/test-db';
import { seedBasics } from '../helpers/fixtures';
import { attachments, facebookPosts } from '@/db/schema';
import { addAttachment } from '@/server/services/attachments';
import {
  approveFacebookPost,
  bangkokDay,
  createDraftsForNewPhotos,
  createDraftsNow,
  listFacebookPosts,
  markFacebookPostPosted,
  MAX_PHOTOS_PER_POST,
  publishDuePosts,
  saveFacebookPost,
  skipFacebookPost,
  spreadPick,
  templateCaption,
  type CaptionWriter,
  type PagePublisher,
  watermarkedPostPhoto,
} from '@/server/services/facebook-posts';
import { defaultLogo, watermarkPhoto } from '@/server/services/watermark';

// A real 400×300 grey JPEG, so the watermark step has a photo to work on
const JPEG = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#808080' } }).jpeg().toBuffer();
const photo = (name: string) => new File([new Uint8Array(JPEG)], name, { type: 'image/jpeg' });
const caption: CaptionWriter = async (i) => `อัปเดต ${i.projectName} (${i.albums.join(',')})`;

// Monday 21 Dec 2026, 07:00 in Bangkok (00:00 UTC); Tuesday is the next day
const MONDAY_7AM = new Date('2026-12-21T00:00:00Z');
const TUESDAY = new Date('2026-12-22T00:00:00Z');
const THURSDAY = new Date('2026-12-24T03:00:00Z');

async function setup() {
  const db = await createTestDb();
  const f = await seedBasics(db);
  return { db, f };
}

async function addPhotos(db: Awaited<ReturnType<typeof createTestDb>>, actor: Parameters<typeof addAttachment>[1], projectId: string, n: number, folder: string, at: Date) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const a = await addAttachment(db, actor, { entityType: 'PROJECT', entityId: projectId, file: photo(`p${i}.jpg`), kind: 'PHOTO', folder });
    await db.update(attachments).set({ createdAt: new Date(at.getTime() + i * 60_000) }).where(eq(attachments.id, a.id));
    ids.push(a.id);
  }
  return ids;
}

describe('facebook posts', () => {
  test('bangkokDay works in Bangkok time', () => {
    // 23:30 UTC Sunday is 06:30 Monday in Bangkok
    const d = bangkokDay(new Date('2026-12-20T23:30:00Z'));
    expect(d.weekday).toBe(1);
    expect(d.start.toISOString()).toBe('2026-12-20T17:00:00.000Z');
  });

  test('spreadPick keeps at most max items spread over the list', () => {
    expect(spreadPick([1, 2, 3], 10)).toEqual([1, 2, 3]);
    const picked = spreadPick(Array.from({ length: 30 }, (_, i) => i), 10);
    expect(picked).toHaveLength(10);
    expect(picked[0]).toBe(0);
    expect(picked[9]).toBe(27);
  });

  test('template caption never carries more than the facts given', () => {
    const text = templateCaption({ projectName: 'ศูนย์พักพิง', location: 'ปากช่อง', albums: ['ภาพมุมสูง'], photoCaptions: [], workDone: ['เทพื้น'], from: TUESDAY, to: TUESDAY });
    expect(text).toContain('ศูนย์พักพิง');
    expect(text).toContain('✅ เทพื้น');
    expect(text).toContain('#KTechnologySolution');
  });

  test('a draft per project with new photos, only on draft days, once a day, never reusing photos', async () => {
    const { db, f } = await setup();
    await addPhotos(db, f.users.foreman, f.projectA, 14, 'ภาพมุมสูง', new Date('2026-12-18T02:00:00Z'));

    // Tuesday is not a draft day
    expect(await createDraftsForNewPhotos(db, TUESDAY, caption)).toEqual([]);

    const made = await createDraftsForNewPhotos(db, MONDAY_7AM, caption);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ projectId: f.projectA, photos: MAX_PHOTOS_PER_POST });
    const [post] = await db.select().from(facebookPosts);
    expect(post!.status).toBe('DRAFT');
    expect(post!.caption).toBe('อัปเดต โครงการก่อสร้างคลังสินค้า A (ภาพมุมสูง)');
    expect(post!.sourcePhotoIds).toHaveLength(14);
    // Due at 09:00 Bangkok that day
    expect(post!.scheduledAt.toISOString()).toBe('2026-12-21T02:00:00.000Z');

    // The database stamps the real time; put the draft on the test's Monday so the test passes on any date
    await db.update(facebookPosts).set({ createdAt: MONDAY_7AM }).where(eq(facebookPosts.id, post!.id));

    // Same day again: nothing new
    expect(await createDraftsForNewPhotos(db, new Date(MONDAY_7AM.getTime() + 3600_000), caption)).toEqual([]);
    // Thursday with no new photos: nothing
    expect(await createDraftsForNewPhotos(db, THURSDAY, caption)).toEqual([]);
    // New photos by Thursday make a second draft with only those
    const fresh = await addPhotos(db, f.users.foreman, f.projectA, 3, 'งานหลังคา', new Date('2026-12-23T02:00:00Z'));
    const second = await createDraftsForNewPhotos(db, THURSDAY, caption);
    expect(second).toHaveLength(1);
    const [row] = await db.select().from(facebookPosts).where(eq(facebookPosts.id, second[0]!.postId));
    expect(row!.photoIds).toEqual(fresh);
  });

  test('only admins and owners see and act on posts; edits stay within the draft’s photos', async () => {
    const { db, f } = await setup();
    const ids = await addPhotos(db, f.users.foreman, f.projectA, 4, 'ภาพมุมสูง', new Date('2026-12-18T02:00:00Z'));
    const postId = (await createDraftsForNewPhotos(db, MONDAY_7AM, caption))[0]!.postId;

    await expect(listFacebookPosts(db, f.users.pm)).rejects.toMatchObject({ status: 403 });
    await expect(approveFacebookPost(db, f.users.foreman, postId)).rejects.toMatchObject({ status: 403 });

    const list = await listFacebookPosts(db, f.users.admin);
    expect(list[0]!.photos.map((p) => p.id)).toEqual(ids);

    await expect(saveFacebookPost(db, f.users.admin, postId, { caption: 'x', photoIds: [crypto.randomUUID()] })).rejects.toMatchObject({ status: 400 });
    await expect(saveFacebookPost(db, f.users.admin, postId, { caption: 'x', photoIds: [] })).rejects.toThrow();

    await saveFacebookPost(db, f.users.owner, postId, { caption: 'ข้อความใหม่', photoIds: [ids[2]!, ids[0]!] });
    await skipFacebookPost(db, f.users.owner, postId);
    const [skipped] = await db.select().from(facebookPosts);
    expect(skipped).toMatchObject({ status: 'SKIPPED', caption: 'ข้อความใหม่', photoIds: [ids[2], ids[0]] });
  });

  test('approved posts go out when due, once, and failures are kept with the reason', async () => {
    const { db, f } = await setup();
    await addPhotos(db, f.users.foreman, f.projectA, 2, 'ภาพมุมสูง', new Date('2026-12-18T02:00:00Z'));
    await addPhotos(db, f.users.owner, f.projectB, 2, 'ภาพมุมสูง', new Date('2026-12-18T02:00:00Z'));
    const made = await createDraftsForNewPhotos(db, MONDAY_7AM, caption);
    expect(made).toHaveLength(2);

    const calls: { caption: string; photos: number }[] = [];
    const sent: Awaited<Parameters<PagePublisher>[0]>['photos'] = [];
    const ok: PagePublisher = async (input) => {
      calls.push({ caption: input.caption, photos: input.photos.length });
      sent.push(...input.photos);
      return '123_456';
    };

    // Drafts are never posted
    expect(await publishDuePosts(db, new Date('2026-12-21T03:00:00Z'), ok)).toEqual({ posted: [], failed: [] });

    await approveFacebookPost(db, f.users.admin, made[0]!.postId, MONDAY_7AM);
    // Not yet 09:00
    expect((await publishDuePosts(db, new Date('2026-12-21T01:00:00Z'), ok)).posted).toEqual([]);
    expect((await publishDuePosts(db, new Date('2026-12-21T02:00:00Z'), ok)).posted).toEqual([made[0]!.postId]);
    expect(calls).toEqual([{ caption: expect.stringContaining('อัปเดต'), photos: 2 }]);
    // Every photo goes out watermarked: a JPEG whose bottom-right corner is no longer the plain grey photo
    for (const p of sent) {
      expect(p).toMatchObject({ contentType: 'image/jpeg', name: expect.stringMatching(/\.jpg$/) });
      expect(Buffer.from(p.content).equals(JPEG)).toBe(false);
    }
    // Run again: not posted twice, and a posted post cannot be edited
    expect((await publishDuePosts(db, new Date('2026-12-21T03:00:00Z'), ok)).posted).toEqual([]);
    await expect(skipFacebookPost(db, f.users.admin, made[0]!.postId)).rejects.toMatchObject({ code: 'INVALID_STATE' });
    const [posted] = await db.select().from(facebookPosts).where(eq(facebookPosts.id, made[0]!.postId));
    expect(posted).toMatchObject({ status: 'POSTED', facebookPostId: '123_456' });

    // Approved late: goes at the next run, and a Facebook error is kept
    const late = new Date('2026-12-21T05:00:00Z');
    await approveFacebookPost(db, f.users.admin, made[1]!.postId, late);
    const bad: PagePublisher = async () => {
      throw new Error('Invalid OAuth access token');
    };
    expect((await publishDuePosts(db, late, bad)).failed).toEqual([made[1]!.postId]);
    const [failed] = await db.select().from(facebookPosts).where(eq(facebookPosts.id, made[1]!.postId));
    expect(failed).toMatchObject({ status: 'FAILED', error: 'Invalid OAuth access token' });

    // Approving again retries it
    await approveFacebookPost(db, f.users.admin, made[1]!.postId, late);
    expect((await publishDuePosts(db, late, ok)).posted).toEqual([made[1]!.postId]);
  });

  test('while a post is going up it cannot be approved again; a run cut off shows as failed after 30 minutes', async () => {
    const { db, f } = await setup();
    await addPhotos(db, f.users.foreman, f.projectA, 1, 'ภาพมุมสูง', new Date('2026-12-18T02:00:00Z'));
    const postId = (await createDraftsForNewPhotos(db, MONDAY_7AM, caption))[0]!.postId;
    await approveFacebookPost(db, f.users.admin, postId, MONDAY_7AM);
    let during: unknown;
    const publish: PagePublisher = async () => {
      const [row] = await db.select().from(facebookPosts);
      expect(row!.status).toBe('POSTING');
      during = await approveFacebookPost(db, f.users.admin, postId).catch((e) => e);
      return '1_2';
    };
    expect((await publishDuePosts(db, new Date('2026-12-21T03:00:00Z'), publish)).posted).toEqual([postId]);
    expect(during).toMatchObject({ code: 'INVALID_STATE' });

    // A run cut off mid-way leaves POSTING behind
    await db.update(facebookPosts).set({ status: 'POSTING', updatedAt: new Date(Date.now() - 5 * 60_000) });
    expect((await listFacebookPosts(db, f.users.admin))[0]).toMatchObject({ status: 'POSTING' });
    await db.update(facebookPosts).set({ status: 'POSTING', updatedAt: new Date(Date.now() - 31 * 60_000) });
    const [shown] = await listFacebookPosts(db, f.users.admin);
    expect(shown).toMatchObject({ status: 'FAILED', error: expect.stringContaining('ขัดจังหวะ') });
    await approveFacebookPost(db, f.users.admin, postId);
    const [row] = await db.select().from(facebookPosts);
    expect(row!.status).toBe('APPROVED');
  });

  test('a post put on the page by hand is recorded and never posted by the system', async () => {
    const { db, f } = await setup();
    await addPhotos(db, f.users.foreman, f.projectA, 2, 'ภาพมุมสูง', new Date('2026-12-18T02:00:00Z'));
    const postId = (await createDraftsForNewPhotos(db, MONDAY_7AM, caption))[0]!.postId;
    await approveFacebookPost(db, f.users.admin, postId, MONDAY_7AM);
    await expect(markFacebookPostPosted(db, f.users.pm, postId)).rejects.toMatchObject({ status: 403 });
    await markFacebookPostPosted(db, f.users.admin, postId, MONDAY_7AM);
    const publish: PagePublisher = async () => {
      throw new Error('must not be called');
    };
    expect(await publishDuePosts(db, new Date('2026-12-21T03:00:00Z'), publish)).toEqual({ posted: [], failed: [] });
    const [row] = await db.select().from(facebookPosts);
    expect(row).toMatchObject({ status: 'POSTED', facebookPostId: null });
    // Its photos are not offered again on the next draft day
    expect(await createDraftsForNewPhotos(db, THURSDAY, caption)).toEqual([]);
  });

  test('admins can draft now on any day, once a day', async () => {
    const { db, f } = await setup();
    await addPhotos(db, f.users.foreman, f.projectA, 2, 'ภาพมุมสูง', new Date('2026-12-18T02:00:00Z'));
    await expect(createDraftsNow(db, f.users.pm, TUESDAY, caption)).rejects.toMatchObject({ status: 403 });
    const late = new Date('2026-12-22T06:00:00Z');
    const made = await createDraftsNow(db, f.users.admin, late, caption);
    expect(made).toHaveLength(1);
    const [row] = await db.select().from(facebookPosts);
    // Past 09:00 already: due as soon as it is approved
    expect(row!.scheduledAt.toISOString()).toBe(late.toISOString());
    expect(await createDraftsNow(db, f.users.admin, late, caption)).toEqual([]);
  });

  test('a photo that is not an image stops the post instead of going out without a watermark', async () => {
    const { db, f } = await setup();
    const a = await addAttachment(db, f.users.foreman, {
      entityType: 'PROJECT',
      entityId: f.projectA,
      file: new File([new Uint8Array([1, 2, 3])], 'broken.jpg', { type: 'image/jpeg' }),
      kind: 'PHOTO',
      folder: 'ภาพมุมสูง',
    });
    await db.update(attachments).set({ createdAt: new Date('2026-12-18T02:00:00Z') }).where(eq(attachments.id, a.id));
    const postId = (await createDraftsForNewPhotos(db, MONDAY_7AM, caption))[0]!.postId;
    await approveFacebookPost(db, f.users.admin, postId, MONDAY_7AM);
    const publish: PagePublisher = async () => {
      throw new Error('must not be called');
    };
    expect((await publishDuePosts(db, new Date('2026-12-21T03:00:00Z'), publish)).failed).toEqual([postId]);
    const [row] = await db.select().from(facebookPosts);
    expect(row!.error).toContain('ใส่ลายน้ำ');
  });

  test('photos downloaded to post by hand carry the watermark; only admins, only the post\'s photos', async () => {
    const { db, f } = await setup();
    const ids = await addPhotos(db, f.users.foreman, f.projectA, 2, 'ภาพมุมสูง', new Date('2026-12-18T02:00:00Z'));
    const other = await addPhotos(db, f.users.owner, f.projectB, 1, 'ภาพมุมสูง', new Date('2026-12-21T02:00:00Z'));
    const postId = (await createDraftsForNewPhotos(db, MONDAY_7AM, caption))[0]!.postId;
    const got = await watermarkedPostPhoto(db, f.users.admin, postId, ids[0]!);
    expect(got).toMatchObject({ name: 'p0.jpg', contentType: 'image/jpeg' });
    const meta = await sharp(got.content).metadata();
    expect([meta.width, meta.height]).toEqual([400, 300]);
    await expect(watermarkedPostPhoto(db, f.users.pm, postId, ids[0]!)).rejects.toMatchObject({ status: 403 });
    await expect(watermarkedPostPhoto(db, f.users.admin, postId, other[0]!)).rejects.toMatchObject({ status: 404 });
  });
});

describe('watermark', () => {
  test('logo in the top-left corner and the company name repeated over the whole photo', async () => {
    const grey = await sharp({ create: { width: 1000, height: 800, channels: 3, background: '#404040' } }).png().toBuffer();
    const out = await watermarkPhoto(grey, await defaultLogo());
    const { data, info } = await sharp(out.content).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([1000, 800]);
    const px = (x: number, y: number) => {
      const i = (y * info.width + x) * info.channels;
      return [data[i]!, data[i + 1]!, data[i + 2]!];
    };
    // The logo's blue in the top-left corner
    let blue = 0;
    for (let y = 20; y < 100; y += 2) for (let x = 20; x < 100; x += 2) {
      const [r, , b] = px(x, y);
      if (b - r > 40) blue++;
    }
    expect(blue).toBeGreaterThan(100);
    // The see-through white words lighten the grey in every quarter, but never to solid white
    const light = [0, 0, 0, 0];
    let brightest = 0;
    for (let y = 150; y < info.height; y += 3) {
      for (let x = 0; x < info.width; x += 3) {
        const [r, g, b] = px(x, y);
        brightest = Math.max(brightest, r);
        if (r > 90 && Math.abs(r - b) < 15 && Math.abs(r - g) < 15) light[(y < 400 ? 0 : 2) + (x < 500 ? 0 : 1)]!++;
      }
    }
    for (const q of light) expect(q).toBeGreaterThan(50);
    expect(brightest).toBeLessThan(200);
  });

  test('turns phone photos upright and shrinks very large photos', async () => {
    const big = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: '#336699' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const out = await watermarkPhoto(big, await defaultLogo());
    const meta = await sharp(out.content).metadata();
    // Orientation 6 = rotated 90°: upright it is portrait, longest side 2048
    expect([meta.width, meta.height]).toEqual([1536, 2048]);
  });
});
