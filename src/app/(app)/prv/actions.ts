'use server';

import { revalidatePath } from 'next/cache';
import { getDb } from '@/db/client';
import { DomainError } from '@/domain/errors';
import { requireDecider, requireWriter } from '@/server/auth/current-user';
import { createPrv, deletePrv, listTaskClaimProgress, type TaskClaimProgress, transitionPrv, updatePrv, type CreatePrvInput, type PrvTransition } from '@/server/services/prv';

export type PrvActionResult = { ok: true; id?: string } | { ok: false; error: string };

export async function createPrvAction(input: CreatePrvInput): Promise<PrvActionResult> {
  const actor = await requireWriter();
  const db = await getDb();
  try {
    const prv = await createPrv(db, actor, input);
    revalidatePath('/prv');
    return { ok: true, id: prv.id };
  } catch (err) {
    // Domain errors carry user-safe Thai messages; anything else is unexpected and rethrown
    if (err instanceof DomainError) return { ok: false, error: err.message };
    throw err;
  }
}

export async function updatePrvAction(id: string, input: CreatePrvInput): Promise<PrvActionResult> {
  const actor = await requireWriter();
  const db = await getDb();
  try {
    await updatePrv(db, actor, id, input);
    revalidatePath('/prv');
    revalidatePath(`/prv/${id}`);
    return { ok: true, id };
  } catch (err) {
    if (err instanceof DomainError) return { ok: false, error: err.message };
    throw err;
  }
}

/** Board tasks of a project with their progress, for the claim form to take its % from */
export async function listTaskClaimProgressAction(projectId: string, excludePrvId?: string): Promise<TaskClaimProgress[]> {
  const actor = await requireWriter();
  const db = await getDb();
  return listTaskClaimProgress(db, actor, projectId, excludePrvId);
}

export async function deletePrvAction(id: string): Promise<PrvActionResult> {
  const actor = await requireWriter();
  const db = await getDb();
  try {
    await deletePrv(db, actor, id);
    // The menu counts what is waiting for approval on every page
    revalidatePath('/', 'layout');
    return { ok: true };
  } catch (err) {
    if (err instanceof DomainError) return { ok: false, error: err.message };
    throw err;
  }
}

export async function transitionPrvAction(id: string, action: PrvTransition, note = ''): Promise<PrvActionResult> {
  // Sending it is writing it; checking, approving and refusing may be done from a phone
  const actor = action === 'submit' ? await requireWriter() : await requireDecider();
  const db = await getDb();
  try {
    await transitionPrv(db, actor, id, action, note);
    revalidatePath('/prv');
    revalidatePath(`/prv/${id}`);
    revalidatePath('/payables');
    return { ok: true };
  } catch (err) {
    if (err instanceof DomainError) return { ok: false, error: err.message };
    throw err;
  }
}
