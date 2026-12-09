import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { type Db } from '@/db/client';
import {
  boqLines,
  boqs,
  variationOrders,
  poInstallments,
  poLines,
  poRevisions,
  pos,
  prLines,
  projects,
  prs,
  receiptLines,
  receipts,
  users,
  vendors,
  type InstallmentCondition,
  type PoPaymentType,
  type PoStatus,
  type SessionUser,
} from '@/db/schema';
import { DomainError } from '@/domain/errors';
import {
  allocate,
  computeDocTotals,
  D,
  round2,
  splitInstallments,
  sum,
  type Decimal,
  type VatMode,
} from '@/domain/money';
import { PO_APPROVER_ROLES, poFallsToOwner } from '@/domain/po-approval';
import { normaliseSchedule, type CreditBasis, type PayMethod } from '@/domain/payment-terms';
import { assertCan, isSiteScopedOnly } from '@/server/policy';
import { logActivity } from './activity';
import { assertOverrunApproved } from './boq-overrun';
import { checkBoqUsageAlerts } from './boq-usage-alerts';
import { notify, usersWithRole } from './notifications';
import { nextDocNumber } from './numbering';
import { listPoPriceIncreases } from './price-history';
import { orderedQtyByPrLine, registerOrderedQtyResolver } from './pr';

export interface PoLineInput {
  id?: string;
  prLineId?: string | null;
  itemId?: string | null;
  boqLineId?: string | null;
  description: string;
  unitName: string;
  qty: Decimal | string | number;
  unitPrice: Decimal | string | number;
  discount?: Decimal | string | number;
  /** Longer specification under the item name */
  detail?: string;
}

/** The order's printed header */
export interface PoHeader {
  docDate: string | null;
  department: string;
  requesterName: string;
  paymentTerms: string;
}

export interface PoInstallmentInput {
  name: string;
  percent?: Decimal | string | number | null;
  amount?: Decimal | string | number | null;
  condition: InstallmentCondition;
  conditionNote?: string;
}

export interface PoTerms {
  billingSchedule: string;
  creditBasis: CreditBasis;
  chequeSchedule: string;
  payMethod: PayMethod;
}

/** Header columns to write; a field left out keeps what is stored */
function headerOf(h: Partial<PoHeader> | undefined) {
  if (!h) return {};
  return {
    docDate: h.docDate === undefined ? undefined : h.docDate || null,
    department: h.department?.trim().slice(0, 200),
    requesterName: h.requesterName?.trim().slice(0, 200),
    paymentTerms: h.paymentTerms?.trim().slice(0, 500),
  };
}

export interface PoInput {
  projectId: string | null;
  vendorId: string;
  paymentType: PoPaymentType;
  creditDays?: number | null;
  /** Billing / cheque terms; anything left out comes from the vendor */
  terms?: Partial<PoTerms>;
  /** Left out, a new PO's header is blank and an existing one keeps its own */
  header?: Partial<PoHeader>;
  vatMode: VatMode;
  billDiscount: Decimal | string | number;
  shipping: Decimal | string | number;
  deliveryDate?: string | null;
  deliveryAddress?: string;
  note?: string;
  reason?: string;
  /** The vendor's contact as typed on the form; a change is kept in the vendor register */
  vendorContact?: string;
  lines: PoLineInput[];
  installments?: PoInstallmentInput[];
}

/**
 * Keeps the contact typed on a PO in the vendor register, so the next document starts from it. Whoever
 * may save a PO may also edit vendors (master.manage covers every po.manage role).
 */
async function saveVendorContact(tx: Db, actor: SessionUser, vendorId: string, contact: string | undefined) {
  if (contact === undefined) return;
  const name = contact.trim().slice(0, 200);
  const [vendor] = await tx.select({ id: vendors.id, contactPerson: vendors.contactPerson }).from(vendors).where(eq(vendors.id, vendorId)).limit(1);
  if (!vendor || vendor.contactPerson === name) return;
  await tx.update(vendors).set({ contactPerson: name, updatedAt: new Date() }).where(eq(vendors.id, vendorId));
  await logActivity(tx, {
    userId: actor.id, actor,
    entityType: 'VENDOR',
    entityId: vendorId,
    action: 'UPDATE',
    note: `ผู้ติดต่อ: ${vendor.contactPerson || '-'} → ${name || '-'} (จากใบสั่งซื้อ)`,
  });
}

export interface SerializedPoRevisionPayload {
  projectId: string | null;
  vendorId: string;
  paymentType: PoPaymentType;
  creditDays: number | null;
  /** Absent in revisions saved before billing terms existed */
  terms?: PoTerms;
  /** Absent in revisions saved before the printed header existed */
  header?: Partial<PoHeader>;
  vatMode: VatMode;
  billDiscount: string;
  shipping: string;
  deliveryDate: string | null;
  deliveryAddress: string;
  note: string;
  reason: string;
  submittedForApproval?: boolean;
  lines: {
    id?: string;
    prLineId: string | null;
    itemId: string | null;
    /** Absent in revisions saved before BOQ linking existed */
    boqLineId?: string | null;
    description: string;
    detail?: string;
    unitName: string;
    qty: string;
    unitPrice: string;
    discount: string;
  }[];
  installments?: {
    name: string;
    percent: string | null;
    amount: string | null;
    condition: InstallmentCondition;
    conditionNote: string;
  }[];
}

// Register orderedQtyByPrLine resolver on module load
registerOrderedQtyResolver(async (db, prLineIds) => {
  if (prLineIds.length === 0) return new Map();
  const rows = await db
    .select({
      prLineId: poLines.prLineId,
      qty: poLines.qty,
    })
    .from(poLines)
    .innerJoin(pos, and(eq(pos.id, poLines.poId), ne(pos.status, 'CANCELLED')))
    .where(inArray(poLines.prLineId, prLineIds));

  const map = new Map<string, Decimal>();
  for (const r of rows) {
    if (!r.prLineId) continue;
    const prev = map.get(r.prLineId) ?? D(0);
    map.set(r.prLineId, prev.plus(D(r.qty)));
  }
  return map;
});

// Hook for committed PV gross check (populated in Task 11)
let pvCommittedGrossResolver: (tx: Db, poId: string) => Promise<Decimal> = async () => D(0);
export function registerPvCommittedGrossResolver(
  fn: (tx: Db, poId: string) => Promise<Decimal>,
) {
  pvCommittedGrossResolver = fn;
}

