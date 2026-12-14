/**
 * ติดตามเอกสาร / วางบิลผู้ขาย: the แอดมินจัดซื้อ-บัญชี sits between purchasing and accounting. For every
 * approved PO (goods or hired work) they collect the papers from purchasing. Accounting records the
 * supplier's ใบแจ้งหนี้ itself (the admin no longer keys bills, user 2026-12-14). Once a PV is paid,
 * the admin sends the supplier the proof of payment.
 */
import { and, desc, eq, inArray, isNull, notExists, sql } from 'drizzle-orm';
import { type Db } from '@/db/client';
import {
  attachments,
  invoices,
  payables,
  poDocFollows,
  pos,
  prLines,
  prs,
  poLines,
  projects,
  pvLines,
  pvPaymentProofs,
  pvs,
  users,
  vendorBillNotices,
  vendors,
  type SessionUser,
  type VendorBillStatus,
} from '@/db/schema';
import { DomainError } from '@/domain/errors';
import { D } from '@/domain/money';
import { assertCan, can } from '@/server/policy';
import { logActivity } from './activity';
import { addAttachment } from './attachments';

/** Folder names the scans are filed under on the PO / PV */
export const SENT_FOLDER = 'เอกสารจากจัดซื้อ';
export const BILL_FOLDER = 'ใบแจ้งหนี้ / วางบิล';
export const PROOF_FOLDER = 'หลักฐานการชำระเงิน';

/** POs whose papers are followed: approved and not cancelled */
const FOLLOWED_PO_STATUSES = ['APPROVED', 'ORDERED', 'COMPLETED'] as const;

export type PoKind = 'GOODS' | 'LABOR' | 'NO_PR';
export const PO_KIND_LABELS: Record<PoKind, string> = { GOODS: 'ค่าของ', LABOR: 'ค่าแรงช่าง / จ้างเหมา', NO_PR: 'ไม่มีใบขอซื้อ' };

export const BILL_STATUS_LABELS: Record<VendorBillStatus, string> = {
  WITH_ADMIN: 'อยู่ที่แอดมิน ยังไม่ส่งบัญชี',
  SENT: 'ส่งบัญชีแล้ว รอบัญชีรับ',
  ACCEPTED: 'บัญชีรับแล้ว',
  CANCELLED: 'ยกเลิก',
};

/** Who may open the follow-up page: the admin, and accounting who takes the bills in */
export function canSeeVendorDocs(actor: SessionUser): boolean {
  return can(actor, 'vendorDocs.manage') || can(actor, 'vendorDocs.accept');
}

function assertCanSee(actor: SessionUser) {
  if (!canSeeVendorDocs(actor)) throw new DomainError('FORBIDDEN', 'ไม่มีสิทธิ์ดำเนินการนี้', 403);
}

async function poKinds(db: Db, poIds: string[]): Promise<Map<string, PoKind>> {
  const out = new Map<string, PoKind>();
  if (poIds.length === 0) return out;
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
  for (const id of poIds) {
    const t = types.get(id);
    out.set(id, !t ? 'NO_PR' : t.size === 1 && t.has('GOODS') ? 'GOODS' : 'LABOR');
  }
  return out;
}

export interface VendorBillRow {
  id: string;
  poId: string;
  poNumber: string;
  vendorName: string;
  projectName: string | null;
  billNo: string;
  billDate: string;
  dueDate: string | null;
  amount: string;
  note: string;
  status: VendorBillStatus;
  createdByName: string;
  sentAt: Date | null;
  acceptedAt: Date | null;
}

export interface FollowedPo {
  id: string;
  number: string;
  kind: PoKind;
  vendorName: string;
  projectName: string | null;
  gross: string;
  approvedAt: Date | null;
  /** Purchasing sent the papers in the system (ส่งเอกสารให้แอดมิน) */
  sentAt: Date | null;
  sentNote: string;
  sentByName: string | null;
  /** Files purchasing attached when sending */
  sentFiles: { id: string; name: string; url: string }[];
  collectedAt: Date | null;
  bills: VendorBillRow[];
  /** Sum of the live bills recorded against it */
  billed: string;
}

