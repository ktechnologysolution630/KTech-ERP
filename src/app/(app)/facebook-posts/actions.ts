'use server';

import { revalidatePath } from 'next/cache';
import { getDb } from '@/db/client';
import { DomainError } from '@/domain/errors';
import { requireWriter } from '@/server/auth/current-user';
import { approveFacebookPost, createDraftsNow, markFacebookPostPosted, saveFacebookPost, skipFacebookPost } from '@/server/services/facebook-posts';

export type FacebookPostResult = { ok: true } | { ok: false; error: string };

async function run(fn: () => Promise<unknown>): Promise<FacebookPostResult> {
  try {
    await fn();
    revalidatePath('/facebook-posts');
    return { ok: true };
  } catch (err) {
    if (err instanceof DomainError) return { ok: false, error: err.message };
    throw err;
  }
}

/** Saves the words and photos; with approve, approves the post as saved */
export async function saveFacebookPostAction(id: string, input: { caption: string; photoIds: string[] }, approve: boolean): Promise<FacebookPostResult> {
  const actor = await requireWriter();
  const db = await getDb();
  return run(async () => {
    await saveFacebookPost(db, actor, id, input);
    if (approve) await approveFacebookPost(db, actor, id);
  });
}

export async function skipFacebookPostAction(id: string): Promise<FacebookPostResult> {
  const actor = await requireWriter();
  const db = await getDb();
  return run(() => skipFacebookPost(db, actor, id));
}

/** Saves the words and photos as they stand, then records the post as put on the page by hand */
export async function markFacebookPostPostedAction(id: string, input: { caption: string; photoIds: string[] }): Promise<FacebookPostResult> {
  const actor = await requireWriter();
  const db = await getDb();
  return run(async () => {
    await saveFacebookPost(db, actor, id, input);
    await markFacebookPostPosted(db, actor, id);
  });
}

export async function createDraftsNowAction(): Promise<FacebookPostResult & { made?: number }> {
  const actor = await requireWriter();
  const db = await getDb();
  let made = 0;
  const r = await run(async () => {
    made = (await createDraftsNow(db, actor)).length;
  });
  return r.ok ? { ok: true, made } : r;
}