// Hook for non-cancelled payable count check on cancelPo (populated in Task 10)
let poHasPayablesResolver: (tx: Db, poId: string) => Promise<boolean> = async () => false;
export function registerPoHasPayablesResolver(fn: (tx: Db, poId: string) => Promise<boolean>) {
  poHasPayablesResolver = fn;
}

export async function lockPo(tx: Db, poId: string) {
  await tx.execute(sql`SELECT id FROM pos WHERE id = ${poId} FOR UPDATE`);
  const [po] = await tx.select().from(pos).where(eq(pos.id, poId)).limit(1);
  if (!po) throw new DomainError('NOT_FOUND', 'ไม่พบใบสั่งซื้อ', 404);
  return po;
}

export async function receivedQtyByPoLine(
  db: Db,
  poId: string,
): Promise<Map<string, Decimal>> {
  const rows = await db
    .select({
      poLineId: receiptLines.poLineId,
      qty: receiptLines.qty,
    })
    .from(receiptLines)
    .innerJoin(
      receipts,
      and(
        eq(receipts.id, receiptLines.receiptId),
        eq(receipts.poId, poId),
        eq(receipts.status, 'CONFIRMED'),
      ),
    );

  const map = new Map<string, Decimal>();
  for (const r of rows) {
    map.set(r.poLineId, (map.get(r.poLineId) ?? D(0)).plus(D(r.qty)));
  }
  return map;
}

/** A PO line may only draw on a material line of its own project's main BOQ. */
async function assertBoqLinesBelongToProject(
  tx: Db,
  projectId: string | null,
  lines: { boqLineId?: string | null }[],
) {
  const ids = [...new Set(lines.map((l) => l.boqLineId).filter((x): x is string => Boolean(x)))];
  if (ids.length === 0) return;
  if (!projectId) {
    throw new DomainError('BOQ_LINE_MISMATCH', 'PO ของสำนักงานอ้างอิงรายการ BOQ ไม่ได้');
  }
  const rows = await tx
    .select({
      id: boqLines.id,
      isCategory: boqLines.isCategory,
      projectId: boqs.projectId,
      kind: boqs.kind,
      voStatus: variationOrders.status,
    })
    .from(boqLines)
    .innerJoin(boqs, eq(boqs.id, boqLines.boqId))
    .leftJoin(variationOrders, eq(variationOrders.id, boqs.voId))
    .where(inArray(boqLines.id, ids));
  // Purchasable budget = main BOQ plus BOQs of approved variation orders
  const valid = rows.filter(
    (r) =>
      r.projectId === projectId &&
      !r.isCategory &&
      (r.kind === 'MAIN' || (r.kind === 'VO' && r.voStatus === 'APPROVED')),
  );
  if (valid.length !== ids.length) {
    throw new DomainError(
      'BOQ_LINE_MISMATCH',
      'รายการ BOQ ที่อ้างอิงต้องเป็นรายการวัสดุใน BOQ หลัก หรือ BOQ ของ VO ที่อนุมัติแล้วของโครงการนี้',
    );
  }
}

async function validateAndComputePo(
  tx: Db,
  input: PoInput,
  excludePoId?: string,
) {
  if (!input.lines || input.lines.length === 0) {
    throw new DomainError('EMPTY_PO', 'ต้องมีรายการสินค้าอย่างน้อย 1 รายการ');
  }

  const [vendor] = await tx
    .select()
    .from(vendors)
    .where(eq(vendors.id, input.vendorId))
    .limit(1);
  if (!vendor) {
    throw new DomainError('INVALID_VENDOR', 'ไม่พบผู้ขาย');
  }

  for (const l of input.lines) {
    if (!l.description?.trim() || !l.unitName?.trim()) {
      throw new DomainError('INVALID_LINE', 'กรุณาระบุชื่อรายการและหน่วยนับให้ครบถ้วน');
    }
    if (D(l.qty).lte(0)) {
      throw new DomainError('INVALID_QTY', 'จำนวนสั่งซื้อต้องมากกว่า 0');
    }
    if (D(l.unitPrice).lt(0)) {
      throw new DomainError('INVALID_PRICE', 'ราคาต่อหน่วยต้องไม่ติดลบ');
    }
  }

  await assertBoqLinesBelongToProject(tx, input.projectId, input.lines);

  // Validate PR lines if linked
  const prLineIds = input.lines.map((l) => l.prLineId).filter((x): x is string => Boolean(x));
  if (prLineIds.length > 0) {
    const prLineRows = await tx
      .select({
        id: prLines.id,
        qty: prLines.qty,
        boqLineId: prLines.boqLineId,
        prId: prs.id,
        prStatus: prs.status,
        projectId: prs.projectId,
      })
      .from(prLines)
      .innerJoin(prs, eq(prs.id, prLines.prId))
      .where(inArray(prLines.id, prLineIds));

    if (prLineRows.length !== new Set(prLineIds).size) {
      throw new DomainError('INVALID_PR_LINE', 'ไม่พบรายการใบขอซื้อที่อ้างอิง');
    }

    const orderedMap = await orderedQtyByPrLine(tx, prLineIds);

    // If updating an existing PO, subtract its own current quantities from orderedMap
    if (excludePoId) {
      const ownLines = await tx.select().from(poLines).where(eq(poLines.poId, excludePoId));
      for (const ol of ownLines) {
        if (ol.prLineId && orderedMap.has(ol.prLineId)) {
          orderedMap.set(ol.prLineId, orderedMap.get(ol.prLineId)!.minus(D(ol.qty)));
        }
      }
    }

    for (const l of input.lines) {
      if (!l.prLineId) continue;
      const meta = prLineRows.find((r) => r.id === l.prLineId)!;
      if (meta.prStatus !== 'APPROVED') {
        throw new DomainError('PR_NOT_APPROVED', 'รายการใบขอซื้อยังไม่ได้รับอนุมัติ');
      }
      if (meta.projectId !== input.projectId) {
        throw new DomainError('PROJECT_MISMATCH', 'โครงการของ PO ต้องตรงกับโครงการของ PR');
      }
      const alreadyOrdered = orderedMap.get(l.prLineId) ?? D(0);
      const remaining = D(meta.qty).minus(alreadyOrdered);
      if (D(l.qty).gt(remaining)) {
        throw new DomainError(
          'OVER_PR_QTY',
          'จำนวนสั่งซื้อเกินจำนวนคงเหลือในใบขอซื้อ (PR)',
          409,
        );
      }
      // A line ordered from a PR draws on the BOQ line the PR named, unless the buyer chose one
      if (!l.boqLineId && meta.boqLineId) l.boqLineId = meta.boqLineId;
    }
  }

  const totals = computeDocTotals({
    vatMode: input.vatMode,
    billDiscount: D(input.billDiscount ?? 0),
    shipping: D(input.shipping ?? 0),
    lines: input.lines.map((l) => ({
      qty: D(l.qty),
      unitPrice: D(l.unitPrice),
      discount: D(l.discount ?? 0),
    })),
  });

  const creditDays =
    input.paymentType === 'CREDIT'
      ? (input.creditDays ?? vendor.defaultCreditDays ?? 30)
      : null;

  let installmentAmounts: Decimal[] = [];
  // Finance sets the installments on the PO page later (setPoInstallments); purchasing may leave them out
  if (input.paymentType === 'INSTALLMENT' && input.installments?.length) {
    const parts = input.installments.map((inst) => {
      if (inst.percent !== undefined && inst.percent !== null && inst.percent !== '') {
        return { percent: D(inst.percent) };
      }
      return { amount: D(inst.amount ?? 0) };
    });
    installmentAmounts = splitInstallments(totals.gross, parts);
  }

  let terms: PoTerms;
  try {
    terms = {
      billingSchedule: normaliseSchedule(input.terms?.billingSchedule ?? vendor.billingSchedule),
      creditBasis: input.terms?.creditBasis ?? vendor.creditBasis,
      chequeSchedule: normaliseSchedule(input.terms?.chequeSchedule ?? vendor.chequeSchedule),
      payMethod: input.terms?.payMethod ?? vendor.defaultPayMethod,
    };
  } catch {
    throw new DomainError('INVALID_TERMS', 'รอบวางบิลหรือรอบรับเช็คไม่ถูกต้อง ระบุวันที่ 1–31 หรือวันในสัปดาห์', 400);
  }

  return { totals, creditDays, installmentAmounts, terms };
}

