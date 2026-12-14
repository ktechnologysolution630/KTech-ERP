import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { type Db } from '@/db/client';
import { invoices, payables, poInstallments, poLines, pos, prLines, prs, prvs, projects, vendors, type SessionUser } from '@/db/schema';
import { DomainError } from '@/domain/errors';
import { allocate, D, Decimal, round2 } from '@/domain/money';
import { bangkokDateString } from '@/domain/thai';
import { assertCan, can } from '@/server/policy';
import { logActivity } from './activity';
import { lockPo, receivedQtyByPoLine } from './po';
import { poClaimedSoFar } from './prv';

/** PO states finance may pay from: approved and not cancelled */
const PAYABLE_PO_STATUSES = ['APPROVED', 'ORDERED', 'COMPLETED'] as const;

/**
 * Which of these POs are paid straight on a PV: every line came from a ขอซื้อสินค้า (goods) PR. A PO from
 * ขอจ้างช่าง or ขอจ้างแจ้งค่าแรง ค่าของ, or one made without a PR, keeps its old way (a project PO goes
 * through a PRV first).
 */
export async function goodsPoIds(db: Db, poIds: string[]): Promise<Set<string>> {
  if (poIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ poId: poLines.poId, prType: prs.prType })
    .from(poLines)
    .innerJoin(prLines, eq(prLines.id, poLines.prLineId))
    .innerJoin(prs, eq(prs.id, prLines.prId))
    .where(inArray(poLines.poId, poIds));
  const types = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!types.has(r.poId)) types.set(r.poId, new Set());
    types.get(r.poId)!.add(r.prType);
  }
  const out = new Set<string>();
  for (const [poId, t] of types) if (t.size === 1 && t.has('GOODS')) out.add(poId);
  return out;
}

/**
 * A PO bought on credit (เครดิต N วัน, 0 days included): finance pays it only after the goods arrive, the
 * vendor's bill is recorded, and the credit days run out. It never sits on the PV menu straight after
 * approval; paying before the goods arrive is เงินสด / จ่ายก่อนรับของ (PREPAID).
 */
export function isOnCredit(po: { paymentType: string; creditDays?: number | null }): boolean {
  return po.paymentType === 'CREDIT';
}

export async function isGoodsPo(db: Db, poId: string): Promise<boolean> {
  return (await goodsPoIds(db, [poId])).has(poId);
}

/**
 * Goods POs waiting for finance on the PV menu: one row per installment still pending, or one row for
 * what is left of the PO (a deposit, or the whole order on credit).
 */
export async function listGoodsPosToPay(db: Db, actor: SessionUser) {
  if (!can(actor, 'pv.manage')) return [];
  const approved = await db
    .select({ po: pos, vendorName: vendors.name, projectName: projects.name })
    .from(pos)
    .innerJoin(vendors, eq(vendors.id, pos.vendorId))
    .leftJoin(projects, eq(projects.id, pos.projectId))
    .where(inArray(pos.status, [...PAYABLE_PO_STATUSES]))
    .orderBy(pos.number);
  const goods = await goodsPoIds(db, approved.map((r) => r.po.id));
  const rows: {
    poId: string;
    poNumber: string;
    vendorId: string;
    vendorName: string;
    projectName: string | null;
    installmentId: string | null;
    label: string;
    amount: string;
  }[] = [];
  for (const r of approved) {
    if (!goods.has(r.po.id)) continue;
    // On credit: waits for the bill and its due date (see listCreditBillsToPay)
    if (isOnCredit(r.po)) continue;
    const base = { poId: r.po.id, poNumber: r.po.number, vendorId: r.po.vendorId, vendorName: r.vendorName, projectName: r.projectName };
    if (r.po.paymentType === 'INSTALLMENT') {
      const insts = await db
        .select()
        .from(poInstallments)
        .where(and(eq(poInstallments.poId, r.po.id), eq(poInstallments.status, 'PENDING')))
        .orderBy(poInstallments.seq);
      for (const i of insts) rows.push({ ...base, installmentId: i.id, label: `งวดที่ ${i.seq}: ${i.name}`, amount: D(i.amount).toFixed(2) });
      continue;
    }
    const remaining = round2(D(r.po.gross).minus(await poClaimedSoFar(db, r.po.id)));
    if (remaining.gt(0)) {
      rows.push({ ...base, installmentId: null, label: r.po.paymentType === 'PREPAID' ? 'จ่ายล่วงหน้าตาม PO' : 'ค่าของตาม PO', amount: remaining.toFixed(2) });
    }
  }
  return rows;
}
export type GoodsPoToPay = Awaited<ReturnType<typeof listGoodsPosToPay>>[number];

