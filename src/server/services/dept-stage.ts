/**
 * Loads, in a handful of queries per list, what the department badges need: where each PR, PO, PRV, PV
 * and payable is waiting. The rules themselves live in src/domain/dept-stage.ts.
 */
import { and, eq, inArray, ne } from 'drizzle-orm';
import { type Db } from '@/db/client';
import {
  boqOverrunRequests,
  invoices,
  payables,
  poInstallments,
  poLines,
  pos,
  prLines,
  prs,
  prvs,
  pvLines,
  pvs,
  receiptLines,
  receipts,
  salesDocs,
  whtCerts,
} from '@/db/schema';
import {
  payableStage,
  poStage,
  prStage,
  prvStage,
  pvStage,
  slowest,
  type DeptStage,
  type PoRoute,
  type PvStageInput,
} from '@/domain/dept-stage';
import { D, Decimal, sum } from '@/domain/money';
import { bangkokDateString } from '@/domain/thai';
import { goodsPoIds, isOnCredit } from './po-pay-route';

type PvRow = { id: string; status: PvStageInput['status']; chequeStatus: string | null; wht: string; whtCertId: string | null };

async function pvInputs(db: Db, pvIds: string[]): Promise<Map<string, PvStageInput>> {
  const out = new Map<string, PvStageInput>();
  if (pvIds.length === 0) return out;
  const rows: PvRow[] = await db
    .select({ id: pvs.id, status: pvs.status, chequeStatus: pvs.chequeStatus, wht: pvs.wht, whtCertId: pvs.whtCertId })
    .from(pvs)
    .where(inArray(pvs.id, pvIds));
  const certs = await db
    .select({ pvId: whtCerts.pvId })
    .from(whtCerts)
    .where(and(inArray(whtCerts.pvId, pvIds), eq(whtCerts.status, 'ACTIVE')));
  const hasCert = new Set(certs.map((c) => c.pvId));
  for (const r of rows) {
    out.set(r.id, {
      status: r.status,
      chequeStatus: r.chequeStatus,
      whtCertMissing: D(r.wht).gt(0) && !hasCert.has(r.id),
    });
  }
  return out;
}

export async function pvStagesFor(db: Db, pvIds: string[]): Promise<Map<string, DeptStage>> {
  const inputs = await pvInputs(db, pvIds);
  return new Map([...inputs].map(([id, p]) => [id, pvStage(p)]));
}

/** The live (not cancelled) PV of each payable */
async function pvOfPayables(db: Db, payableIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (payableIds.length === 0) return out;
  const rows = await db
    .select({ payableId: pvLines.payableId, pvId: pvs.id })
    .from(pvLines)
    .innerJoin(pvs, and(eq(pvs.id, pvLines.pvId), ne(pvs.status, 'CANCELLED'), ne(pvs.status, 'REJECTED')))
    .where(inArray(pvLines.payableId, payableIds));
  for (const r of rows) out.set(r.payableId, r.pvId);
  return out;
}

export async function payableStagesFor(db: Db, payableIds: string[], today = bangkokDateString()): Promise<Map<string, DeptStage>> {
  const out = new Map<string, DeptStage>();
  if (payableIds.length === 0) return out;
  const rows = await db
    .select({ id: payables.id, status: payables.status, dueDate: payables.dueDate })
    .from(payables)
    .where(inArray(payables.id, payableIds));
  const pvOf = await pvOfPayables(db, payableIds);
  const pvIn = await pvInputs(db, [...new Set(pvOf.values())]);
  for (const r of rows) {
    const pvId = pvOf.get(r.id);
    out.set(r.id, payableStage({ status: r.status, dueDate: r.dueDate, today, pv: pvId ? pvIn.get(pvId) : null }));
  }
  return out;
}

export async function prvStagesFor(db: Db, prvIds: string[]): Promise<Map<string, DeptStage>> {
  const out = new Map<string, DeptStage>();
  if (prvIds.length === 0) return out;
  const rows = await db.select({ id: prvs.id, status: prvs.status, poId: prvs.poId }).from(prvs).where(inArray(prvs.id, prvIds));
  const pays = await db
    .select({ id: payables.id, prvId: payables.prvId })
    .from(payables)
    .where(and(inArray(payables.prvId, prvIds), ne(payables.status, 'CANCELLED')));
  const pvOf = await pvOfPayables(db, pays.map((p) => p.id));
  const pvIn = await pvInputs(db, [...new Set(pvOf.values())]);
  for (const r of rows) {
    // A claim paid on several PVs shows the one furthest behind
    const stages = pays
      .filter((p) => p.prvId === r.id && pvOf.has(p.id))
      .map((p) => pvIn.get(pvOf.get(p.id)!))
      .filter((x): x is PvStageInput => !!x)
      .map((pv) => prvStage({ status: r.status, hasPo: !!r.poId, pv }));
    const s = stages.length > 0 ? stages.reduce((a, b) => (b.rank < a.rank ? b : a)) : prvStage({ status: r.status, hasPo: !!r.poId });
    out.set(r.id, s);
  }
  return out;
}