export async function createPo(
  db: Db,
  actor: SessionUser,
  input: PoInput,
): Promise<{ id: string; number: string }> {
  assertCan(actor, 'po.manage');
  return db.transaction(async (tx) => {
    const { totals, creditDays, installmentAmounts, terms } = await validateAndComputePo(tx, input);
    await saveVendorContact(tx as unknown as Db, actor, input.vendorId, input.vendorContact);
    const number = await nextDocNumber(tx, 'PO');

    const [created] = await tx
      .insert(pos)
      .values({
        number,
        projectId: input.projectId,
        vendorId: input.vendorId,
        createdBy: actor.id,
        status: 'DRAFT',
        paymentType: input.paymentType,
        creditDays,
        ...terms,
        ...headerOf(input.header),
        vatMode: input.vatMode,
        billDiscount: totals.billDiscount.toFixed(2),
        shipping: totals.shipping.toFixed(2),
        beforeVat: totals.beforeVat.toFixed(2),
        vat: totals.vat.toFixed(2),
        gross: totals.gross.toFixed(2),
        deliveryDate: input.deliveryDate || null,
        deliveryAddress: input.deliveryAddress ?? '',
        note: input.note ?? '',
        currentRevision: 0,
      })
      .returning();

    await tx.insert(poLines).values(
      input.lines.map((l, idx) => {
        const cl = totals.lines[idx];
        return {
          poId: created.id,
          prLineId: l.prLineId ?? null,
          itemId: l.itemId ?? null,
          boqLineId: l.boqLineId ?? null,
          description: l.description.trim(),
          detail: l.detail?.trim() ?? '',
          unitName: l.unitName.trim(),
          qty: D(l.qty).toDecimalPlaces(3).toFixed(3),
          unitPrice: round2(D(l.unitPrice)).toFixed(2),
          discount: round2(D(l.discount ?? 0)).toFixed(2),
          sort: idx,
          allocatedBeforeVat: cl.allocatedBeforeVat.toFixed(2),
          vat: cl.vat.toFixed(2),
          gross: cl.gross.toFixed(2),
          unitGross: cl.unitGross.toDecimalPlaces(6).toFixed(6),
        };
      }),
    );

    if (input.paymentType === 'INSTALLMENT' && input.installments?.length) {
      await tx.insert(poInstallments).values(
        input.installments.map((inst, idx) => ({
          poId: created.id,
          seq: idx + 1,
          name: inst.name.trim(),
          percent:
            inst.percent !== undefined && inst.percent !== null && inst.percent !== ''
              ? round2(D(inst.percent)).toFixed(2)
              : null,
          amount: installmentAmounts[idx].toFixed(2),
          condition: inst.condition,
          conditionNote: inst.conditionNote ?? '',
          status: 'PENDING' as const,
        })),
      );
    }

    await logActivity(tx, {
      entityType: 'PO',
      entityId: created.id,
      action: 'create',
      userId: actor.id, actor,
    });

    return { id: created.id, number: created.number };
  });
}

