'use server';

import { revalidatePath } from 'next/cache';
import { getDb } from '@/db/client';
import { DomainError } from '@/domain/errors';
import { requireWriter } from '@/server/auth/current-user';
import { issueMissingWhtCert } from '@/server/services/wht-cert';

export async function issueMissingWhtCertAction(pvId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const actor = await requireWriter();
  const db = await getDb();
  try {
    await issueMissingWhtCert(db, actor, pvId);
  } catch (err) {
    if (err instanceof DomainError) return { ok: false, error: err.message };
    throw err;
  }
  revalidatePath('/exports');
  revalidatePath('/accounting/wht');
  revalidatePath('/inbox');
  return { ok: true };
}