export async function poStagesFor(db: Db, poIds: string[], today = bangkokDateString()): Promise<Map<string, DeptStage>> {
  const out = new Map<string, DeptStage>();
  if (poIds.length === 0) return out;
  const poRows = await db.select().from(pos).where(inArray(pos.id, poIds));

  const lineRows = await db.select({ id: poLines.id, poId: poLines.poId, qty: poLines.qty }).from(poLines).where(inArray(poLines.poId, poIds));
  const recRows = await db
    .select({ poId: receipts.poId, qty: receiptLines.qty })
    .from(receiptLines)
    .innerJoin(receipts, and(eq(receipts.id, receiptLines.receiptId), eq(receipts.status, 'CONFIRMED')))
    .where(inArray(receipts.poId, poIds));

  const payRows = await db
    .select({ id: payables.id, poId: payables.poId, status: payables.status, dueDate: payables.dueDate, gross: payables.gross, prvId: payables.prvId })
    .from(payables)
    .where(and(inArray(payables.poId, poIds), ne(payables.status, 'CANCELLED')));
  const pvOf = await pvOfPayables(db, payRows.map((p) => p.id));
  const pvIn = await pvInputs(db, [...new Set(pvOf.values())]);

  // Claims (PRV) on the PO still on their way to a payable
  const openPrvs = await db
    .select({ id: prvs.id, poId: prvs.poId, status: prvs.status })
    .from(prvs)
    .where(and(inArray(prvs.poId, poIds), inArray(prvs.status, ['DRAFT', 'SUBMITTED', 'PM_VERIFIED', 'PURCHASING_REVIEWED', 'APPROVED', 'REJECTED'])));

  const insts = await db
    .select({ poId: poInstallments.poId, seq: poInstallments.seq, status: poInstallments.status })
    .from(poInstallments)
    .where(inArray(poInstallments.poId, poIds));

  const overruns = await db
    .select({ poId: boqOverrunRequests.poId })
    .from(boqOverrunRequests)
    .where(and(inArray(boqOverrunRequests.poId, poIds), eq(boqOverrunRequests.status, 'PENDING')));
  const overrunPending = new Set(overruns.map((o) => o.poId));

  const goods = await goodsPoIds(db, poIds);
  const prLinked = new Set(
    (
      await db
        .selectDistinct({ poId: poLines.poId })
        .from(poLines)
        .innerJoin(prLines, eq(prLines.id, poLines.prLineId))
        .where(inArray(poLines.poId, poIds))
    ).map((r) => r.poId),
  );

  const invRows = await db
    .select({ poId: invoices.poId, gross: invoices.gross })
    .from(invoices)
    .where(and(inArray(invoices.poId, poIds), eq(invoices.status, 'ACTIVE')));

  for (const po of poRows) {
    const ordered = sum(lineRows.filter((l) => l.poId === po.id).map((l) => D(l.qty)));
    const received = sum(recRows.filter((r) => r.poId === po.id).map((r) => D(r.qty)));
    const receive = received.lte(0) ? 'NONE' : ordered.gt(0) && received.gte(ordered) ? 'FULL' : 'PARTIAL';

    const myPays = payRows.filter((p) => p.poId === po.id);
    let paid = new Decimal(0);
    let moneyStarted = false;
    const inFlight: DeptStage[] = [];
    for (const p of myPays) {
      const pvId = pvOf.get(p.id);
      const pv = pvId ? pvIn.get(pvId) : undefined;
      if (p.status === 'PAID' || pv?.status === 'PAID') paid = paid.plus(D(p.gross));
      if (p.status !== 'OPEN' || pv) moneyStarted = true;
      const s = payableStage({ status: p.status, dueDate: p.dueDate, today, pv: pv ?? null });
      if (s.rank < 1000) inFlight.push(s);
      else if (p.status === 'PAID' || pv?.status === 'PAID') moneyStarted = true;
    }
    for (const r of openPrvs.filter((x) => x.poId === po.id)) {
      // An approved claim already has its payable (counted above)
      if (r.status === 'APPROVED' && myPays.some((p) => p.prvId === r.id)) continue;
      inFlight.push(prvStage({ status: r.status, hasPo: true }));
      moneyStarted = true;
    }
    const billed = sum(myPays.map((p) => D(p.gross)));
    const gross = D(po.gross);

    const isGoods = goods.has(po.id);
    const route: PoRoute = isGoods
      ? isOnCredit(po)
        ? 'GOODS_CREDIT'
        : 'GOODS_CASH'
      : po.projectId && prLinked.has(po.id)
        ? 'LABOR'
        : 'OTHER';

    const myInsts = insts.filter((i) => i.poId === po.id && i.status !== 'CANCELLED').sort((a, b) => a.seq - b.seq);
    const nextIdx = myInsts.findIndex((i) => i.status === 'PENDING');

    out.set(
      po.id,
      poStage({
        status: po.status,
        route,
        payFirst: !isOnCredit(po),
        overrunPending: overrunPending.has(po.id),
        receive,
        closedShort: po.closedShort,
        fullyPaid: gross.gt(0) ? paid.gte(gross) : true,
        anyMoneyStarted: moneyStarted,
        billsCoverTotal: billed.gte(gross),
        taxInvoicesCoverPaid: sum(invRows.filter((i) => i.poId === po.id).map((i) => D(i.gross))).gte(paid),
        inFlight,
        nextInstallment: nextIdx >= 0 ? { index: nextIdx + 1, count: myInsts.length } : null,
      }),
    );
  }
  return out;
}

