'use server';

import { revalidatePath } from 'next/cache';
import { getDb } from '@/db/client';
import { DomainError } from '@/domain/errors';
import { type PettyCashPayMethod } from '@/domain/petty-cash';
import { requireDecider, requireWriter } from '@/server/auth/current-user';
import {
  addPettyCashVoucher,
  cancelPettyCashClaim,
  closePettyCashFund,
  decidePettyCashClaim,
  openPettyCashFund,
  payPettyCashClaim,
  removePettyCashVoucher,
  requestPettyCashClaim,
  type PettyCashFundInput,
  type PettyCashVoucherInput,
} from '@/server/services/petty-cash';

export type PcResult<T = undefined> = { ok: true; value: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>): Promise<PcResult<T>> {
  try {
    const value = await fn();
    revalidatePath('/petty-cash', 'layout');
    return { ok: true, value };
  } catch (err) {
    // Domain errors carry user-safe Thai messages; anything else is unexpected and rethrown
    if (err instanceof DomainError) return { ok: false, error: err.message };
    throw err;
  }
}

async function ctx() {
  return { actor: await requireWriter(), db: await getDb() };
}

/** For approving or refusing, which phones and tablets may do */
async function decideCtx() {
  return { actor: await requireDecider(), db: await getDb() };
}

export async function openFundAction(input: PettyCashFundInput) {
  const { actor, db } = await ctx();
  return run(async () => (await openPettyCashFund(db, actor, input)).id);
}

export async function closeFundAction(id: string, closedOn: string, method: PettyCashPayMethod) {
  const { actor, db } = await ctx();
  return run(() => closePettyCashFund(db, actor, id, { closedOn, method }));
}

export async function addVoucherAction(fundId: string, input: PettyCashVoucherInput) {
  const { actor, db } = await ctx();
  return run(async () => (await addPettyCashVoucher(db, actor, fundId, input)).number);
}

export async function removeVoucherAction(id: string) {
  const { actor, db } = await ctx();
  return run(() => removePettyCashVoucher(db, actor, id));
}

export async function requestClaimAction(fundId: string) {
  const { actor, db } = await ctx();
  return run(async () => (await requestPettyCashClaim(db, actor, fundId)).number);
}

export async function decidePettyCashClaimAction(id: string, approve: boolean, note: string) {
  const { actor, db } = await decideCtx();
  return run(() => decidePettyCashClaim(db, actor, id, approve, note));
}

export async function cancelClaimAction(id: string) {
  const { actor, db } = await ctx();
  return run(() => cancelPettyCashClaim(db, actor, id));
}

export async function payClaimAction(id: string, paidOn: string, method: PettyCashPayMethod) {
  const { actor, db } = await ctx();
  return run(() => payPettyCashClaim(db, actor, id, { paidOn, method }));
}