export interface ProofToSend {
  id: string;
  number: string;
  vendorName: string;
  vendorPhone: string;
  vendorEmail: string;
  paidAt: string | null;
  payMethod: string | null;
  net: string;
  poNumbers: string[];
  /** Files accounting attached on the PV (pay-in slip / transfer slip), for the admin to forward to the supplier */
  pvFiles: { id: string; name: string; url: string }[];
}

export interface VendorDocsBoard {
  pos: FollowedPo[];
  /** Papers taken in by the admin, and accounting has not booked the whole PO as ใบแจ้งหนี้ yet */
  toInvoice: FollowedPo[];
  billsSent: VendorBillRow[];
  proofs: ProofToSend[];
}

async function billRows(db: Db, where: ReturnType<typeof eq> | ReturnType<typeof and>): Promise<VendorBillRow[]> {
  const rows = await db
    .select({
      bill: vendorBillNotices,
      poNumber: pos.number,
      vendorName: vendors.name,
      projectName: projects.name,
      createdByName: users.name,
    })
    .from(vendorBillNotices)
    .innerJoin(pos, eq(pos.id, vendorBillNotices.poId))
    .innerJoin(vendors, eq(vendors.id, pos.vendorId))
    .leftJoin(projects, eq(projects.id, pos.projectId))
    .innerJoin(users, eq(users.id, vendorBillNotices.createdBy))
    .where(where)
    .orderBy(desc(vendorBillNotices.createdAt));
  return rows.map((r) => ({
    id: r.bill.id,
    poId: r.bill.poId,
    poNumber: r.poNumber,
    vendorName: r.vendorName,
    projectName: r.projectName,
    billNo: r.bill.billNo,
    billDate: r.bill.billDate,
    dueDate: r.bill.dueDate,
    amount: r.bill.amount,
    note: r.bill.note,
    status: r.bill.status,
    createdByName: r.createdByName,
    sentAt: r.bill.sentAt,
    acceptedAt: r.bill.acceptedAt,
  }));
}

/** POs still being followed: approved, and not closed by the admin */
async function openPoRows(db: Db) {
  return db
    .select({
      id: pos.id,
      number: pos.number,
      gross: pos.gross,
      approvedAt: pos.approvedAt,
      vendorName: vendors.name,
      projectName: projects.name,
      sentAt: poDocFollows.sentAt,
      sentNote: poDocFollows.sentNote,
      sentByName: users.name,
      collectedAt: poDocFollows.collectedAt,
    })
    .from(pos)
    .innerJoin(vendors, eq(vendors.id, pos.vendorId))
    .leftJoin(projects, eq(projects.id, pos.projectId))
    .leftJoin(poDocFollows, eq(poDocFollows.poId, pos.id))
    .leftJoin(users, eq(users.id, poDocFollows.sentBy))
    .where(and(inArray(pos.status, [...FOLLOWED_PO_STATUSES]), isNull(poDocFollows.closedAt)))
    .orderBy(desc(pos.approvedAt), desc(pos.createdAt));
}

/** Paid PVs whose proof has not gone to the supplier yet */
async function proofRows(db: Db) {
  return db
    .select({
      id: pvs.id,
      number: pvs.number,
      vendorName: vendors.name,
      vendorPhone: vendors.phone,
      vendorEmail: vendors.email,
      paidAt: pvs.paidAt,
      payMethod: pvs.payMethod,
      net: pvs.net,
    })
    .from(pvs)
    .innerJoin(vendors, eq(vendors.id, pvs.vendorId))
    .where(
      and(
        eq(pvs.status, 'PAID'),
        notExists(db.select({ one: sql`1` }).from(pvPaymentProofs).where(eq(pvPaymentProofs.pvId, pvs.id))),
      ),
    )
    .orderBy(desc(pvs.paidAt), desc(pvs.number));
}