/**
 * Vendor bills on credit POs, split by whether the credit has run out (today in Bangkok). Due bills wait
 * for finance on the PV menu; the rest are listed with their due date only.
 */
export async function listCreditBillsToPay(db: Db, actor: SessionUser, today: string = bangkokDateString()) {
  if (!can(actor, 'pv.manage')) return { due: [], upcoming: [] };
  const rows = await db
    .select({ payable: payables, vendorName: vendors.name, poNumber: pos.number, projectName: projects.name, invoiceNo: invoices.invoiceNo })
    .from(payables)
    .innerJoin(vendors, eq(vendors.id, payables.vendorId))
    .leftJoin(pos, eq(pos.id, payables.poId))
    .leftJoin(projects, eq(projects.id, payables.projectId))
    .leftJoin(invoices, eq(invoices.id, payables.invoiceId))
    .where(and(eq(payables.status, 'OPEN'), eq(payables.sourceType, 'CREDIT_INVOICE')))
    .orderBy(asc(payables.dueDate), asc(payables.createdAt));
  const list = rows.map((r) => ({
    id: r.payable.id,
    vendorId: r.payable.vendorId,
    vendorName: r.vendorName,
    poId: r.payable.poId,
    poNumber: r.poNumber ?? null,
    projectName: r.projectName ?? null,
    invoiceNo: r.invoiceNo ?? null,
    dueDate: r.payable.dueDate,
    gross: r.payable.gross,
  }));
  return { due: list.filter((b) => b.dueDate <= today), upcoming: list.filter((b) => b.dueDate > today) };
}

/**
 * Finance takes up a goods PO on the PV menu: the PO's remaining amount (or one pending installment)
 * becomes a debt ready to tick on a new PV. The debt clears เจ้าหนี้การค้า, and the vendor's bill
 * recorded later is set against it, so the same goods are never paid twice.
 */
export async function requestGoodsPoPayment(db: Db, actor: SessionUser, poId: string, installmentId?: string | null): Promise<{ payableId: string; vendorId: string }> {
  assertCan(actor, 'pv.manage');
  if (!(await isGoodsPo(db, poId))) {
    throw new DomainError('NOT_GOODS_PO', 'ใบสั่งซื้อนี้ไม่ได้มาจากใบขอซื้อสินค้า ให้ขอเบิกผ่านใบขอเบิก (PRV) ตามเดิม', 409);
  }
  return db.transaction(async (tx) => {
    const po = await lockPo(tx, poId);
    if (!(PAYABLE_PO_STATUSES as readonly string[]).includes(po.status)) {
      throw new DomainError('INVALID_STATUS', `${po.number} ยังไม่ได้รับอนุมัติหรือถูกยกเลิกแล้ว`, 409);
    }
    if (isOnCredit(po)) {
      throw new DomainError(
        'PO_ON_CREDIT',
        `${po.number} เป็น PO เครดิต ${po.creditDays ?? 0} วัน ให้รับของและบันทึกใบวางบิลก่อน ระบบจะขึ้นรอทำจ่ายเมื่อครบกำหนด`,
        409,
      );
    }
    const split = (gross: Decimal) => {
      if (D(po.vat).lte(0)) return { beforeVat: gross, vat: D(0) };
      const [beforeVat, vat] = allocate(gross, [D(po.beforeVat), D(po.vat)]);
      return { beforeVat: beforeVat ?? gross, vat: vat ?? D(0) };
    };

    let gross: Decimal;
    let note: string;
    let instId: string | null = null;
    let sourceType: 'PREPAID_REQUEST' | 'INSTALLMENT' = 'PREPAID_REQUEST';
    if (installmentId) {
      const [inst] = await tx.select().from(poInstallments).where(and(eq(poInstallments.id, installmentId), eq(poInstallments.poId, po.id))).limit(1);
      if (!inst) throw new DomainError('NOT_FOUND', 'ไม่พบงวดการจ่ายเงิน', 404);
      if (inst.status !== 'PENDING') throw new DomainError('INVALID_STATUS', `งวด ${inst.name} ของ ${po.number} ทำจ่ายไปแล้ว`, 409);
      gross = round2(D(inst.amount));
      note = `งวดที่ ${inst.seq}: ${inst.name} (${po.number})`;
      instId = inst.id;
      sourceType = 'INSTALLMENT';
      await tx.update(poInstallments).set({ status: 'REQUESTED', updatedAt: new Date() }).where(eq(poInstallments.id, inst.id));
    } else {
      if (po.paymentType === 'INSTALLMENT') throw new DomainError('INVALID_INPUT', 'ใบสั่งซื้อแบบแบ่งงวด ให้เลือกทำจ่ายทีละงวด', 400);
      gross = round2(D(po.gross).minus(await poClaimedSoFar(tx, po.id)));
      if (gross.lte(0)) throw new DomainError('NOTHING_TO_REQUEST', `${po.number} ทำจ่ายครบยอดแล้ว`, 409);
      note = `ค่าของตาม ${po.number}`;
    }
    const { beforeVat, vat } = split(gross);
    const [created] = await tx
      .insert(payables)
      .values({
        sourceType,
        poId: po.id,
        projectId: po.projectId,
        vendorId: po.vendorId,
        installmentId: instId,
        beforeVat: beforeVat.toFixed(2),
        vat: vat.toFixed(2),
        gross: gross.toFixed(2),
        dueDate: bangkokDateString(),
        status: 'OPEN',
        requestedBy: actor.id,
        note,
      })
      .returning();
    await logActivity(tx, { userId: actor.id, actor, entityType: 'PO', entityId: po.id, action: 'PV_REQUESTED', data: { payableId: created!.id, gross: gross.toFixed(2) } });
    return { payableId: created!.id, vendorId: po.vendorId };
  });
}

