import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { type Db } from '@/db/client';
import {
  pettyCashClaims,
  pettyCashFunds,
  pettyCashVouchers,
  projects,
  receiptSubstitutes,
  users,
  type SessionUser,
} from '@/db/schema';
import { EXPENSE_EVIDENCE, type ExpenseEvidence } from '@/domain/advance';
import { DomainError } from '@/domain/errors';
import { D, round2, sum } from '@/domain/money';
import {
  PETTY_CASH_PAY_METHODS,
  pettyCashBalance,
  type PettyCashClaimStatus,
  type PettyCashFundStatus,
  type PettyCashPayMethod,
} from '@/domain/petty-cash';
import { bangkokDateString } from '@/domain/thai';
import { assertCan, can } from '@/server/policy';
import { logActivity } from './activity';
import { syncJournal } from './gl';
import { notify, usersWithRole } from './notifications';
import { nextDocNumber } from './numbering';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'รูปแบบวันที่ไม่ถูกต้อง');
const positive = (msg: string) => z.number().finite().positive(msg).max(10_000_000_000_000);

function parse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new DomainError('INVALID_PETTY_CASH', r.error.issues[0].message);
  return r.data;
}

function uuidOr404(id: string, what: string) {
  if (!z.string().uuid().safeParse(id).success) throw new DomainError('NOT_FOUND', `ไม่พบ${what}`, 404);
}

/** Finance and the approvers see every fund; a custodian sees their own */
const seesAll = (actor: SessionUser) => can(actor, 'pettyCash.manage') || can(actor, 'advance.approve') || can(actor, 'advance.pay');

async function lockFund(tx: Db, id: string) {
  uuidOr404(id, 'วงเงินสดย่อย');
  const [f] = await tx.select().from(pettyCashFunds).where(eq(pettyCashFunds.id, id)).for('update');
  if (!f) throw new DomainError('NOT_FOUND', 'ไม่พบวงเงินสดย่อย', 404);
  return f;
}

/** The custodian keeps the fund's book; finance may do it for them */
function assertKeeper(actor: SessionUser, f: typeof pettyCashFunds.$inferSelect) {
  if (f.custodianId !== actor.id && !can(actor, 'pettyCash.manage')) throw new DomainError('FORBIDDEN', 'ไม่มีสิทธิ์ดำเนินการนี้', 403);
}

function assertActive(f: typeof pettyCashFunds.$inferSelect) {
  if (f.status !== 'ACTIVE') throw new DomainError('INVALID_STATE', 'วงเงินสดย่อยนี้ปิดแล้ว', 409);
}

/** Expenses of the fund not yet paid back: free ones and those on a claim still waiting */
async function unreimbursedAmounts(tx: Db, fundIds: string[]) {
  if (fundIds.length === 0) return [];
  return tx
    .select({ fundId: pettyCashVouchers.fundId, amount: pettyCashVouchers.amount, claimStatus: pettyCashClaims.status })
    .from(pettyCashVouchers)
    .leftJoin(pettyCashClaims, eq(pettyCashClaims.id, pettyCashVouchers.claimId))
    .where(inArray(pettyCashVouchers.fundId, fundIds))
    .then((rows) => rows.filter((r) => r.claimStatus !== 'PAID'));
}

async function fundOnHand(tx: Db, f: typeof pettyCashFunds.$inferSelect) {
  const rows = await unreimbursedAmounts(tx, [f.id]);
  return pettyCashBalance(f.amount, rows.map((r) => r.amount));
}

// ───────────────────────────── Funds ─────────────────────────────

const fundSchema = z.object({
  name: z.string().trim().min(1, 'กรุณาตั้งชื่อวงเงิน').max(200),
  custodianId: z.string().uuid('กรุณาเลือกผู้ถือเงินสดย่อย'),
  projectId: z.string().uuid().nullable().default(null),
  amount: positive('วงเงินต้องมากกว่า 0'),
  openedOn: isoDate.optional(),
  openMethod: z.enum(PETTY_CASH_PAY_METHODS).default('CASH'),
  note: z.string().trim().max(1000).default(''),
});
export type PettyCashFundInput = z.input<typeof fundSchema>;