export async function getVendorDocsBoard(db: Db, actor: SessionUser): Promise<VendorDocsBoard> {
  assertCanSee(actor);
  const [poRows, liveBills, proofs] = await Promise.all([
    openPoRows(db),
    billRows(db, inArray(vendorBillNotices.status, ['WITH_ADMIN', 'SENT', 'ACCEPTED'])),
    proofRows(db),
  ]);
  const kinds = await poKinds(db, poRows.map((p) => p.id));
  const invoiced = await invoicedByPo(db, poRows.map((p) => p.id));
  const sentFiles = await sentFilesOf(db, poRows.filter((p) => p.sentAt).map((p) => p.id));
  const billsByPo = new Map<string, VendorBillRow[]>();
  for (const b of liveBills) {
    if (!billsByPo.has(b.poId)) billsByPo.set(b.poId, []);
    billsByPo.get(b.poId)!.push(b);
  }

  // PO numbers each PV paid, to tell the supplier what the money was for
  const pvIds = proofs.map((p) => p.id);
  const pvPos = pvIds.length
    ? await db
        .selectDistinct({ pvId: pvLines.pvId, number: pos.number })
        .from(pvLines)
        .innerJoin(payables, eq(payables.id, pvLines.payableId))
        .innerJoin(pos, eq(pos.id, payables.poId))
        .where(inArray(pvLines.pvId, pvIds))
    : [];

  const followed: FollowedPo[] = poRows.map((p) => {
      const bills = billsByPo.get(p.id) ?? [];
      return {
        id: p.id,
        number: p.number,
        kind: kinds.get(p.id) ?? 'NO_PR',
        vendorName: p.vendorName,
        projectName: p.projectName,
        gross: p.gross,
        approvedAt: p.approvedAt,
        sentAt: p.sentAt,
        sentNote: p.sentNote ?? '',
        sentByName: p.sentByName,
        sentFiles: sentFiles.get(p.id) ?? [],
        collectedAt: p.collectedAt,
        bills,
        billed: (invoiced.get(p.id) ?? D(0)).toFixed(2),
      };
    });
  const pvFiles = await filesOf(db, 'PV', pvIds);
  return {
    pos: followed,
    toInvoice: followed.filter((p) => waitsOnInvoice(p.collectedAt, p.kind, p.gross, D(p.billed))),
    billsSent: liveBills.filter((b) => b.status === 'SENT'),
    proofs: proofs.map((p) => ({
      ...p,
      poNumbers: pvPos.filter((x) => x.pvId === p.id).map((x) => x.number),
      pvFiles: pvFiles.get(p.id) ?? [],
    })),
  };
}

/**
 * Once the admin has taken a PO's papers in, the PO waits on accounting to record the supplier's
 * ใบแจ้งหนี้ / วางบิล until the invoices cover the PO. Labour POs are paid through PRV, not invoices.
 */
function waitsOnInvoice(collectedAt: Date | null, kind: PoKind, gross: string, invoiced: ReturnType<typeof D>) {
  return !!collectedAt && kind !== 'LABOR' && invoiced.lt(D(gross));
}

/** What accounting has booked as ใบแจ้งหนี้ (active AP invoices, gross) on each PO */
async function invoicedByPo(db: Db, poIds: string[]) {
  const out = new Map<string, ReturnType<typeof D>>();
  if (poIds.length === 0) return out;
  const rows = await db
    .select({ poId: invoices.poId, gross: invoices.gross })
    .from(invoices)
    .where(and(inArray(invoices.poId, poIds), eq(invoices.status, 'ACTIVE')));
  for (const r of rows) if (r.poId) out.set(r.poId, (out.get(r.poId) ?? D(0)).plus(D(r.gross)));
  return out;
}

/** All files attached to the given documents, by document */
async function filesOf(db: Db, entityType: 'PV', ids: string[]) {
  const out = new Map<string, { id: string; name: string; url: string }[]>();
  if (ids.length === 0) return out;
  const rows = await db
    .select({ id: attachments.id, entityId: attachments.entityId, name: attachments.name, url: attachments.url })
    .from(attachments)
    .where(and(eq(attachments.entityType, entityType), inArray(attachments.entityId, ids)))
    .orderBy(attachments.createdAt);
  for (const r of rows) {
    if (!out.has(r.entityId)) out.set(r.entityId, []);
    out.get(r.entityId)!.push({ id: r.id, name: r.name, url: r.url });
  }
  return out;
}

