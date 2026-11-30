'use server';

import { revalidatePath } from 'next/cache';
import { getDb } from '@/db/client';
import { DomainError } from '@/domain/errors';
import { requireUser, requireWriter } from '@/server/auth/current-user';
import {
  createVaultEntry,
  deleteVaultEntry,
  revealVaultEntry,
  setVaultMember,
  updateVaultEntry,
  type VaultEntryInput,
} from '@/server/services/vault';

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

async function attempt<T>(run: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, ...(await run()) };
  } catch (err) {
    if (err instanceof DomainError) return { ok: false, error: err.message };
    throw err;
  }
}

export async function saveVaultEntryAction(id: string | null, input: VaultEntryInput): Promise<Result<object>> {
  const actor = await requireWriter();
  const db = await getDb();
  const res = await attempt(async () => {
    if (id) await updateVaultEntry(db, actor, id, input);
    else await createVaultEntry(db, actor, input);
    return {};
  });
  if (res.ok) revalidatePath('/vault');
  return res;
}

export async function deleteVaultEntryAction(id: string): Promise<Result<object>> {
  const actor = await requireWriter();
  const db = await getDb();
  const res = await attempt(async () => {
    await deleteVaultEntry(db, actor, id);
    return {};
  });
  if (res.ok) revalidatePath('/vault');
  return res;
}

/** Reading a password is allowed on phones too: it changes nothing, and it is logged */
export async function revealVaultEntryAction(id: string, purpose: 'VIEW' | 'COPY'): Promise<Result<{ password: string; notes: string }>> {
  const actor = await requireUser();
  const db = await getDb();
  return attempt(() => revealVaultEntry(db, actor, id, purpose === 'COPY' ? 'COPY' : 'VIEW'));
}

export async function setVaultMemberAction(userId: string, allowed: boolean): Promise<Result<object>> {
  const actor = await requireWriter();
  const db = await getDb();
  const res = await attempt(async () => {
    await setVaultMember(db, actor, userId, allowed);
    return {};
  });
  if (res.ok) revalidatePath('/vault');
  return res;
}