/** ตั้งวงเงินสดย่อย: finance hands the float to the custodian; the books record it at once. */
export async function openPettyCashFund(db: Db, actor: SessionUser, input: PettyCashFundInput): Promise<{ id: string; number: string }> {
  assertCan(actor, 'pettyCash.manage');
  const d = parse(fundSchema, input);
  return db.transaction(async (tx) => {
    const [custodian] = await tx.select({ id: users.id, active: users.active }).from(users).where(eq(users.id, d.custodianId)).limit(1);
    if (!custodian || !custodian.active) throw new DomainError('INVALID_PETTY_CASH', 'ไม่พบผู้ถือเงินสดย่อย');
    if (d.projectId) {
      const [p] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, d.projectId)).limit(1);
      if (!p) throw new DomainError('INVALID_PETTY_CASH', 'ไม่พบโครงการ');
    }
    const number = await nextDocNumber(tx, 'PCF');
    const [row] = await tx
      .insert(pettyCashFunds)
      .values({
        number,
        name: d.name,
        custodianId: d.custodianId,
        projectId: d.projectId,
        amount: D(d.amount).toFixed(2),
        openedOn: d.openedOn ?? bangkokDateString(),
        openMethod: d.openMethod,
        note: d.note,
        createdBy: actor.id,
      })
      .returning();
    await syncJournal(tx, 'PETTY_CASH_OPEN', row.id, actor.id);
    await logActivity(tx, { entityType: 'PETTY_CASH', entityId: row.id, action: 'CREATE', userId: actor.id, actor, note: `ตั้งวงเงิน ${D(d.amount).toFixed(2)} บาท` });
    if (d.custodianId !== actor.id) {
      await notify(tx, [d.custodianId], { title: `${number} คุณได้รับวงเงินสดย่อย ${D(d.amount).toFixed(2)} บาท`, href: `/petty-cash/${row.id}`, category: 'FINANCE' });
    }
    return { id: row.id, number };
  });
}

/** ปิดวงเงิน: every expense has been paid back, so the custodian returns the whole float. */
export async function closePettyCashFund(db: Db, actor: SessionUser, id: string, input: { closedOn?: string; method?: PettyCashPayMethod }): Promise<void> {
  assertCan(actor, 'pettyCash.manage');
  const d = parse(z.object({ closedOn: isoDate.optional(), method: z.enum(PETTY_CASH_PAY_METHODS).default('CASH') }), input);
  await db.transaction(async (tx) => {
    const f = await lockFund(tx, id);
    assertActive(f);
    const { unreimbursed } = await fundOnHand(tx, f);
    if (unreimbursed.gt(0)) {
      throw new DomainError('INVALID_STATE', 'ยังมีรายการจ่ายที่ยังไม่ได้เบิกชดเชย กรุณาเบิกชดเชยหรือลบรายการก่อนปิดวงเงิน', 409);
    }
    await tx
      .update(pettyCashFunds)
      .set({ status: 'CLOSED', closedOn: d.closedOn ?? bangkokDateString(), closeMethod: d.method, updatedAt: new Date() })
      .where(eq(pettyCashFunds.id, id));
    await syncJournal(tx, 'PETTY_CASH_CLOSE', id, actor.id);
    await logActivity(tx, { entityType: 'PETTY_CASH', entityId: id, action: 'CLOSE', userId: actor.id, actor });
  });
}

// ───────────────────────────── Expenses ─────────────────────────────

const voucherSchema = z
  .object({
    spentOn: isoDate.optional(),
    description: z.string().trim().min(1, 'กรุณาระบุรายการค่าใช้จ่าย').max(500),
    paidTo: z.string().trim().max(300).default(''),
    projectId: z.string().uuid().nullable().optional(),
    amount: positive('จำนวนเงินต้องมากกว่า 0'),
    vat: z.number().finite().min(0, 'VAT ต้องไม่ติดลบ').default(0),
    evidence: z.enum(EXPENSE_EVIDENCE).default('RECEIPT'),
    reference: z.string().trim().max(200).default(''),
    substituteId: z.string().uuid().nullable().default(null),
  })
  .refine((v) => v.vat <= v.amount, { message: 'VAT ต้องไม่เกินจำนวนเงิน' });
export type PettyCashVoucherInput = z.input<typeof voucherSchema>;