export async function updatePo(
  db: Db,
  actor: SessionUser,
  id: string,
  input: PoInput,
): Promise<void> {
  assertCan(actor, 'po.manage');
  await db.transaction(async (tx) => {
    const po = await lockPo(tx, id);
    const { totals, creditDays, installmentAmounts, terms } = await validateAndComputePo(
      tx,
      input,
      id,
    );
    await saveVendorContact(tx as unknown as Db, actor, input.vendorId, input.vendorContact);

    if (po.status === 'DRAFT' || po.status === 'REJECTED') {
      await tx
        .update(pos)
        .set({
          projectId: input.projectId,
          vendorId: input.vendorId,
          paymentType: input.paymentType,
          creditDays,
          ...terms,
          ...headerOf(input.header),
          vatMode: input.vatMode,
          billDiscount: totals.billDiscount.toFixed(2),
          shipping: totals.shipping.toFixed(2),
          beforeVat: totals.beforeVat.toFixed(2),
          vat: totals.vat.toFixed(2),
          gross: totals.gross.toFixed(2),
          deliveryDate: input.deliveryDate || null,
          deliveryAddress: input.deliveryAddress ?? '',
          note: input.note ?? '',
          updatedAt: new Date(),
        })
        .where(eq(pos.id, id));

      await tx.delete(poLines).where(eq(poLines.poId, id));
      await tx.insert(poLines).values(
        input.lines.map((l, idx) => {
          const cl = totals.lines[idx];
          return {
            poId: id,
            prLineId: l.prLineId ?? null,
            itemId: l.itemId ?? null,
            boqLineId: l.boqLineId ?? null,
            description: l.description.trim(),
          detail: l.detail?.trim() ?? '',
            unitName: l.unitName.trim(),
            qty: D(l.qty).toDecimalPlaces(3).toFixed(3),
            unitPrice: round2(D(l.unitPrice)).toFixed(2),
            discount: round2(D(l.discount ?? 0)).toFixed(2),
            sort: idx,
            allocatedBeforeVat: cl.allocatedBeforeVat.toFixed(2),
            vat: cl.vat.toFixed(2),
            gross: cl.gross.toFixed(2),
            unitGross: cl.unitGross.toDecimalPlaces(6).toFixed(6),
          };
        }),
      );

      await tx.delete(poInstallments).where(eq(poInstallments.poId, id));
      if (input.paymentType === 'INSTALLMENT' && input.installments?.length) {
        await tx.insert(poInstallments).values(
          input.installments.map((inst, idx) => ({
            poId: id,
            seq: idx + 1,
            name: inst.name.trim(),
            percent:
              inst.percent !== undefined && inst.percent !== null && inst.percent !== ''
                ? round2(D(inst.percent)).toFixed(2)
                : null,
            amount: installmentAmounts[idx].toFixed(2),
            condition: inst.condition,
            conditionNote: inst.conditionNote ?? '',
            status: 'PENDING' as const,
          })),
        );
      }

      await logActivity(tx, {
        entityType: 'PO',
        entityId: id,
        action: 'update',
        userId: actor.id, actor,
      });
      return;
    }

    if (po.status === 'APPROVED' || po.status === 'ORDERED') {
      const existingLines = await tx
        .select()
        .from(poLines)
        .where(eq(poLines.poId, id))
        .orderBy(asc(poLines.sort));
      const receivedMap = await receivedQtyByPoLine(tx, id);

      for (const el of existingLines) {
        const recQty = receivedMap.get(el.id) ?? D(0);
        const matchNew = input.lines.find((nl) => nl.id === el.id);
        if (!matchNew) {
          if (recQty.gt(0)) {
            throw new DomainError(
              'LINE_HAS_RECEIPTS',
              'ไม่สามารถลบรายการที่มีการรับของแล้วได้',
              409,
            );
          }
        } else if (D(matchNew.qty).lt(recQty)) {
          throw new DomainError(
            'QTY_BELOW_RECEIVED',
            'ไม่สามารถลดจำนวนให้ต่ำกว่าจำนวนที่รับของแล้วได้',
            409,
          );
        }
      }

      const committedPvGross = await pvCommittedGrossResolver(tx, id);
      if (totals.gross.lt(committedPvGross)) {
        throw new DomainError(
          'GROSS_BELOW_PV',
          'ไม่สามารถลดยอดรวม PO ให้ต่ำกว่ายอดใบสำคัญจ่าย (PV) ที่ตั้งเบิกหรือจ่ายแล้วได้',
          409,
        );
      }

      const payload: SerializedPoRevisionPayload = {
        projectId: input.projectId,
        vendorId: input.vendorId,
        paymentType: input.paymentType,
        creditDays,
        terms,
        header: input.header,
        vatMode: input.vatMode,
        billDiscount: totals.billDiscount.toFixed(2),
        shipping: totals.shipping.toFixed(2),
        deliveryDate: input.deliveryDate || null,
        deliveryAddress: input.deliveryAddress ?? '',
        note: input.note ?? '',
        reason: input.reason ?? 'แก้ไขใบสั่งซื้อ',
        submittedForApproval: false,
        lines: input.lines.map((l) => ({
          id: l.id,
          prLineId: l.prLineId ?? null,
          itemId: l.itemId ?? null,
          boqLineId: l.boqLineId ?? null,
          description: l.description.trim(),
          detail: l.detail?.trim() ?? '',
          unitName: l.unitName.trim(),
          qty: D(l.qty).toDecimalPlaces(3).toFixed(3),
          unitPrice: round2(D(l.unitPrice)).toFixed(2),
          discount: round2(D(l.discount ?? 0)).toFixed(2),
        })),
        installments: input.installments?.map((inst) => ({
          name: inst.name.trim(),
          percent:
            inst.percent !== undefined && inst.percent !== null && inst.percent !== ''
              ? round2(D(inst.percent)).toFixed(2)
              : null,
          amount:
            inst.amount !== undefined && inst.amount !== null && inst.amount !== ''
              ? round2(D(inst.amount)).toFixed(2)
              : null,
          condition: inst.condition,
          conditionNote: inst.conditionNote ?? '',
        })),
      };

      const nextRev = (po.approvedRevision ?? 0) + 1;
      await tx
        .update(pos)
        .set({
          currentRevision: nextRev,
          pendingRevision: payload,
          updatedAt: new Date(),
        })
        .where(eq(pos.id, id));

      await logActivity(tx, {
        entityType: 'PO',
        entityId: id,
        action: 'update',
        userId: actor.id, actor,
        note: `สร้างฉบับแก้ไขครั้งที่ ${nextRev}: ${payload.reason}`,
      });
      await applyOrSubmitRevision(tx, actor, { ...po, currentRevision: nextRev, pendingRevision: payload }, payload, totals);
      return;
    }

    throw new DomainError('INVALID_STATE', 'ไม่สามารถแก้ไข PO ในสถานะนี้ได้', 409);
  });
}

const dearerNote = (count: number) => (count > 0 ? ` — มี ${count} รายการราคาสูงกว่ารอบที่แล้ว` : '');

/**
 * An edit to an approved PO takes effect at once: lines, totals and unclaimed installments change
 * as soon as it is saved. Only an edit that puts a BOQ category over budget without the owner's AP
 * still waits, sent to the approvers as before, so the owner's budget rule holds.
 */