/** Files purchasing sent with a PO's papers, by PO */
async function sentFilesOf(db: Db, poIds: string[]) {
  const out = new Map<string, { id: string; name: string; url: string }[]>();
  if (poIds.length === 0) return out;
  const rows = await db
    .select({ id: attachments.id, poId: attachments.entityId, name: attachments.name, url: attachments.url })
    .from(attachments)
    .where(and(eq(attachments.entityType, 'PO'), inArray(attachments.entityId, poIds), eq(attachments.folder, SENT_FOLDER)))
    .orderBy(attachments.createdAt);
  for (const r of rows) {
    if (!out.has(r.poId)) out.set(r.poId, []);
    out.get(r.poId)!.push({ id: r.id, name: r.name, url: r.url });
  }
  return out;
}

/** Counts for the inbox: what waits on the admin, and what waits on accounting */
export async function vendorDocsCounts(db: Db) {
  const [poRows, sent, proofs, live] = await Promise.all([
    openPoRows(db),
    billRows(db, eq(vendorBillNotices.status, 'SENT')),
    proofRows(db),
    db
      .select({ poId: vendorBillNotices.poId, status: vendorBillNotices.status })
      .from(vendorBillNotices)
      .where(inArray(vendorBillNotices.status, ['WITH_ADMIN', 'SENT', 'ACCEPTED'])),
  ]);
  const collected = poRows.filter((p) => p.collectedAt);
  const [kinds, invoiced] = await Promise.all([
    poKinds(db, collected.map((p) => p.id)),
    invoicedByPo(db, collected.map((p) => p.id)),
  ]);
  return {
    poRows,
    /** Papers taken in by the admin: now waiting on accounting to record the ใบแจ้งหนี้ / วางบิล */
    toInvoice: collected.filter((p) =>
      waitsOnInvoice(p.collectedAt, kinds.get(p.id) ?? 'NO_PR', p.gross, invoiced.get(p.id) ?? D(0)),
    ),
    /** Approved POs whose papers purchasing has not sent, and the admin has not taken in either */
    toSend: poRows.filter((p) => !p.sentAt && !p.collectedAt),
    sent,
    proofs,
    /** POs with a bill the admin still holds */
    withAdminPoIds: new Set(live.filter((b) => b.status === 'WITH_ADMIN').map((b) => b.poId)),
    /** POs with at least one bill handed to accounting */
    handedPoIds: new Set(live.filter((b) => b.status !== 'WITH_ADMIN').map((b) => b.poId)),
  };
}

async function followedPo(db: Db, poId: string) {
  const [po] = await db.select({ id: pos.id, status: pos.status, number: pos.number }).from(pos).where(eq(pos.id, poId)).limit(1);
  if (!po) throw new DomainError('NOT_FOUND', 'ไม่พบใบสั่งซื้อ', 404);
  if (!(FOLLOWED_PO_STATUSES as readonly string[]).includes(po.status)) {
    throw new DomainError('INVALID_STATE', 'ติดตามเอกสารได้เฉพาะ PO ที่อนุมัติแล้ว');
  }
  return po;
}

async function upsertFollow(db: Db, poId: string, set: Partial<typeof poDocFollows.$inferInsert>) {
  await db
    .insert(poDocFollows)
    .values({ poId, ...set })
    .onConflictDoUpdate({ target: poDocFollows.poId, set });
}

/** Where a PO's papers stand, for its page */
export async function getPoDocFollow(db: Db, poId: string) {
  const [row] = await db
    .select({ follow: poDocFollows, sentByName: users.name })
    .from(poDocFollows)
    .leftJoin(users, eq(users.id, poDocFollows.sentBy))
    .where(eq(poDocFollows.poId, poId))
    .limit(1);
  if (!row) return null;
  return { ...row.follow, sentByName: row.sentByName };
}