/** บันทึกจ่ายเงินสดย่อย: one expense paid from the float, never more than the cash on hand. */
export async function addPettyCashVoucher(db: Db, actor: SessionUser, fundId: string, input: PettyCashVoucherInput): Promise<{ id: string; number: string }> {
  const d = parse(voucherSchema, input);
  return db.transaction(async (tx) => {
    const f = await lockFund(tx, fundId);
    assertKeeper(actor, f);
    assertActive(f);
    const { onHand } = await fundOnHand(tx, f);
    if (round2(D(d.amount)).gt(onHand)) {
      throw new DomainError('OVER_FLOAT', `ยอดจ่ายเกินเงินสดย่อยคงเหลือ (${onHand.toFixed(2)} บาท) กรุณาเบิกชดเชยก่อน`, 409);
    }
    if (d.evidence === 'SUBSTITUTE') {
      if (!d.substituteId) throw new DomainError('INVALID_PETTY_CASH', 'กรุณาเลือกใบรับรองแทนใบเสร็จ');
      const [rs] = await tx.select().from(receiptSubstitutes).where(eq(receiptSubstitutes.id, d.substituteId)).limit(1);
      if (!rs || rs.status !== 'APPROVED') throw new DomainError('INVALID_PETTY_CASH', 'ใบรับรองแทนใบเสร็จต้องอนุมัติแล้ว');
    }
    const projectId = d.projectId === undefined ? f.projectId : d.projectId;
    if (projectId && projectId !== f.projectId) {
      const [p] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).limit(1);
      if (!p) throw new DomainError('INVALID_PETTY_CASH', 'ไม่พบโครงการ');
    }
    const number = await nextDocNumber(tx, 'PCV');
    const [row] = await tx
      .insert(pettyCashVouchers)
      .values({
        number,
        fundId,
        projectId,
        spentOn: d.spentOn ?? bangkokDateString(),
        description: d.description,
        paidTo: d.paidTo,
        amount: D(d.amount).toFixed(2),
        vat: D(d.vat).toFixed(2),
        evidence: d.evidence as ExpenseEvidence,
        reference: d.reference,
        substituteId: d.evidence === 'SUBSTITUTE' ? d.substituteId : null,
        createdBy: actor.id,
      })
      .returning();
    return { id: row.id, number };
  });
}

/** Removes an expense recorded by mistake, while it is not on a claim. */
export async function removePettyCashVoucher(db: Db, actor: SessionUser, voucherId: string): Promise<void> {
  uuidOr404(voucherId, 'รายการจ่าย');
  await db.transaction(async (tx) => {
    const [v] = await tx.select().from(pettyCashVouchers).where(eq(pettyCashVouchers.id, voucherId)).limit(1);
    if (!v) throw new DomainError('NOT_FOUND', 'ไม่พบรายการจ่าย', 404);
    const f = await lockFund(tx, v.fundId);
    assertKeeper(actor, f);
    if (v.claimId) throw new DomainError('INVALID_STATE', 'รายการนี้อยู่ในใบเบิกชดเชยแล้ว ลบไม่ได้', 409);
    await tx.delete(pettyCashVouchers).where(eq(pettyCashVouchers.id, voucherId));
  });
}

// ───────────────────────────── Claims ─────────────────────────────

/** ขอเบิกชดเชย: every expense not yet claimed goes on one claim for approval. */
export async function requestPettyCashClaim(db: Db, actor: SessionUser, fundId: string): Promise<{ id: string; number: string }> {
  return db.transaction(async (tx) => {
    const f = await lockFund(tx, fundId);
    assertKeeper(actor, f);
    assertActive(f);
    const free = await tx
      .select()
      .from(pettyCashVouchers)
      .where(and(eq(pettyCashVouchers.fundId, fundId), isNull(pettyCashVouchers.claimId)))
      .for('update');
    if (free.length === 0) throw new DomainError('NOTHING_TO_CLAIM', 'ยังไม่มีรายการจ่ายที่รอเบิกชดเชย', 409);
    const total = sum(free.map((v) => D(v.amount)));
    const vat = sum(free.map((v) => D(v.vat)));
    const number = await nextDocNumber(tx, 'PCR');
    const [claim] = await tx
      .insert(pettyCashClaims)
      .values({ number, fundId, requestDate: bangkokDateString(), total: total.toFixed(2), vat: vat.toFixed(2), requestedBy: actor.id })
      .returning();
    await tx.update(pettyCashVouchers).set({ claimId: claim.id }).where(inArray(pettyCashVouchers.id, free.map((v) => v.id)));
    await logActivity(tx, { entityType: 'PETTY_CASH', entityId: fundId, action: 'REQUEST', userId: actor.id, actor, note: `${number} ${total.toFixed(2)} บาท` });
    const approvers = (await usersWithRole(tx, ['GENERAL_MANAGER', 'OWNER', 'ADMIN'])).filter((u) => u !== actor.id);
    await notify(tx, approvers, { title: `${number} ขอเบิกชดเชยเงินสดย่อย ${total.toFixed(2)} บาท`, href: `/petty-cash/${fundId}`, category: 'FINANCE' });
    return { id: claim.id, number };
  });
}

