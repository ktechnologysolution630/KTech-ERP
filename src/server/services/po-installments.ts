import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Db } from '@/db/client';
import { payables, poInstallments, pos, prvs, vendors, type InstallmentCondition, type SessionUser } from '@/db/schema';
import { DomainError } from '@/domain/errors';
import { D, round2, splitInstallments } from '@/domain/money';
import { assertCan } from '@/server/policy';
import { logActivity } from './activity';
import { lockPo } from './po';

const CONDITIONS = ['BEFORE_PRODUCTION', 'BEFORE_DELIVERY', 'AFTER_DELIVERY', 'OTHER'] as const satisfies readonly InstallmentCondition[];

const rowsSchema = z
  .array(
    z.object({
      name: z.string().trim().min(1, 'กรุณาระบุชื่องวด').max(200),
      percent: z.coerce.number().finite().gt(0, 'เปอร์เซ็นต์แต่ละงวดต้องมากกว่า 0').max(100),
      condition: z.enum(CONDITIONS),
      conditionNote: z.string().trim().max(500).default(''),
    }),
  )
  .min(1, 'ต้องมีอย่างน้อย 1 งวด')
  .max(60);
export type PoInstallmentRowsInput = z.input<typeof rowsSchema>;

/** PO states finance may split: anything not cancelled or rejected */
const SPLITTABLE = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'ORDERED', 'COMPLETED'];

/**
 * Whether the installments of a PO may still be (re)set: nothing claimed or set up for payment against it yet.
 * Returns the reason when not.
 */
async function lockedReason(tx: Db, poId: string): Promise<string | null> {
  const [claim] = await tx
    .select({ n: prvs.prvNumber })
    .from(prvs)
    .where(and(eq(prvs.poId, poId), ne(prvs.status, 'REJECTED')))
    .limit(1);
  if (claim) return `PO นี้มีใบขอเบิก ${claim.n} แล้ว แก้งวดไม่ได้ ถ้าจำเป็นให้ลบหรือตีกลับใบขอเบิกก่อน`;
  const [debt] = await tx
    .select({ id: payables.id })
    .from(payables)
    .where(and(eq(payables.poId, poId), ne(payables.status, 'CANCELLED')))
    .limit(1);
  if (debt) return 'PO นี้ตั้งหนี้หรือขอเบิกไปแล้ว แก้งวดไม่ได้';
  const notPending = await tx
    .select({ id: poInstallments.id })
    .from(poInstallments)
    .where(and(eq(poInstallments.poId, poId), ne(poInstallments.status, 'PENDING')))
    .limit(1);
  if (notPending.length) return 'มีงวดที่เบิกไปแล้ว แก้งวดไม่ได้';
  return null;
}

/** Can finance still change this PO's installments? For showing the button. */
export async function canEditPoInstallments(db: Db, poId: string): Promise<boolean> {
  return (await lockedReason(db, poId)) === null;
}

/**
 * Finance splits an installment PO into payment installments by %: the shares must add up to 100% and
 * the amounts are worked out from the PO total. Replaces the PO's installments while nothing has been
 * claimed against it yet.
 */
export async function setPoInstallments(db: Db, actor: SessionUser, poId: string, input: PoInstallmentRowsInput) {
  assertCan(actor, 'po.installments');
  if (!z.string().uuid().safeParse(poId).success) throw new DomainError('NOT_FOUND', 'ไม่พบใบสั่งซื้อ', 404);
  const parsed = rowsSchema.safeParse(input);
  if (!parsed.success) throw new DomainError('INVALID_INSTALLMENTS', parsed.error.issues[0].message);
  const rows = parsed.data;

  return db.transaction(async (tx) => {
    const po = await lockPo(tx, poId);
    if (po.paymentType !== 'INSTALLMENT') throw new DomainError('INVALID_INSTALLMENTS', `${po.number} ไม่ได้เลือกแบ่งจ่ายหลายงวด`);
    if (!SPLITTABLE.includes(po.status)) throw new DomainError('INVALID_STATUS', `${po.number} ถูกยกเลิกแล้ว`, 409);
    const reason = await lockedReason(tx, poId);
    if (reason) throw new DomainError('INSTALLMENTS_LOCKED', reason, 409);

    const amounts = splitInstallments(D(po.gross), rows.map((r) => ({ percent: D(r.percent) })));
    await tx.delete(poInstallments).where(eq(poInstallments.poId, poId));
    await tx.insert(poInstallments).values(
      rows.map((r, i) => ({
        poId,
        seq: i + 1,
        name: r.name,
        percent: round2(D(r.percent)).toFixed(2),
        amount: amounts[i].toFixed(2),
        condition: r.condition,
        conditionNote: r.conditionNote,
        status: 'PENDING' as const,
      })),
    );
    await logActivity(tx, {
      entityType: 'PO',
      entityId: poId,
      action: 'UPDATE',
      userId: actor.id, actor,
      note: `แบ่งงวด: ${rows.map((r) => `${r.name} ${r.percent}%`).join(', ')}`,
    });
    return { count: rows.length };
  });
}

/** Approved installment POs with no installments yet: waiting for finance to split them */
export async function listPosToSplit(db: Db) {
  return db
    .select({ id: pos.id, number: pos.number, gross: pos.gross, vendorName: vendors.name, createdAt: pos.createdAt })
    .from(pos)
    .leftJoin(vendors, eq(vendors.id, pos.vendorId))
    .where(
      and(
        eq(pos.paymentType, 'INSTALLMENT'),
        inArray(pos.status, ['APPROVED', 'ORDERED', 'COMPLETED']),
        sql`not exists (select 1 from ${poInstallments} where ${poInstallments.poId} = ${pos.id})`,
      ),
    )
    .orderBy(pos.createdAt);
}