/**
 * ส่งเอกสารให้แอดมิน: purchasing hands the PO's papers (signed PO, quotation…) to the แอดมินจัดซื้อ-บัญชี
 * in the system. The files are filed on the PO. Sending again (more papers) puts the PO back in front of
 * the admin to take in, and back on the follow-up list if it had been closed.
 */
export async function sendPoDocsToAdmin(db: Db, actor: SessionUser, poId: string, input: { note?: string; files?: File[] }) {
  assertCan(actor, 'po.manage');
  const po = await followedPo(db, poId);
  const files = (input.files ?? []).filter((f) => f.size > 0);
  const note = (input.note ?? '').trim().slice(0, 500);
  if (files.length === 0 && !note) throw new DomainError('VALIDATION', 'แนบไฟล์เอกสาร หรือพิมพ์หมายเหตุ (เช่น ส่งตัวจริงให้แล้ว) ก่อนกดส่ง');
  for (const file of files) {
    await addAttachment(db, actor, { entityType: 'PO', entityId: poId, file, folder: SENT_FOLDER });
  }
  await upsertFollow(db, poId, {
    sentAt: new Date(),
    sentBy: actor.id,
    sentNote: note,
    collectedAt: null,
    collectedBy: null,
    closedAt: null,
    closedBy: null,
  });
  await logActivity(db, {
    entityType: 'PO',
    entityId: poId,
    action: 'vendorDocs.sentToAdmin',
    userId: actor.id,
    actor,
    note: [files.length ? `${files.length} ไฟล์` : '', note].filter(Boolean).join(' · ') || undefined,
    data: { poNumber: po.number },
  });
}

/** รับเอกสารจากจัดซื้อแล้ว: the PO's papers are with the admin */
export async function markPoDocsCollected(db: Db, actor: SessionUser, poId: string, note = '') {
  assertCan(actor, 'vendorDocs.manage');
  await followedPo(db, poId);
  await upsertFollow(db, poId, { collectedAt: new Date(), collectedBy: actor.id, ...(note.trim() ? { note: note.trim().slice(0, 500) } : {}) });
  await logActivity(db, { entityType: 'PO', entityId: poId, action: 'vendorDocs.collected', userId: actor.id, actor, note: note.trim() || undefined });
}

/** เอกสารครบ ปิดติดตาม: every bill of the PO is in; it leaves the list. Several at once from the list. */
export async function closePoDocFollow(db: Db, actor: SessionUser, poIds: string[]) {
  assertCan(actor, 'vendorDocs.manage');
  if (poIds.length === 0) throw new DomainError('VALIDATION', 'เลือก PO อย่างน้อย 1 ใบ');
  for (const poId of poIds) {
    await followedPo(db, poId);
    const [held] = await db
      .select({ id: vendorBillNotices.id })
      .from(vendorBillNotices)
      .where(and(eq(vendorBillNotices.poId, poId), eq(vendorBillNotices.status, 'WITH_ADMIN')))
      .limit(1);
    if (held) throw new DomainError('INVALID_STATE', 'ยังมีบิลที่ยังไม่ได้ส่งบัญชี กดส่งบัญชีก่อนปิดติดตาม');
    await upsertFollow(db, poId, { closedAt: new Date(), closedBy: actor.id });
    await logActivity(db, { entityType: 'PO', entityId: poId, action: 'vendorDocs.closed', userId: actor.id, actor });
  }
}

/** Puts a closed PO back on the list (a late bill came in) */
export async function reopenPoDocFollow(db: Db, actor: SessionUser, poId: string) {
  assertCan(actor, 'vendorDocs.manage');
  await followedPo(db, poId);
  await upsertFollow(db, poId, { closedAt: null, closedBy: null });
  await logActivity(db, { entityType: 'PO', entityId: poId, action: 'vendorDocs.reopened', userId: actor.id, actor });
}