async function lockClaim(tx: Db, id: string) {
  uuidOr404(id, 'ใบเบิกชดเชย');
  const [c] = await tx.select().from(pettyCashClaims).where(eq(pettyCashClaims.id, id)).for('update');
  if (!c) throw new DomainError('NOT_FOUND', 'ไม่พบใบเบิกชดเชย', 404);
  return c;
}

/** Lets the expenses of a refused or cancelled claim be claimed again */
async function releaseVouchers(tx: Db, claimId: string) {
  await tx.update(pettyCashVouchers).set({ claimId: null }).where(eq(pettyCashVouchers.claimId, claimId));
}

export async function decidePettyCashClaim(db: Db, actor: SessionUser, id: string, approve: boolean, noteInput = ''): Promise<void> {
  assertCan(actor, 'advance.approve');
  const note = noteInput.trim().slice(0, 1000);
  if (!approve && !note) throw new DomainError('REASON_REQUIRED', 'กรุณาระบุเหตุผลที่ไม่อนุมัติ');
  await db.transaction(async (tx) => {
    const c = await lockClaim(tx, id);
    if (c.status !== 'PENDING') throw new DomainError('INVALID_STATE', 'ใบเบิกชดเชยนี้ไม่ได้อยู่ในสถานะรออนุมัติ', 409);
    if (c.requestedBy === actor.id) throw new DomainError('SELF_APPROVAL', 'อนุมัติใบเบิกชดเชยของตนเองไม่ได้', 403);
    await tx
      .update(pettyCashClaims)
      .set({ status: approve ? 'APPROVED' : 'REJECTED', decidedBy: actor.id, decidedAt: new Date(), decisionNote: note, updatedAt: new Date() })
      .where(eq(pettyCashClaims.id, id));
    if (!approve) await releaseVouchers(tx, id);
    await logActivity(tx, { entityType: 'PETTY_CASH', entityId: c.fundId, action: approve ? 'APPROVE' : 'REJECT', userId: actor.id, actor, note: `${c.number}${note ? ` ${note}` : ''}` });
    const finance = approve ? await usersWithRole(tx, ['FINANCE']) : [];
    await notify(tx, [c.requestedBy, ...finance].filter((u) => u !== actor.id), {
      title: `${c.number} ${approve ? 'อนุมัติแล้ว รอจ่ายคืนเงินสดย่อย' : 'ไม่อนุมัติ'}`,
      href: `/petty-cash/${c.fundId}`,
      category: 'FINANCE',
    });
  });
}

export async function cancelPettyCashClaim(db: Db, actor: SessionUser, id: string): Promise<void> {
  await db.transaction(async (tx) => {
    const c = await lockClaim(tx, id);
    if (c.requestedBy !== actor.id && !can(actor, 'pettyCash.manage')) throw new DomainError('FORBIDDEN', 'ไม่มีสิทธิ์ดำเนินการนี้', 403);
    if (c.status !== 'PENDING' && c.status !== 'APPROVED') throw new DomainError('INVALID_STATE', 'ยกเลิกได้เฉพาะใบที่ยังไม่จ่ายคืน', 409);
    await tx.update(pettyCashClaims).set({ status: 'CANCELLED', updatedAt: new Date() }).where(eq(pettyCashClaims.id, id));
    await releaseVouchers(tx, id);
    await logActivity(tx, { entityType: 'PETTY_CASH', entityId: c.fundId, action: 'CANCEL', userId: actor.id, actor, note: c.number });
  });
}

