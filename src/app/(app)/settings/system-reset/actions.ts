'use server';

import { revalidatePath } from 'next/cache';
import { getDb } from '@/db/client';
import { DomainError } from '@/domain/errors';
import { requireWriter } from '@/server/auth/current-user';
import { resetSystem, type SystemResetChoice, type SystemResetResult } from '@/server/services/system-reset';

export async function resetSystemAction(
  confirm: string,
  choice: SystemResetChoice,
): Promise<{ ok: true; result: SystemResetResult } | { ok: false; error: string }> {
  const actor = await requireWriter();
  const db = await getDb();
  try {
    const result = await resetSystem(db, actor, confirm, {
      keys: Array.isArray(choice?.keys) ? choice.keys.map(String) : [],
      resetNumbers: Boolean(choice?.resetNumbers),
      all: Boolean(choice?.all),
    });
    revalidatePath('/', 'layout');
    return { ok: true, result };
  } catch (err) {
    if (err instanceof DomainError) return { ok: false, error: err.message };
    throw err;
  }
}