export interface VendorBillInput {
  billNo: string;
  billDate: string;
  amount: string;
  dueDate?: string | null;
  note?: string;
  /** Send it to accounting straight away */
  send?: boolean;
  files?: File[];
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A bill notice on the PO, with its scans filed on the PO. Accounting only: the admin no longer records bills */
export async function recordVendorBill(db: Db, actor: SessionUser, poId: string, input: VendorBillInput) {
  assertCan(actor, 'vendorDocs.accept');
  const po = await followedPo(db, poId);
  if (!ISO_DATE.test(input.billDate)) throw new DomainError('VALIDATION', 'กรุณาใส่วันที่วางบิล');
  if (input.dueDate && !ISO_DATE.test(input.dueDate)) throw new DomainError('VALIDATION', 'วันครบกำหนดไม่ถูกต้อง');
  let amount;
  try {
    amount = D(String(input.amount).replace(/,/g, ''));
  } catch {
    throw new DomainError('VALIDATION', 'ยอดเงินไม่ถูกต้อง');
  }
  if (!amount.isFinite() || amount.lte(0)) throw new DomainError('VALIDATION', 'ยอดเงินต้องมากกว่า 0');
  const now = new Date();
  const [bill] = await db
    .insert(vendorBillNotices)
    .values({
      poId,
      billNo: input.billNo.trim().slice(0, 100),
      billDate: input.billDate,
      amount: amount.toFixed(2),
      dueDate: input.dueDate || null,
      note: (input.note ?? '').trim().slice(0, 500),
      status: input.send ? 'SENT' : 'WITH_ADMIN',
      createdBy: actor.id,
      ...(input.send ? { sentAt: now, sentBy: actor.id } : {}),
    })
    .returning();
  // Recording a bill means the papers are in hand
  const [follow] = await db.select().from(poDocFollows).where(eq(poDocFollows.poId, poId)).limit(1);
  if (!follow?.collectedAt) await upsertFollow(db, poId, { collectedAt: now, collectedBy: actor.id });
  for (const file of input.files ?? []) {
    if (file.size > 0) await addAttachment(db, actor, { entityType: 'PO', entityId: poId, file, folder: BILL_FOLDER, caption: bill.billNo });
  }
  await logActivity(db, {
    entityType: 'PO',
    entityId: poId,
    action: input.send ? 'vendorDocs.billSent' : 'vendorDocs.billRecorded',
    userId: actor.id,
    actor,
    note: `${bill.billNo || 'ไม่มีเลขที่'} ฿${amount.toFixed(2)}`,
    data: { billId: bill.id, poNumber: po.number },
  });
  return bill;
}

async function getBill(db: Db, billId: string) {
  const [bill] = await db.select().from(vendorBillNotices).where(eq(vendorBillNotices.id, billId)).limit(1);
  if (!bill) throw new DomainError('NOT_FOUND', 'ไม่พบบิล', 404);
  return bill;
}

/** ส่งบัญชี: hands an older bill still held at the admin desk to accounting (accounting only now) */
export async function sendVendorBill(db: Db, actor: SessionUser, billId: string) {
  assertCan(actor, 'vendorDocs.accept');
  const bill = await getBill(db, billId);
  if (bill.status !== 'WITH_ADMIN') throw new DomainError('INVALID_STATE', 'บิลนี้ส่งบัญชีไปแล้ว');
  await db.update(vendorBillNotices).set({ status: 'SENT', sentAt: new Date(), sentBy: actor.id }).where(eq(vendorBillNotices.id, billId));
  await logActivity(db, { entityType: 'PO', entityId: bill.poId, action: 'vendorDocs.billSent', userId: actor.id, actor, note: bill.billNo || undefined });
}

/** บัญชีรับบิลแล้ว */
export async function acceptVendorBill(db: Db, actor: SessionUser, billId: string) {
  assertCan(actor, 'vendorDocs.accept');
  const bill = await getBill(db, billId);
  if (bill.status !== 'SENT') throw new DomainError('INVALID_STATE', 'รับได้เฉพาะบิลที่แอดมินส่งมาแล้ว');
  await db.update(vendorBillNotices).set({ status: 'ACCEPTED', acceptedAt: new Date(), acceptedBy: actor.id }).where(eq(vendorBillNotices.id, billId));
  await logActivity(db, { entityType: 'PO', entityId: bill.poId, action: 'vendorDocs.billAccepted', userId: actor.id, actor, note: bill.billNo || undefined });
  // Goods (and POs without a PR) are set up as a debt from the bill next; hired work is paid through its PRV
  const kind = (await poKinds(db, [bill.poId])).get(bill.poId);
  return { poId: bill.poId, recordInvoiceNext: kind !== 'LABOR' && can(actor, 'invoice.manage') };
}

/**
 * The bill accounting just took in, to fill in the ใบแจ้งหนี้ form so nothing is typed twice. Null when
 * it is not this PO's bill or the person may not see it.
 */
export async function getBillPrefill(db: Db, actor: SessionUser, billId: string, poId: string) {
  if (!canSeeVendorDocs(actor)) return null;
  const [bill] = await db.select().from(vendorBillNotices).where(eq(vendorBillNotices.id, billId)).limit(1);
  if (!bill || bill.poId !== poId || bill.status === 'CANCELLED') return null;
  return { billNo: bill.billNo, billDate: bill.billDate, amount: D(bill.amount).toFixed(2), dueDate: bill.dueDate };
}

/** Cancels a bill recorded by mistake; accounting's or the admin's, before accounting has taken it in */
export async function cancelVendorBill(db: Db, actor: SessionUser, billId: string) {
  if (!can(actor, 'vendorDocs.manage') && !can(actor, 'vendorDocs.accept')) assertCan(actor, 'vendorDocs.manage');
  const bill = await getBill(db, billId);
  if (bill.status === 'ACCEPTED' || bill.status === 'CANCELLED') throw new DomainError('INVALID_STATE', 'ยกเลิกได้เฉพาะบิลที่บัญชียังไม่รับ');
  await db.update(vendorBillNotices).set({ status: 'CANCELLED' }).where(eq(vendorBillNotices.id, billId));
  await logActivity(db, { entityType: 'PO', entityId: bill.poId, action: 'vendorDocs.billCancelled', userId: actor.id, actor, note: bill.billNo || undefined });
}

/** Bills recorded against one PO, for its page */
export async function listPoVendorBills(db: Db, poId: string): Promise<VendorBillRow[]> {
  return billRows(db, and(eq(vendorBillNotices.poId, poId), inArray(vendorBillNotices.status, ['WITH_ADMIN', 'SENT', 'ACCEPTED'])));
}

/** ส่งหลักฐานการชำระเงินให้ซัพพลายเออร์แล้ว, with the slip filed on the PV */
export async function markPaymentProofSent(
  db: Db,
  actor: SessionUser,
  pvId: string,
  input: { channel?: string; note?: string; files?: File[] },
) {
  assertCan(actor, 'vendorDocs.manage');
  const [pv] = await db.select({ id: pvs.id, status: pvs.status }).from(pvs).where(eq(pvs.id, pvId)).limit(1);
  if (!pv) throw new DomainError('NOT_FOUND', 'ไม่พบใบสำคัญจ่าย', 404);
  if (pv.status !== 'PAID') throw new DomainError('INVALID_STATE', 'ส่งหลักฐานได้เมื่อบัญชีจ่ายเงินแล้วเท่านั้น');
  const [done] = await db.select({ pvId: pvPaymentProofs.pvId }).from(pvPaymentProofs).where(eq(pvPaymentProofs.pvId, pvId)).limit(1);
  if (done) throw new DomainError('INVALID_STATE', 'ใบนี้ส่งหลักฐานไปแล้ว');
  for (const file of input.files ?? []) {
    if (file.size > 0) await addAttachment(db, actor, { entityType: 'PV', entityId: pvId, file, folder: PROOF_FOLDER });
  }
  await db.insert(pvPaymentProofs).values({
    pvId,
    channel: (input.channel ?? '').trim().slice(0, 100),
    note: (input.note ?? '').trim().slice(0, 500),
    sentBy: actor.id,
  });
  await logActivity(db, { entityType: 'PV', entityId: pvId, action: 'vendorDocs.proofSent', userId: actor.id, actor, note: input.channel?.trim() || undefined });
}