/** จ่ายคืนเงินสดย่อย: finance pays the claim back, the float is whole again and the expenses are posted. */
export async function payPettyCashClaim(db: Db, actor: SessionUser, id: string, input: { paidOn?: string; method?: PettyCashPayMethod }): Promise<void> {
  assertCan(actor, 'advance.pay');
  const d = parse(z.object({ paidOn: isoDate.optional(), method: z.enum(PETTY_CASH_PAY_METHODS).default('CASH') }), input);
  await db.transaction(async (tx) => {
    const c = await lockClaim(tx, id);
    if (c.status !== 'APPROVED') throw new DomainError('INVALID_STATE', 'จ่ายคืนได้เฉพาะใบที่อนุมัติแล้ว', 409);
    await tx
      .update(pettyCashClaims)
      .set({ status: 'PAID', paidOn: d.paidOn ?? bangkokDateString(), payMethod: d.method, paidBy: actor.id, updatedAt: new Date() })
      .where(eq(pettyCashClaims.id, id));
    await syncJournal(tx, 'PETTY_CASH_CLAIM', id, actor.id);
    await logActivity(tx, { entityType: 'PETTY_CASH', entityId: c.fundId, action: 'PAY', userId: actor.id, actor, note: c.number });
    await notify(tx, [c.requestedBy].filter((u) => u !== actor.id), { title: `${c.number} จ่ายคืนเงินสดย่อยแล้ว`, href: `/petty-cash/${c.fundId}`, category: 'FINANCE' });
  });
}

// ───────────────────────────── Reading ─────────────────────────────

export interface PettyCashFundRow {
  id: string;
  number: string;
  name: string;
  custodianId: string;
  custodianName: string;
  projectId: string | null;
  projectName: string | null;
  amount: number;
  status: PettyCashFundStatus;
  openedOn: string;
  unreimbursed: number;
  onHand: number;
  /** Claims waiting on approval or payment */
  openClaims: number;
}

export interface PettyCashFundList {
  rows: PettyCashFundRow[];
  totals: { amount: number; onHand: number; unreimbursed: number };
  permissions: { manage: boolean; approve: boolean; pay: boolean };
}

export async function listPettyCashFunds(db: Db, actor: SessionUser): Promise<PettyCashFundList> {
  const all = await db
    .select({ f: pettyCashFunds, custodianName: users.name, projectName: projects.name })
    .from(pettyCashFunds)
    .innerJoin(users, eq(users.id, pettyCashFunds.custodianId))
    .leftJoin(projects, eq(projects.id, pettyCashFunds.projectId))
    .orderBy(asc(pettyCashFunds.status), desc(pettyCashFunds.openedOn), desc(pettyCashFunds.createdAt));
  const visible = seesAll(actor) ? all : all.filter((r) => r.f.custodianId === actor.id);
  const ids = visible.map((r) => r.f.id);
  const [spent, claims] = await Promise.all([
    unreimbursedAmounts(db, ids),
    ids.length
      ? db.select({ fundId: pettyCashClaims.fundId, status: pettyCashClaims.status }).from(pettyCashClaims).where(inArray(pettyCashClaims.fundId, ids))
      : Promise.resolve([]),
  ]);
  const rows = visible.map(({ f, custodianName, projectName }) => {
    const b = pettyCashBalance(f.amount, spent.filter((s) => s.fundId === f.id).map((s) => s.amount));
    return {
      id: f.id,
      number: f.number,
      name: f.name,
      custodianId: f.custodianId,
      custodianName,
      projectId: f.projectId,
      projectName,
      amount: Number(f.amount),
      status: f.status,
      openedOn: f.openedOn,
      unreimbursed: b.unreimbursed.toNumber(),
      onHand: b.onHand.toNumber(),
      openClaims: claims.filter((c) => c.fundId === f.id && (c.status === 'PENDING' || c.status === 'APPROVED')).length,
    };
  });
  const active = rows.filter((r) => r.status === 'ACTIVE');
  return {
    rows,
    totals: {
      amount: sum(active.map((r) => D(r.amount))).toNumber(),
      onHand: sum(active.map((r) => D(r.onHand))).toNumber(),
      unreimbursed: sum(active.map((r) => D(r.unreimbursed))).toNumber(),
    },
    permissions: { manage: can(actor, 'pettyCash.manage'), approve: can(actor, 'advance.approve'), pay: can(actor, 'advance.pay') },
  };
}

