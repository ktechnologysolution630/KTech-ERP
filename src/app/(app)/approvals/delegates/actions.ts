'use server';

import { revalidatePath } from 'next/cache';
import { getDb } from '@/db/client';
import { DomainError } from '@/domain/errors';
import { requireWriter } from '@/server/auth/current-user';
import { cancelDelegation, createDelegation, type DelegationInput } from '@/server/services/delegations';

type Result = { ok: true } | { ok: false; error: string };

async function attempt(run: () => Promise<unknown>): Promise<Result> {
  try {
    await run();
    // The layout too: the K Tec Approve menu and its count follow who stands in for whom
    revalidatePath('/', 'layout');
    return { ok: true };
  } catch (err) {
    if (err instanceof DomainError) return { ok: false, error: err.message };
    throw err;
  }
}

export async function createDelegationAction(input: DelegationInput): Promise<Result> {
  const actor = await requireWriter();
  const db = await getDb();
  return attempt(() => createDelegation(db, actor, input));
}

export async function cancelDelegationAction(id: string): Promise<Result> {
  const actor = await requireWriter();
  const db = await getDb();
  return attempt(() => cancelDelegation(db, actor, id));
}
