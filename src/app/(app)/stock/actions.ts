'use server';

import { revalidatePath } from 'next/cache';
import { getDb } from '@/db/client';
import { DomainError } from '@/domain/errors';
import { requireDecider, requireWriter } from '@/server/auth/current-user';
import { can } from '@/server/policy';
import {
  createStockCount,
  decideStockAdjust,
  recordStockMovement,
  requestStockAdjust,
  upsertStockItem,
  type RecordMovementInput,
  type StockCountInput,
  type StockAdjustInput,
  type StockItemFormInput,
} from '@/server/services/stock';

export type StockActionResult = { ok: true; value?: string } | { ok: false; error: string };

async function run(fn: () => Promise<string | void>): Promise<StockActionResult> {
  try {
    const value = await fn();
    revalidatePath('/stock');
    return { ok: true, value: value ?? undefined };
  } catch (err) {
    // Domain errors carry user-safe Thai messages; anything else is unexpected and rethrown
    if (err instanceof DomainError) return { ok: false, error: err.message };
    throw err;
  }
}

export async function saveStockItemAction(input: StockItemFormInput): Promise<StockActionResult> {
  const actor = await requireWriter();
  const db = await getDb();
  return run(async () => (await upsertStockItem(db, actor, input)).id);
}

export async function recordStockMovementAction(input: RecordMovementInput): Promise<StockActionResult> {
  const actor = await requireWriter();
  const db = await getDb();
  return run(() => {
    // หน้าต่างบันทึกรายการสต็อก: จ่ายออก/โอนย้ายจากคลังที่ตัวเองสังกัดเท่านั้น (รับเข้าใช้ฟอร์มรับเข้า)
    if (input.type === 'RECEIVE') throw new DomainError('INVALID_STOCK', 'รับเข้าให้ใช้ปุ่ม สร้างรายการ › รับเข้า');
    if (!can(actor, 'stock.ownStore', { projectId: input.projectId ?? null }))
      throw new DomainError('FORBIDDEN', 'บันทึกได้เฉพาะคลังของโครงการที่คุณสังกัดเท่านั้น', 403);
    return recordStockMovement(db, actor, input);
  });
}

export async function requestStockAdjustAction(input: StockAdjustInput): Promise<StockActionResult> {
  const actor = await requireWriter();
  const db = await getDb();
  return run(async () => (await requestStockAdjust(db, actor, input)).requestNumber);
}

export async function decideStockAdjustAction(requestId: string, approve: boolean): Promise<StockActionResult> {
  const actor = await requireDecider();
  const db = await getDb();
  return run(() => decideStockAdjust(db, actor, requestId, approve));
}

export async function createStockCountAction(input: StockCountInput): Promise<StockActionResult> {
  const actor = await requireWriter();
  const db = await getDb();
  return run(async () => (await createStockCount(db, actor, input)).countNumber);
}

/** Saves a รับเข้า / จ่ายออก / โอนย้าย / ยืม document; value is "<id>|<number>" */
export async function createStockDocAction(input: import('@/server/services/stock-docs').StockDocInput): Promise<StockActionResult> {
  const actor = await requireWriter();
  const db = await getDb();
  const { createStockDoc } = await import('@/server/services/stock-docs');
  return run(async () => {
    const doc = await createStockDoc(db, actor, input);
    return `${doc.id}|${doc.number}`;
  });
}

export async function setReorderPointsAction(input: { stockItemId: string; reorderPoint: number }[]): Promise<StockActionResult> {
  const actor = await requireWriter();
  const db = await getDb();
  const { setReorderPoints } = await import('@/server/services/stock');
  return run(async () => String(await setReorderPoints(db, actor, input)));
}

/** Reads an earlier purchase order PDF into lines for a stock receipt; nothing is saved */
export async function readPoPdfAction(
  input: import('@/server/services/po-pdf-read').PoPdfInput,
): Promise<{ ok: true; value: import('@/server/services/po-pdf-read').PoPdfResult } | { ok: false; error: string }> {
  await requireWriter();
  const { readPoPdf } = await import('@/server/services/po-pdf-read');
  try {
    return { ok: true, value: await readPoPdf(input) };
  } catch (err) {
    if (err instanceof DomainError) return { ok: false, error: err.message };
    throw err;
  }
}