export interface PettyCashClaimRow {
  id: string;
  number: string;
  requestDate: string;
  total: number;
  vat: number;
  status: PettyCashClaimStatus;
  requestedBy: string;
  requestedByName: string;
  decisionNote: string;
  paidOn: string | null;
  payMethod: PettyCashPayMethod | null;
}

export async function getPettyCashFund(db: Db, actor: SessionUser, id: string) {
  uuidOr404(id, 'วงเงินสดย่อย');
  const list = await listPettyCashFunds(db, actor);
  const fund = list.rows.find((r) => r.id === id);
  if (!fund) throw new DomainError('NOT_FOUND', 'ไม่พบวงเงินสดย่อย', 404);
  const [vouchers, claims] = await Promise.all([
    db
      .select({ v: pettyCashVouchers, projectName: projects.name, substituteNumber: receiptSubstitutes.number, claimNumber: pettyCashClaims.number, claimStatus: pettyCashClaims.status })
      .from(pettyCashVouchers)
      .leftJoin(projects, eq(projects.id, pettyCashVouchers.projectId))
      .leftJoin(receiptSubstitutes, eq(receiptSubstitutes.id, pettyCashVouchers.substituteId))
      .leftJoin(pettyCashClaims, eq(pettyCashClaims.id, pettyCashVouchers.claimId))
      .where(eq(pettyCashVouchers.fundId, id))
      .orderBy(desc(pettyCashVouchers.spentOn), desc(pettyCashVouchers.createdAt)),
    db
      .select({ c: pettyCashClaims, requestedByName: users.name })
      .from(pettyCashClaims)
      .innerJoin(users, eq(users.id, pettyCashClaims.requestedBy))
      .where(eq(pettyCashClaims.fundId, id))
      .orderBy(desc(pettyCashClaims.createdAt)),
  ]);
  const isKeeper = fund.custodianId === actor.id || list.permissions.manage;
  const active = fund.status === 'ACTIVE';
  return {
    ...fund,
    permissions: list.permissions,
    canRecord: isKeeper && active,
    canClose: list.permissions.manage && active && fund.unreimbursed === 0,
    vouchers: vouchers.map(({ v, projectName, substituteNumber, claimNumber, claimStatus }) => ({
      id: v.id,
      number: v.number,
      spentOn: v.spentOn,
      description: v.description,
      paidTo: v.paidTo,
      projectName,
      amount: Number(v.amount),
      vat: Number(v.vat),
      evidence: v.evidence,
      reference: v.reference,
      substituteNumber,
      claimNumber,
      claimStatus,
    })),
    claims: claims.map(({ c, requestedByName }) => ({
      id: c.id,
      number: c.number,
      requestDate: c.requestDate,
      total: Number(c.total),
      vat: Number(c.vat),
      status: c.status,
      requestedBy: c.requestedBy,
      requestedByName,
      decisionNote: c.decisionNote,
      paidOn: c.paidOn,
      payMethod: c.payMethod,
    })) satisfies PettyCashClaimRow[],
  };
}

/** The fund a claim belongs to, for links that name only the claim (journal entries, approvals) */
export async function pettyCashClaimFundId(db: Db, actor: SessionUser, claimId: string): Promise<string> {
  uuidOr404(claimId, 'ใบเบิกชดเชย');
  const [c] = await db.select({ fundId: pettyCashClaims.fundId }).from(pettyCashClaims).where(eq(pettyCashClaims.id, claimId)).limit(1);
  if (!c) throw new DomainError('NOT_FOUND', 'ไม่พบใบเบิกชดเชย', 404);
  await getPettyCashFund(db, actor, c.fundId);
  return c.fundId;
}

/** Active users who can be handed a float */
export async function listPettyCashCustodians(db: Db) {
  return db.select({ id: users.id, name: users.name }).from(users).where(eq(users.active, true)).orderBy(asc(users.name));
}