async function applyOrSubmitRevision(
  tx: Db,
  actor: SessionUser,
  po: typeof pos.$inferSelect,
  payload: SerializedPoRevisionPayload,
  totals: Awaited<ReturnType<typeof validateAndComputePo>>['totals'],
): Promise<'applied' | 'submitted'> {
  try {
    await assertOverrunApproved(
      tx,
      po,
      payload.lines.map((l, i) => ({ boqLineId: l.boqLineId ?? null, netBeforeVat: totals.lines[i].allocatedBeforeVat })),
    );
  } catch (e) {
    if (!(e instanceof DomainError) || e.code !== 'BOQ_OVERRUN') throw e;
    if (!payload.submittedForApproval) await submitPoRevision(tx, actor, po, payload);
    return 'submitted';
  }
  await applyPoRevision(tx, actor, po, payload, totals, { auto: true });
  return 'applied';
}

async function submitPoRevision(
  tx: Db,
  actor: SessionUser,
  po: typeof pos.$inferSelect,
  payload: SerializedPoRevisionPayload,
): Promise<void> {
  const id = po.id;
  payload.submittedForApproval = true;
  await tx
    .update(pos)
    .set({ pendingRevision: payload, updatedAt: new Date() })
    .where(eq(pos.id, id));

  const approvers = await poApproversFor(tx, po.createdBy);
  const dearer = await listPoPriceIncreases(tx, { id, vatMode: payload.vatMode, createdAt: po.createdAt, lines: payload.lines });
  await notify(tx, approvers, {
    title: `PO ${po.number} (แก้ไขครั้งที่ ${po.currentRevision}) รออนุมัติ${dearerNote(dearer.length)}`,
    href: `/po/${po.id}`,
    category: 'PO',
    level: dearer.length > 0 ? 'WARNING' : undefined,
    projectId: payload.projectId ?? po.projectId,
  });
  await logActivity(tx, {
    entityType: 'PO',
    entityId: id,
    action: 'submit',
    userId: actor.id, actor,
    note: `ส่งขออนุมัติฉบับแก้ไขครั้งที่ ${po.currentRevision} (หมวด BOQ เกินงบ ต้องมีใบ AP)`,
  });
}

export async function submitPo(db: Db, actor: SessionUser, id: string): Promise<void> {
  assertCan(actor, 'po.manage');
  await db.transaction(async (tx) => {
    const po = await lockPo(tx, id);

    if (po.pendingRevision) {
      const payload = po.pendingRevision as SerializedPoRevisionPayload;
      const { totals } = await validateAndComputePo(
        tx,
        {
          ...payload,
          lines: payload.lines,
          installments: payload.installments,
        },
        id,
      );
      // A revision saved before edits took effect at once (or one held for a BOQ AP) is applied now
      await applyOrSubmitRevision(tx, actor, po, payload, totals);
      return;
    }

    if (po.status !== 'DRAFT' && po.status !== 'REJECTED') {
      throw new DomainError('INVALID_STATE', 'ส่งขออนุมัติไม่ได้ในสถานะปัจจุบัน', 409);
    }

    // The purchasing head checks a PO before the owner approves it. One the head sends themselves
    // counts as checked by them and goes straight on to the owner.
    const sentByHead = actor.roles.includes('PURCHASING_HEAD');
    await tx
      .update(pos)
      .set({
        status: sentByHead ? 'PENDING_APPROVAL' : 'PENDING_REVIEW',
        reviewedBy: sentByHead ? actor.id : null,
        reviewedAt: sentByHead ? new Date() : null,
        rejectReason: null,
        updatedAt: new Date(),
      })
      .where(eq(pos.id, id));

    if (sentByHead) {
      await notifyPoApprovers(tx, po);
    } else {
      // The head is warned of dearer lines too, as the approver will be
      const dearer = await dearerLinesOf(tx, po);
      const heads = (await usersWithRole(tx, ['PURCHASING_HEAD'])).filter((uid) => uid !== actor.id);
      await notify(tx, heads, {
        title: `ใบสั่งซื้อ ${po.number} รอหัวหน้าจัดซื้อตรวจสอบ${dearerNote(dearer)}`,
        href: `/po/${po.id}`,
        category: 'PO',
        level: dearer > 0 ? 'WARNING' : undefined,
        projectId: po.projectId,
      });
    }

    await logActivity(tx, {
      entityType: 'PO',
      entityId: id,
      action: 'submit',
      userId: actor.id, actor,
    });

    // The PO now commits its BOQ budget
    await checkBoqUsageAlerts(tx, await boqLineIdsOfPo(tx, id));
  });
}

/** Tells whoever may approve the PO at its amount that it waits, flagging lines dearer than last time */
/**
 * Who is told a PO waits for approval: the purchasing heads and GMs other than its creator. The owner
 * only when none is left to approve it.
 */
async function poApproversFor(tx: Db, createdBy: string): Promise<string[]> {
  const approvers = await usersWithRole(tx, [...PO_APPROVER_ROLES]);
  if (!poFallsToOwner(createdBy, approvers)) return approvers.filter((uid) => uid !== createdBy);
  return usersWithRole(tx, ['OWNER']);
}

async function notifyPoApprovers(tx: Db, po: typeof pos.$inferSelect) {
  const approvers = await poApproversFor(tx, po.createdBy);
  // The approver is told up front when something costs more than the last time it was bought
  const dearer = await dearerLinesOf(tx, po);
  await notify(tx, approvers, {
    title: `ใบสั่งซื้อ ${po.number} รออนุมัติ${dearerNote(dearer)}`,
    href: `/po/${po.id}`,
    category: 'PO',
    level: dearer > 0 ? 'WARNING' : undefined,
    projectId: po.projectId,
  });
}

/** How many of the PO's lines cost more than the last time the item was bought */
async function dearerLinesOf(tx: Db, po: typeof pos.$inferSelect): Promise<number> {
  const dearer = await listPoPriceIncreases(tx, {
    id: po.id,
    vatMode: po.vatMode,
    createdAt: po.createdAt,
    lines: await tx.select().from(poLines).where(eq(poLines.poId, po.id)),
  });
  return dearer.length;
}

/**
 * The purchasing head checks a PO sent by purchasing and passes it on to the owner for approval. The
 * head signs the ผู้จัดการแผนกจัดซื้อ box on the printed PO.
 */