/**
 * Which of these POs hire work: a line came from a ขอจ้างช่าง or ขอจ้างแจ้งค่าแรง ค่าของ PR. They are
 * received as work done and paid through a PRV, so the site follows them on their own menu.
 */
export async function hiredWorkPoIds(db: Db, poIds: string[]): Promise<Set<string>> {
  if (poIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ poId: poLines.poId })
    .from(poLines)
    .innerJoin(prLines, eq(prLines.id, poLines.prLineId))
    .innerJoin(prs, eq(prs.id, prLines.prId))
    .where(and(inArray(poLines.poId, poIds), inArray(prs.prType, ['LABOR', 'GOODS_AND_LABOR'])));
  return new Set(rows.map((r) => r.poId));
}

/**
 * Hired-work POs of the projects the person may claim for, with what the site does next: receive the work,
 * claim an installment, or claim what is left. Fully claimed POs drop off.
 */
export async function listHiredWorkPos(db: Db, actor: SessionUser) {
  const approved = await db
    .select({ po: pos, vendorName: vendors.name, projectCode: projects.code, projectName: projects.name })
    .from(pos)
    .innerJoin(vendors, eq(vendors.id, pos.vendorId))
    .innerJoin(projects, eq(projects.id, pos.projectId))
    .where(inArray(pos.status, [...PAYABLE_PO_STATUSES]))
    .orderBy(pos.number);
  const mine = approved.filter((r) => r.po.projectId && can(actor, 'prv.create', { projectId: r.po.projectId }));
  const hired = await hiredWorkPoIds(db, mine.map((r) => r.po.id));
  const out = [];
  for (const r of mine) {
    if (!hired.has(r.po.id)) continue;
    const [lines, installments, claimed] = await Promise.all([
      db.select({ id: poLines.id, qty: poLines.qty }).from(poLines).where(eq(poLines.poId, r.po.id)),
      db.select().from(poInstallments).where(eq(poInstallments.poId, r.po.id)).orderBy(poInstallments.seq),
      poClaimedSoFar(db, r.po.id),
    ]);
    const received = await receivedQtyByPoLine(db, r.po.id);
    const workLeft = lines.some((l) => D(l.qty).gt(received.get(l.id) ?? D(0)));
    const remaining = round2(D(r.po.gross).minus(claimed));
    const claimedSeqs = new Set(
      (await db.select({ seq: prvs.installmentNo }).from(prvs).where(and(eq(prvs.poId, r.po.id), ne(prvs.status, 'REJECTED')))).map((p) => p.seq),
    );
    const pendingInstallments = installments
      .filter((i) => i.status === 'PENDING' && !claimedSeqs.has(i.seq))
      .map((i) => ({ seq: i.seq, name: i.name, amount: D(i.amount).toFixed(2) }));
    if (remaining.lte(1) && !workLeft) continue;
    out.push({
      poId: r.po.id,
      poNumber: r.po.number,
      projectId: r.po.projectId!,
      projectCode: r.projectCode,
      projectName: r.projectName,
      vendorName: r.vendorName,
      paymentType: r.po.paymentType,
      gross: D(r.po.gross).toFixed(2),
      claimed: claimed.toFixed(2),
      remaining: Decimal.max(remaining, D(0)).toFixed(2),
      workLeft,
      canReceive: workLeft && r.po.status !== 'COMPLETED' && can(actor, 'receipt.create', { projectId: r.po.projectId }),
      pendingInstallments,
    });
  }
  return out;
}
export type HiredWorkPo = Awaited<ReturnType<typeof listHiredWorkPos>>[number];