export async function prStagesFor(db: Db, prIds: string[], today = bangkokDateString()): Promise<Map<string, DeptStage>> {
  const out = new Map<string, DeptStage>();
  if (prIds.length === 0) return out;
  const prRows = await db.select({ id: prs.id, status: prs.status }).from(prs).where(inArray(prs.id, prIds));
  const lines = await db.select({ id: prLines.id, prId: prLines.prId, qty: prLines.qty }).from(prLines).where(inArray(prLines.prId, prIds));
  const linePos = lines.length
    ? await db
        .select({ prLineId: poLines.prLineId, qty: poLines.qty, poId: pos.id })
        .from(poLines)
        .innerJoin(pos, and(eq(pos.id, poLines.poId), ne(pos.status, 'CANCELLED'), ne(pos.status, 'REJECTED')))
        .where(inArray(poLines.prLineId, lines.map((l) => l.id)))
    : [];
  const poStages = await poStagesFor(db, [...new Set(linePos.map((l) => l.poId))], today);
  for (const pr of prRows) {
    const myLines = lines.filter((l) => l.prId === pr.id);
    const linesWithoutPo = myLines.some((l) => {
      const ordered = sum(linePos.filter((x) => x.prLineId === l.id).map((x) => D(x.qty)));
      return ordered.lte(0);
    });
    const myPoIds = [...new Set(linePos.filter((x) => myLines.some((l) => l.id === x.prLineId)).map((x) => x.poId))];
    out.set(
      pr.id,
      prStage({
        status: pr.status,
        linesWithoutPo,
        poStages: myPoIds.map((id) => poStages.get(id)!).filter(Boolean),
      }),
    );
  }
  return out;
}

/** A vendor bill waits wherever its debt waits; a bill matched to money already asked for is done */
export async function invoiceStagesFor(db: Db, invoiceIds: string[], today = bangkokDateString()): Promise<Map<string, DeptStage>> {
  const out = new Map<string, DeptStage>();
  if (invoiceIds.length === 0) return out;
  const rows = await db.select({ id: invoices.id, status: invoices.status }).from(invoices).where(inArray(invoices.id, invoiceIds));
  const debts = await db
    .select({ id: payables.id, invoiceId: payables.invoiceId })
    .from(payables)
    .where(and(inArray(payables.invoiceId, invoiceIds), ne(payables.status, 'CANCELLED')));
  const stages = await payableStagesFor(db, debts.map((d) => d.id), today);
  for (const r of rows) {
    if (r.status === 'CANCELLED') {
      out.set(r.id, { dept: 'DONE', label: 'ยกเลิก', rank: 1001, tone: 'muted' });
      continue;
    }
    const mine = debts.filter((d) => d.invoiceId === r.id).map((d) => stages.get(d.id)!);
    out.set(r.id, slowest(mine) ?? { dept: 'DONE', label: 'จับคู่กับรายการจ่ายแล้ว', rank: 1000 });
  }
  return out;
}

/** Sales documents another document was made from (QT → SO, SO → TI) */
export async function convertedSalesDocIds(db: Db, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ sourceId: salesDocs.sourceId })
    .from(salesDocs)
    .where(and(inArray(salesDocs.sourceId, ids), eq(salesDocs.status, 'ISSUED')));
  return new Set(rows.map((r) => r.sourceId!).filter(Boolean));
}