export async function reviewPo(db: Db, actor: SessionUser, id: string): Promise<void> {
  await db.transaction(async (tx) => {
    const po = await lockPo(tx, id);
    if (po.status !== 'PENDING_REVIEW') {
      throw new DomainError('INVALID_STATE', 'ใบสั่งซื้อนี้ไม่ได้รอหัวหน้าจัดซื้อตรวจสอบ', 409);
    }
    assertCan(actor, 'po.review', { createdBy: po.createdBy });

    await tx
      .update(pos)
      .set({ status: 'PENDING_APPROVAL', reviewedBy: actor.id, reviewedAt: new Date(), updatedAt: new Date() })
      .where(eq(pos.id, id));
    await logActivity(tx, { entityType: 'PO', entityId: id, action: 'review', userId: actor.id, actor });
    await notifyPoApprovers(tx, po);
  });
}

async function boqLineIdsOfPo(tx: Db, poId: string): Promise<(string | null)[]> {
  const rows = await tx.select({ boqLineId: poLines.boqLineId }).from(poLines).where(eq(poLines.poId, poId));
  return rows.map((r) => r.boqLineId);
}

/**
 * Writes an approved PO's revision onto the PO: lines, totals, header and the amounts of installments
 * not yet claimed. Everything read from the PO afterwards (summary, PRV/PV caps, reports) uses it.
 */
async function applyPoRevision(
  tx: Db,
  actor: SessionUser,
  po: typeof pos.$inferSelect,
  payload: SerializedPoRevisionPayload,
  totals: Awaited<ReturnType<typeof validateAndComputePo>>['totals'],
  opts: { auto: boolean },
): Promise<void> {
  const id = po.id;
  const existingLines = await tx
    .select()
    .from(poLines)
    .where(eq(poLines.poId, id))
    .orderBy(asc(poLines.sort));
  const existingIds = new Set(existingLines.map((l) => l.id));
  const keptIds = new Set<string>();
  // BOQ lines whose committed amount this revision changes: those it leaves and those it adds
  const touchedBoqLineIds = [
    ...existingLines.map((l) => l.boqLineId),
    ...payload.lines.map((l) => l.boqLineId ?? null),
  ];

  for (let idx = 0; idx < payload.lines.length; idx++) {
    const nl = payload.lines[idx];
    const cl = totals.lines[idx];
    if (nl.id && existingIds.has(nl.id)) {
      keptIds.add(nl.id);
      await tx
        .update(poLines)
        .set({
          prLineId: nl.prLineId,
          itemId: nl.itemId,
          boqLineId: nl.boqLineId ?? null,
          description: nl.description,
          detail: nl.detail ?? '',
          unitName: nl.unitName,
          qty: nl.qty,
          unitPrice: nl.unitPrice,
          discount: nl.discount,
          sort: idx,
          allocatedBeforeVat: cl.allocatedBeforeVat.toFixed(2),
          vat: cl.vat.toFixed(2),
          gross: cl.gross.toFixed(2),
          unitGross: cl.unitGross.toDecimalPlaces(6).toFixed(6),
          updatedAt: new Date(),
        })
        .where(eq(poLines.id, nl.id));
    } else {
      await tx.insert(poLines).values({
        poId: id,
        prLineId: nl.prLineId,
        itemId: nl.itemId,
        boqLineId: nl.boqLineId ?? null,
        description: nl.description,
          detail: nl.detail ?? '',
        unitName: nl.unitName,
        qty: nl.qty,
        unitPrice: nl.unitPrice,
        discount: nl.discount,
        sort: idx,
        allocatedBeforeVat: cl.allocatedBeforeVat.toFixed(2),
        vat: cl.vat.toFixed(2),
        gross: cl.gross.toFixed(2),
        unitGross: cl.unitGross.toDecimalPlaces(6).toFixed(6),
      });
    }
  }

  for (const el of existingLines) {
    if (!keptIds.has(el.id)) {
      await tx.delete(poLines).where(eq(poLines.id, el.id));
    }
  }

  // Re-split PENDING installments if INSTALLMENT PO
  if (payload.paymentType === 'INSTALLMENT') {
    const curInst = await tx
      .select()
      .from(poInstallments)
      .where(eq(poInstallments.poId, id))
      .orderBy(asc(poInstallments.seq));
    const nonPending = curInst.filter((i) => i.status !== 'PENDING');
    const pending = curInst.filter((i) => i.status === 'PENDING');
    const lockedAmt = sum(nonPending.map((i) => D(i.amount)));
    const remForPending = totals.gross.minus(lockedAmt);

    if (pending.length > 0 && remForPending.gt(0)) {
      const weights = pending.map((p) => D(p.percent ?? p.amount));
      const newAmounts = allocate(remForPending, weights);
      for (let i = 0; i < pending.length; i++) {
        await tx
          .update(poInstallments)
          .set({ amount: newAmounts[i].toFixed(2), updatedAt: new Date() })
          .where(eq(poInstallments.id, pending[i].id));
      }
    }
  }

  await tx.insert(poRevisions).values({
    poId: id,
    revision: po.currentRevision,
    payload,
    createdBy: po.createdBy,
    approvedBy: actor.id,
    approvedAt: new Date(),
    reason: payload.reason,
  });

  await tx
    .update(pos)
    .set({
      projectId: payload.projectId,
      vendorId: payload.vendorId,
      paymentType: payload.paymentType,
      creditDays: payload.creditDays,
      ...(payload.terms ?? {}),
      ...headerOf(payload.header),
      vatMode: payload.vatMode,
      billDiscount: totals.billDiscount.toFixed(2),
      shipping: totals.shipping.toFixed(2),
      beforeVat: totals.beforeVat.toFixed(2),
      vat: totals.vat.toFixed(2),
      gross: totals.gross.toFixed(2),
      deliveryDate: payload.deliveryDate,
      deliveryAddress: payload.deliveryAddress,
      note: payload.note,
      approvedRevision: po.currentRevision,
      pendingRevision: null,
      // A revision that only lowers the order keeps the original approver on the PO
      ...(opts.auto ? {} : { approvedBy: actor.id, approvedAt: new Date() }),
      updatedAt: new Date(),
    })
    .where(eq(pos.id, id));

  await logActivity(tx, {
    entityType: 'PO',
    entityId: id,
    action: opts.auto ? 'update' : 'approve',
    userId: actor.id, actor,
    note: opts.auto
      ? `ใช้ฉบับแก้ไขครั้งที่ ${po.currentRevision} ทันที (ยอดไม่เพิ่ม ไม่ต้องอนุมัติซ้ำ)`
      : `อนุมัติฉบับแก้ไขครั้งที่ ${po.currentRevision}`,
  });
  await checkBoqUsageAlerts(tx, touchedBoqLineIds);
}

export async function approvePo(db: Db, actor: SessionUser, id: string): Promise<void> {
  await db.transaction(async (tx) => {
    const po = await lockPo(tx, id);

    if (po.pendingRevision) {
      const payload = po.pendingRevision as SerializedPoRevisionPayload;
      const { totals } = await validateAndComputePo(
        tx,
        {
          ...payload,
          lines: payload.lines,
          installments: payload.installments,
        },
        id,
      );

      assertCan(actor, 'po.approve', { createdBy: po.createdBy });
      await assertOverrunApproved(
        tx,
        po,
        payload.lines.map((l, i) => ({ boqLineId: l.boqLineId ?? null, netBeforeVat: totals.lines[i].allocatedBeforeVat })),
      );

      await applyPoRevision(tx, actor, po, payload, totals, { auto: false });
      return;
    }

    if (po.status !== 'PENDING_APPROVAL') {
      throw new DomainError('INVALID_STATE', 'ใบสั่งซื้อไม่ได้อยู่ในสถานะรออนุมัติ', 409);
    }

    assertCan(actor, 'po.approve', { createdBy: po.createdBy });
    await assertOverrunApproved(
      tx,
      po,
      await tx
        .select({ boqLineId: poLines.boqLineId, netBeforeVat: poLines.allocatedBeforeVat })
        .from(poLines)
        .where(eq(poLines.poId, id)),
    );

    await tx
      .update(pos)
      .set({
        status: 'APPROVED',
        approvedRevision: po.currentRevision,
        approvedBy: actor.id,
        approvedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(pos.id, id));

    await logActivity(tx, {
      entityType: 'PO',
      entityId: id,
      action: 'approve',
      userId: actor.id, actor,
    });

    await notify(tx, [po.createdBy], {
      title: `ใบสั่งซื้อ ${po.number} อนุมัติแล้ว`,
      href: `/po/${po.id}`,
      category: 'PO',
      projectId: po.projectId,
    });
  });
}

export async function rejectPo(
  db: Db,
  actor: SessionUser,
  id: string,
  reason: string,
): Promise<void> {
  const cleanReason = reason.trim();
  if (!cleanReason) {
    throw new DomainError('REASON_REQUIRED', 'กรุณาระบุเหตุผลที่ตีกลับ');
  }

  await db.transaction(async (tx) => {
    const po = await lockPo(tx, id);

    if (po.pendingRevision) {
      const payload = po.pendingRevision as SerializedPoRevisionPayload;
      await validateAndComputePo(
        tx,
        {
          ...payload,
          lines: payload.lines,
          installments: payload.installments,
        },
        id,
      );
      assertCan(actor, 'po.approve', { createdBy: po.createdBy });

      await tx
        .update(pos)
        .set({
          pendingRevision: null,
          currentRevision: po.approvedRevision ?? 0,
          rejectReason: cleanReason,
          updatedAt: new Date(),
        })
        .where(eq(pos.id, id));

      await logActivity(tx, {
        entityType: 'PO',
        entityId: id,
        action: 'reject',
        userId: actor.id, actor,
        note: `ตีกลับฉบับแก้ไข: ${cleanReason}`,
      });
      return;
    }

    if (po.status !== 'PENDING_APPROVAL' && po.status !== 'PENDING_REVIEW') {
      throw new DomainError('INVALID_STATE', 'ตีกลับได้เฉพาะใบสั่งซื้อที่รออนุมัติ', 409);
    }

    if (po.status === 'PENDING_REVIEW') {
      // The purchasing head sends it back before it reaches the owner
      assertCan(actor, 'po.review', { createdBy: po.createdBy });
    } else {
      assertCan(actor, 'po.approve', { createdBy: po.createdBy });
    }

    await tx
      .update(pos)
      .set({
        status: 'REJECTED',
        rejectReason: cleanReason,
        reviewedBy: null,
        reviewedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(pos.id, id));

    await logActivity(tx, {
      entityType: 'PO',
      entityId: id,
      action: 'reject',
      userId: actor.id, actor,
      note: cleanReason,
    });

    await notify(tx, [po.createdBy], {
      title: `ใบสั่งซื้อ ${po.number} ถูกตีกลับ: ${cleanReason}`,
      href: `/po/${po.id}`,
      category: 'PO',
      level: 'WARNING',
      projectId: po.projectId,
    });

    // A rejected PO no longer commits BOQ budget
    await checkBoqUsageAlerts(tx, await boqLineIdsOfPo(tx, id));
  });
}

export async function markOrdered(db: Db, actor: SessionUser, id: string): Promise<void> {
  assertCan(actor, 'po.manage');
  await db.transaction(async (tx) => {
    const po = await lockPo(tx, id);
    if (po.status !== 'APPROVED') {
      throw new DomainError('INVALID_STATE', 'ต้องอนุมัติก่อนจึงจะบันทึกว่าสั่งของแล้วได้', 409);
    }
    await tx
      .update(pos)
      .set({
        status: 'ORDERED',
        orderedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(pos.id, id));

    await logActivity(tx, {
      entityType: 'PO',
      entityId: id,
      action: 'order',
      userId: actor.id, actor,
    });
  });
}

export async function cancelPo(
  db: Db,
  actor: SessionUser,
  id: string,
  reason: string,
): Promise<void> {
  assertCan(actor, 'po.manage');
  const cleanReason = reason.trim();
  if (!cleanReason) {
    throw new DomainError('REASON_REQUIRED', 'กรุณาระบุเหตุผลที่ยกเลิก');
  }

  await db.transaction(async (tx) => {
    const po = await lockPo(tx, id);
    // Already cancelled: nothing to do, and no second entry in the history
    if (po.status === 'CANCELLED') return;
    if (po.status === 'COMPLETED') {
      throw new DomainError('INVALID_STATUS', 'ไม่สามารถยกเลิก PO ที่รับของครบแล้วได้', 409);
    }
    const receivedMap = await receivedQtyByPoLine(tx, id);
    const anyReceived = Array.from(receivedMap.values()).some((q) => q.gt(0));
    const hasPayables = await poHasPayablesResolver(tx, id);

    if (anyReceived || hasPayables) {
      throw new DomainError(
        'PO_HAS_ACTIVITY',
        'ไม่สามารถยกเลิก PO ที่มีการรับของหรือตั้งเบิก/จ่ายเงินแล้วได้',
        409,
      );
    }

    await tx
      .update(pos)
      .set({
        status: 'CANCELLED',
        pendingRevision: null,
        updatedAt: new Date(),
      })
      .where(eq(pos.id, id));

    await logActivity(tx, {
      entityType: 'PO',
      entityId: id,
      action: 'cancel',
      userId: actor.id, actor,
      note: cleanReason,
    });

    await checkBoqUsageAlerts(tx, await boqLineIdsOfPo(tx, id));
  });
}

export async function getPo(db: Db, actor: SessionUser, id: string) {
  const [po] = await db
    .select({
      id: pos.id,
      number: pos.number,
      projectId: pos.projectId,
      vendorId: pos.vendorId,
      vendorCode: vendors.code,
      vendorName: vendors.name,
      vendorAddress: vendors.address,
      vendorAltAddress: vendors.altAddress,
      vendorContactPerson: vendors.contactPerson,
      vendorTaxId: vendors.taxId,
      vendorType: vendors.type,
      vendorBranch: vendors.branch,
      vendorPhone: vendors.phone,
      vendorEmail: vendors.email,
      vendorFax: vendors.fax,
      createdBy: pos.createdBy,
      creatorName: users.name,
      status: pos.status,
      paymentType: pos.paymentType,
      creditDays: pos.creditDays,
      billingSchedule: pos.billingSchedule,
      creditBasis: pos.creditBasis,
      chequeSchedule: pos.chequeSchedule,
      payMethod: pos.payMethod,
      docDate: pos.docDate,
      department: pos.department,
      requesterName: pos.requesterName,
      paymentTerms: pos.paymentTerms,
      vatMode: pos.vatMode,
      billDiscount: pos.billDiscount,
      shipping: pos.shipping,
      beforeVat: pos.beforeVat,
      vat: pos.vat,
      gross: pos.gross,
      deliveryDate: pos.deliveryDate,
      deliveryAddress: pos.deliveryAddress,
      note: pos.note,
      currentRevision: pos.currentRevision,
      approvedRevision: pos.approvedRevision,
      pendingRevision: pos.pendingRevision,
      reviewedBy: pos.reviewedBy,
      reviewedAt: pos.reviewedAt,
      approvedBy: pos.approvedBy,
      approvedAt: pos.approvedAt,
      orderedAt: pos.orderedAt,
      rejectReason: pos.rejectReason,
      closedShort: pos.closedShort,
      createdAt: pos.createdAt,
    })
    .from(pos)
    .innerJoin(vendors, eq(vendors.id, pos.vendorId))
    .innerJoin(users, eq(users.id, pos.createdBy))
    .where(eq(pos.id, id))
    .limit(1);

  if (!po) throw new DomainError('NOT_FOUND', 'ไม่พบใบสั่งซื้อ', 404);
  assertCan(actor, 'project.view', { projectId: po.projectId });

  let projectInfo: { code: string; name: string } | null = null;
  if (po.projectId) {
    const [p] = await db
      .select({ code: projects.code, name: projects.name })
      .from(projects)
      .where(eq(projects.id, po.projectId))
      .limit(1);
    if (p) projectInfo = p;
  }

  const rawLines = await db
    .select()
    .from(poLines)
    .where(eq(poLines.poId, id))
    .orderBy(asc(poLines.sort));

  const receivedMap = await receivedQtyByPoLine(db, id);
  const lines = rawLines.map((l) => {
    const receivedQty = receivedMap.get(l.id) ?? D(0);
    const remainingQty = D(l.qty).minus(receivedQty);
    return {
      ...l,
      receivedQty,
      remainingQty: remainingQty.gt(0) ? remainingQty : D(0),
    };
  });

  const installments = await db
    .select()
    .from(poInstallments)
    .where(eq(poInstallments.poId, id))
    .orderBy(asc(poInstallments.seq));

  return {
    ...po,
    projectCode: projectInfo?.code ?? 'OFFICE',
    projectName: projectInfo?.name ?? 'สำนักงาน / ส่วนกลาง',
    lines,
    installments,
    hasPendingRevision: Boolean(po.pendingRevision),
  };
}

export async function listPos(
  db: Db,
  actor: SessionUser,
  filters: {
    projectId?: string;
    vendorId?: string;
    status?: PoStatus;
    q?: string;
  } = {},
) {
  if (isSiteScopedOnly(actor) && actor.projectIds.length === 0) return [];
  const conditions = [
    // Site staff only see their own projects' POs (office POs have no project)
    isSiteScopedOnly(actor) ? inArray(pos.projectId, actor.projectIds) : undefined,
    filters.projectId ? eq(pos.projectId, filters.projectId) : undefined,
    filters.vendorId ? eq(pos.vendorId, filters.vendorId) : undefined,
    filters.status ? eq(pos.status, filters.status) : undefined,
  ];
  const rows = await db
    .select({
      id: pos.id,
      number: pos.number,
      projectId: pos.projectId,
      projectCode: projects.code,
      projectName: projects.name,
      vendorId: pos.vendorId,
      vendorName: vendors.name,
      createdBy: pos.createdBy,
      creatorName: users.name,
      status: pos.status,
      paymentType: pos.paymentType,
      beforeVat: pos.beforeVat,
      vat: pos.vat,
      gross: pos.gross,
      pendingRevision: pos.pendingRevision,
      closedShort: pos.closedShort,
      createdAt: pos.createdAt,
    })
    .from(pos)
    .innerJoin(vendors, eq(vendors.id, pos.vendorId))
    .innerJoin(users, eq(users.id, pos.createdBy))
    .leftJoin(projects, eq(projects.id, pos.projectId))
    .where(and(...conditions))
    .orderBy(desc(pos.createdAt));

  const q = filters.q?.toLowerCase();
  return rows
    .filter((r) => !q || r.number.toLowerCase().includes(q) || r.vendorName.toLowerCase().includes(q))
    .map((r) => ({
      ...r,
      projectCode: r.projectCode ?? 'OFFICE',
      projectName: r.projectName ?? 'สำนักงาน / ส่วนกลาง',
    }));
}
