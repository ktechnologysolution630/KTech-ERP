import { and, desc, eq, inArray, like, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type Db } from '@/db/client';
import {
  attachments,
  comments,
  payables,
  pvLines,
  pvs,
  poInstallments,
  receipts,
  poLines,
  pos,
  projectMembers,
  projects,
  prvItems,
  prvs,
  projectTasks,
  userRoles,
  users,
  vendors,
  type PrvCategory,
  type PrvStatus,
  type SessionUser,
} from '@/db/schema';
import { DomainError } from '@/domain/errors';
import { D, Decimal, round2, sum } from '@/domain/money';
import { computePrvTotals, PRV_BANK_ACCOUNTS, PRV_NEW_CATEGORIES, PRV_PAY_METHODS } from '@/domain/prv';
import { bangkokDateString } from '@/domain/thai';
import { assertCan, can, isSiteScopedOnly } from '@/server/policy';
import { logActivity } from './activity';
import { removeStoredFile } from './attachments';
import { notify, usersWithRole } from './notifications';
import { deletedNumbersData, nextDocNumber } from './numbering';
import { lockPo } from './po';
import { goodsPoIds, isGoodsPo } from './po-pay-route';

export type { PrvCategory, PrvStatus };

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'รูปแบบวันที่ไม่ถูกต้อง');
const percent = (label: string) => z.number().finite().min(0, `${label}ต้องอยู่ระหว่าง 0-100`).max(100, `${label}ต้องอยู่ระหว่าง 0-100`);

const createSchema = z.object({
  date: isoDate.optional(),
  /** The approved PO this claim pays against (PO → PRV → PV); its project and payee come from the PO */
  poId: z.string().uuid().nullable().default(null),
  projectId: z.string().uuid('กรุณาเลือกโครงการ'),
  vendorId: z.string().uuid('กรุณาเลือกผู้รับเงินจากรายชื่อผู้รับเหมา/ผู้ขาย'),
  category: z.enum(PRV_NEW_CATEGORIES),
  installmentNo: z.number().int().min(1).max(999).nullable().default(null),
  retentionPercent: percent('เงินประกันผลงาน').default(0),
  whtRate: percent('อัตราหัก ณ ที่จ่าย').default(0),
  vatRate: percent('อัตรา VAT').default(0),
  payMethod: z.enum(PRV_PAY_METHODS).nullable().default(null),
  payBank: z.enum(PRV_BANK_ACCOUNTS).nullable().default(null),
  notes: z.string().trim().max(2000).default(''),
  items: z
    .array(
      z.object({
        description: z.string().trim().min(1, 'กรุณาระบุรายละเอียดรายการ').max(500),
        documentNo: z.string().trim().max(100, 'เลขที่เอกสารยาวเกินไป').default(''),
        poNumber: z.string().trim().max(100, 'เลขที่ PO ยาวเกินไป').default(''),
        quantity: z.number().finite().positive('จำนวนต้องมากกว่า 0').max(1_000_000_000).default(1),
        unit: z.string().trim().max(30).default('งาน'),
        unitPrice: z.number().finite().min(0, 'ราคาต้องไม่ติดลบ').max(10_000_000_000),
        progressPercent: percent('ผลงาน (%) ').default(100),
        /** Project-board task the % was taken from */
        taskId: z.string().uuid().nullable().default(null),
      }),
    )
    .min(1, 'ต้องมีรายการขอเบิกอย่างน้อย 1 รายการ')
    .max(200),
});
export type CreatePrvInput = z.input<typeof createSchema>;

function parse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new DomainError('INVALID_PRV', r.error.issues[0].message);
  return r.data;
}

/** Contractor installments are paid only against a PO: PR ค่าแรงช่าง → PO → PRV */
export const CONTRACTOR_NEEDS_PO =
  'ใบเบิกงวดผู้รับเหมาต้องเปิดจาก PO ค่าแรงช่าง ไปที่เมนู ค่าแรง / งวดงาน › รับ PO ค่าแรงช่าง แล้วกดขอเบิก ถ้ายังไม่มี PO ให้เปิดใบขอซื้อ (PR) ขอจ้างช่างก่อน';

/** A PO from a ขอซื้อสินค้า PR skips the PRV: finance pays it on the PV menu */
export const GOODS_PO_ON_PV = 'PO นี้มาจากใบขอซื้อสินค้า (ค่าของ) การเงินทำจ่ายที่เมนูใบสำคัญจ่าย (PV) ได้เลย ไม่ต้องเปิดใบขอเบิก (PRV)';

/** PO states a claim may be raised against: approved and not cancelled */
const PAYABLE_PO_STATUSES = ['APPROVED', 'ORDERED', 'COMPLETED'] as const;
/** Rounding slack when checking a claim against what the PO is worth */
const PO_CLAIM_TOLERANCE = D('1');

/**
 * What has already been asked for against a PO, with VAT: every claim (PRV) raised from it, whatever its
 * stage, plus debts set up on the PO without a claim (older prepaid/installment requests and credit bills).
 */
export async function poClaimedSoFar(tx: Db, poId: string, excludePrvId?: string): Promise<Decimal> {
  const [claims, direct] = await Promise.all([
    tx
      .select({ total: prvs.totalAmount, vat: prvs.vatAmount })
      .from(prvs)
      .where(and(eq(prvs.poId, poId), excludePrvId ? ne(prvs.id, excludePrvId) : undefined)),
    tx
      .select({ gross: payables.gross })
      .from(payables)
      .where(and(eq(payables.poId, poId), ne(payables.status, 'CANCELLED'), sql`${payables.prvId} is null`)),
  ]);
  return round2(sum([...claims.map((c) => D(c.total).plus(c.vat)), ...direct.map((p) => D(p.gross))]));
}

/**
 * Ties a claim to its PO: the PO must be approved, the claim takes the PO's project and payee, and the
 * claims on it may not add up to more than the PO is worth.
 */
async function checkPoClaim(
  tx: Db,
  data: { poId: string; projectId: string; vendorId: string; installmentNo: number | null },
  claimGross: Decimal,
  excludePrvId?: string,
) {
  const po = await lockPo(tx, data.poId);
  if (!(PAYABLE_PO_STATUSES as readonly string[]).includes(po.status)) {
    throw new DomainError('INVALID_STATUS', `${po.number} ยังไม่ได้รับอนุมัติหรือถูกยกเลิกแล้ว จึงขอเบิกไม่ได้`, 409);
  }
  if (!po.projectId) throw new DomainError('INVALID_PRV', `${po.number} ไม่ได้ผูกกับโครงการ ให้ขอเบิกจากหน้า PO แทน`);
  if (po.projectId !== data.projectId) throw new DomainError('INVALID_PRV', `โครงการต้องตรงกับ ${po.number}`);
  if (po.vendorId !== data.vendorId) throw new DomainError('INVALID_PRV', `ผู้รับเงินต้องเป็นผู้ขายใน ${po.number}`);
  const claimed = await poClaimedSoFar(tx, po.id, excludePrvId);
  const remaining = round2(D(po.gross).minus(claimed));
  if (claimGross.gt(remaining.plus(PO_CLAIM_TOLERANCE))) {
    throw new DomainError(
      'PO_CLAIM_EXCEEDED',
      `ยอดขอเบิกรวม VAT ฿${claimGross.toFixed(2)} เกินยอดคงเหลือของ ${po.number} (฿${remaining.toFixed(2)} จาก ฿${D(po.gross).toFixed(2)})`,
      409,
    );
  }
  if (po.paymentType === 'INSTALLMENT' && data.installmentNo) {
    const [inst] = await tx
      .select({ status: poInstallments.status, name: poInstallments.name })
      .from(poInstallments)
      .where(and(eq(poInstallments.poId, po.id), eq(poInstallments.seq, data.installmentNo)))
      .limit(1);
    if (inst && inst.status !== 'PENDING') {
      throw new DomainError('INVALID_STATUS', `งวด ${inst.name} ของ ${po.number} ขอเบิกหรือจ่ายไปแล้ว`, 409);
    }
  }
  return po;
}

/**
 * What a new claim opened from a PO starts with: the PO's project, payee, lines and VAT, the payee's usual
 * withholding rate, and how much of the PO is left to claim. With an installment, the one line is that
 * installment's amount before VAT.
 */
export async function getPrvPoPrefill(db: Db, actor: SessionUser, poId: string, installmentSeq?: number) {
  if (!z.string().uuid().safeParse(poId).success) return null;
  const [row] = await db
    .select({ po: pos, vendorName: vendors.name, whtRate: vendors.defaultWhtRate, projectName: projects.name })
    .from(pos)
    .innerJoin(vendors, eq(vendors.id, pos.vendorId))
    .leftJoin(projects, eq(projects.id, pos.projectId))
    .where(eq(pos.id, poId))
    .limit(1);
  if (!row || !row.po.projectId) return null;
  const po = row.po;
  if (!can(actor, 'prv.create', { projectId: po.projectId! })) return null;

  const [lines, installments, claimed, earlier] = await Promise.all([
    db.select().from(poLines).where(eq(poLines.poId, po.id)).orderBy(poLines.sort, poLines.createdAt),
    db.select().from(poInstallments).where(eq(poInstallments.poId, po.id)).orderBy(poInstallments.seq),
    poClaimedSoFar(db, po.id),
    // The claims that used up the PO so far, so the person can find and fix one instead of guessing
    db
      .select({ id: prvs.id, prvNumber: prvs.prvNumber, status: prvs.status, total: prvs.totalAmount, vat: prvs.vatAmount })
      .from(prvs)
      .where(eq(prvs.poId, po.id))
      .orderBy(prvs.createdAt),
  ]);
  const gross = D(po.gross);
  const remaining = Decimal.max(round2(gross.minus(claimed)), D(0));
  const vatRate = D(po.beforeVat).gt(0) && D(po.vat).gt(0) ? Number(round2(D(po.vat).div(po.beforeVat).times(100))) : 0;
  const nothingClaimed = claimed.lte(0);
  const inst = installmentSeq ? installments.find((i) => i.seq === installmentSeq && i.status === 'PENDING') : undefined;

  type Item = { description: string; documentNo: string; poNumber: string; quantity: number; unit: string; unitPrice: number; progressPercent: number; taskId: string | null };
  let items: Item[];
  if (inst) {
    // The installment amount includes VAT; the claim line is its share before VAT
    const beforeVat = gross.gt(0) ? round2(D(inst.amount).times(po.beforeVat).div(gross)) : D(inst.amount);
    items = [{ description: `งวดที่ ${inst.seq}: ${inst.name}`, documentNo: '', poNumber: po.number, quantity: 1, unit: 'งวด', unitPrice: Number(beforeVat), progressPercent: 100, taskId: null }];
  } else if (po.paymentType === 'PREPAID' || !nothingClaimed) {
    // A deposit, or a later claim on a PO partly claimed already: one line for what is left
    const beforeVat = gross.gt(0) ? round2(remaining.times(po.beforeVat).div(gross)) : remaining;
    items = [{ description: `${po.paymentType === 'PREPAID' ? 'จ่ายล่วงหน้าตาม' : 'เบิกตาม'} ${po.number}`, documentNo: '', poNumber: po.number, quantity: 1, unit: 'งวด', unitPrice: Number(beforeVat), progressPercent: 100, taskId: null }];
  } else {
    items = lines.map((l) => {
      const amount = D(l.allocatedBeforeVat);
      const qty = D(l.qty);
      const unitPrice = qty.gt(0) ? round2(amount.div(qty)) : amount;
      // Keep the PO's quantity when it divides evenly; otherwise claim the line as one lot so the money is exact
      const exact = qty.gt(0) && unitPrice.times(qty).eq(amount);
      return {
        description: exact ? l.description : `${l.description} (${Number(qty)} ${l.unitName})`,
        documentNo: '',
        poNumber: po.number,
        quantity: exact ? Number(qty) : 1,
        unit: exact ? l.unitName : 'งาน',
        unitPrice: Number(exact ? unitPrice : amount),
        progressPercent: 100,
        taskId: null,
      };
    });
  }

  return {
    poId: po.id,
    poNumber: po.number,
    projectId: po.projectId!,
    projectName: row.projectName ?? '',
    vendorId: po.vendorId,
    vendorName: row.vendorName,
    gross: gross.toFixed(2),
    claimed: claimed.toFixed(2),
    remaining: remaining.toFixed(2),
    vatRate,
    whtRate: row.whtRate,
    installmentNo: inst?.seq ?? null,
    items,
    earlierClaims: earlier.map((e) => ({ id: e.id, prvNumber: e.prvNumber, status: e.status, gross: round2(D(e.total).plus(e.vat)).toFixed(2) })),
  };
}
export type PrvPoPrefill = NonNullable<Awaited<ReturnType<typeof getPrvPoPrefill>>>;

/**
 * Installments of approved project POs still waiting to be claimed, for the people who claim them: site staff
 * see their own projects. An installment that already has a claim (any stage but refused) is left out.
 */
export async function listClaimableInstallments(db: Db, actor: SessionUser) {
  const rows = await db
    .select({
      installmentId: poInstallments.id,
      seq: poInstallments.seq,
      name: poInstallments.name,
      amount: poInstallments.amount,
      poId: pos.id,
      poNumber: pos.number,
      projectId: pos.projectId,
      projectName: projects.name,
      vendorName: vendors.name,
    })
    .from(poInstallments)
    .innerJoin(pos, eq(pos.id, poInstallments.poId))
    .innerJoin(projects, eq(projects.id, pos.projectId))
    .innerJoin(vendors, eq(vendors.id, pos.vendorId))
    .where(
      and(
        eq(poInstallments.status, 'PENDING'),
        inArray(pos.status, [...PAYABLE_PO_STATUSES]),
        sql`not exists (select 1 from ${prvs} where ${prvs.poId} = ${pos.id} and ${prvs.installmentNo} = ${poInstallments.seq} and ${prvs.status} <> 'REJECTED')`,
      ),
    )
    .orderBy(pos.number, poInstallments.seq);
  // Goods POs are paid by finance on the PV menu, not claimed
  const goods = await goodsPoIds(db, [...new Set(rows.map((r) => r.poId))]);
  return rows.filter((r) => r.projectId && !goods.has(r.poId) && can(actor, 'prv.create', { projectId: r.projectId }));
}

/**
 * Hired-work POs paid in one go (not by installments), with money left to claim: a deposit (PREPAID) as soon
 * as the PO is approved, otherwise once the site has received the work: the next step is the site's ขอเบิก (PRV), so they wait on the PRV page and in the inbox.
 */
export async function listClaimableReceivedPos(db: Db, actor: SessionUser) {
  const rows = await db
    .select({
      poId: pos.id,
      poNumber: pos.number,
      gross: pos.gross,
      paymentType: pos.paymentType,
      projectId: pos.projectId,
      projectName: projects.name,
      vendorName: vendors.name,
    })
    .from(pos)
    .innerJoin(projects, eq(projects.id, pos.projectId))
    .innerJoin(vendors, eq(vendors.id, pos.vendorId))
    .where(
      and(
        inArray(pos.status, [...PAYABLE_PO_STATUSES]),
        ne(pos.paymentType, 'INSTALLMENT'),
        // A deposit (PREPAID) is claimed before the work starts; otherwise once the site has received it
        or(
          eq(pos.paymentType, 'PREPAID'),
          sql`exists (select 1 from ${receipts} where ${receipts.poId} = ${pos.id} and ${receipts.status} = 'CONFIRMED')`,
        ),
      ),
    )
    .orderBy(pos.number);
  const allowed = rows.filter((r) => r.projectId && can(actor, 'prv.create', { projectId: r.projectId }));
  if (allowed.length === 0) return [];
  const goods = await goodsPoIds(db, allowed.map((r) => r.poId));
  const result = [];
  for (const r of allowed) {
    if (goods.has(r.poId)) continue;
    const remaining = round2(D(r.gross).minus(await poClaimedSoFar(db, r.poId)));
    if (remaining.gt(PO_CLAIM_TOLERANCE)) result.push({ ...r, remaining: remaining.toFixed(2) });
  }
  return result;
}

/** Claims raised from one PO, newest first, for the PO page */
export async function listPrvsForPo(db: Db, poId: string) {
  return db
    .select({
      id: prvs.id,
      prvNumber: prvs.prvNumber,
      date: prvs.date,
      status: prvs.status,
      installmentNo: prvs.installmentNo,
      totalAmount: prvs.totalAmount,
      vatAmount: prvs.vatAmount,
      netAmount: prvs.netAmount,
      payableStatus: payables.status,
    })
    .from(prvs)
    .leftJoin(payables, and(eq(payables.prvId, prvs.id), ne(payables.status, 'CANCELLED')))
    .where(eq(prvs.poId, poId))
    .orderBy(desc(prvs.createdAt));
}

/** A line's board task must belong to the claim's project */
async function checkTasksInProject(tx: Db, projectId: string, items: Array<{ taskId: string | null }>) {
  const ids = [...new Set(items.map((i) => i.taskId).filter((x): x is string => !!x))];
  if (!ids.length) return;
  const found = await tx
    .select({ id: projectTasks.id })
    .from(projectTasks)
    .where(and(inArray(projectTasks.id, ids), eq(projectTasks.projectId, projectId)));
  if (found.length !== ids.length) throw new DomainError('INVALID_PRV', 'งานที่เลือกจากบอร์ดต้องอยู่ในโครงการเดียวกับใบขอเบิก');
}

/** A board task as a claim sees it: its progress and how much of it earlier claims already asked for */
export interface TaskClaimProgress {
  id: string;
  title: string;
  progress: number;
  /** Sum of the % of other claims' lines on this task, sent-back claims left out */
  claimedPercent: number;
}

/**
 * The project-board tasks a claim can take its % from. The board's progress is what the site reported;
 * what is left to claim is that less what other claims (not sent back) already asked for.
 */
export async function listTaskClaimProgress(db: Db, actor: SessionUser, projectId: string, excludePrvId?: string): Promise<TaskClaimProgress[]> {
  if (!z.string().uuid().safeParse(projectId).success) return [];
  if (!can(actor, 'prv.create', { projectId }) && !can(actor, 'project.view', { projectId })) return [];
  const tasks = await db
    .select({ id: projectTasks.id, title: projectTasks.title, parentId: projectTasks.parentId, progress: projectTasks.progress, sort: projectTasks.sort })
    .from(projectTasks)
    .where(eq(projectTasks.projectId, projectId))
    .orderBy(projectTasks.sort);
  if (!tasks.length) return [];
  return withClaimed(db, tasks, excludePrvId);
}

async function withClaimed(
  db: Db,
  tasks: Array<{ id: string; title: string; parentId: string | null; progress: number }>,
  excludePrvId?: string,
): Promise<TaskClaimProgress[]> {
  const claimed = await db
    .select({ taskId: prvItems.taskId, pct: sql<string>`coalesce(sum(${prvItems.progressPercent}), 0)` })
    .from(prvItems)
    .innerJoin(prvs, eq(prvs.id, prvItems.prvId))
    .where(
      and(
        inArray(
          prvItems.taskId,
          tasks.map((t) => t.id),
        ),
        ne(prvs.status, 'REJECTED'),
        excludePrvId ? ne(prvs.id, excludePrvId) : undefined,
      ),
    )
    .groupBy(prvItems.taskId);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return tasks.map((t) => {
    const parent = t.parentId ? byId.get(t.parentId) : undefined;
    return {
      id: t.id,
      title: parent ? `${parent.title} › ${t.title}` : t.title,
      progress: t.progress,
      claimedPercent: Number(claimed.find((c) => c.taskId === t.id)?.pct ?? 0),
    };
  });
}

export async function createPrv(db: Db, actor: SessionUser, input: CreatePrvInput) {
  const data = parse(createSchema, input);
  assertCan(actor, 'prv.create', { projectId: data.projectId });
  if (data.category === 'CONTRACTOR_PROGRESS' && !data.poId) throw new DomainError('PO_REQUIRED', CONTRACTOR_NEEDS_PO);
  const totals = computePrvTotals(data.items, data);
  if (totals.total.lte(0)) throw new DomainError('INVALID_PRV', 'ยอดขอเบิกต้องมากกว่า 0');

  return db.transaction(async (tx) => {
    const [project] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, data.projectId)).limit(1);
    if (!project) throw new DomainError('NOT_FOUND', 'ไม่พบโครงการ', 404);
    const [vendor] = await tx.select({ id: vendors.id, name: vendors.name }).from(vendors).where(eq(vendors.id, data.vendorId)).limit(1);
    if (!vendor) throw new DomainError('NOT_FOUND', 'ไม่พบผู้รับเงินที่เลือก', 404);
    if (data.poId) {
      if (await isGoodsPo(tx, data.poId)) throw new DomainError('PO_PAID_ON_PV', GOODS_PO_ON_PV, 409);
      await checkPoClaim(tx, { ...data, poId: data.poId }, totals.total.plus(totals.vat));
    }

    await checkTasksInProject(tx, data.projectId, data.items);
    const prvNumber = await nextDocNumber(tx, 'PRV');
    const [prv] = await tx
      .insert(prvs)
      .values({
        prvNumber,
        date: data.date ?? bangkokDateString(),
        projectId: data.projectId,
        poId: data.poId,
        vendorId: vendor.id,
        payeeName: vendor.name,
        category: data.category,
        installmentNo: data.installmentNo,
        totalAmount: totals.total.toFixed(2),
        retentionPercent: data.retentionPercent.toFixed(2),
        retentionAmount: totals.retention.toFixed(2),
        whtRate: data.whtRate.toFixed(2),
        whtAmount: totals.wht.toFixed(2),
        vatAmount: totals.vat.toFixed(2),
        netAmount: totals.net.toFixed(2),
        status: 'DRAFT',
        requestedBy: actor.id,
        payMethod: data.payMethod,
        payBank: data.payBank,
        notes: data.notes,
      })
      .returning();
    await tx.insert(prvItems).values(
      data.items.map((it, i) => ({
        prvId: prv.id,
        description: it.description,
        documentNo: it.documentNo,
        poNumber: it.poNumber,
        quantity: it.quantity.toFixed(3),
        unit: it.unit || 'งาน',
        unitPrice: it.unitPrice.toFixed(2),
        amount: totals.lineAmounts[i].toFixed(2),
        progressPercent: it.progressPercent.toFixed(2),
        taskId: it.taskId,
      })),
    );
    await logActivity(tx, { entityType: 'PRV', entityId: prv.id, action: 'CREATE', userId: actor.id, actor });
    return prv;
  });
}

/**
 * Changes a claim while it is a draft or was sent back: the same fields it was opened with, its lines
 * replaced and the totals worked out again. The number and the person asking stay. Whoever may send it
 * may change it; moving it to another project needs the right to open claims there.
 */
export async function updatePrv(db: Db, actor: SessionUser, id: string, input: CreatePrvInput) {
  if (!z.string().uuid().safeParse(id).success) throw new DomainError('NOT_FOUND', 'ไม่พบใบขอเบิก', 404);
  const data = parse(createSchema, input);
  const totals = computePrvTotals(data.items, data);
  if (totals.total.lte(0)) throw new DomainError('INVALID_PRV', 'ยอดขอเบิกต้องมากกว่า 0');

  return db.transaction(async (tx) => {
    const [prv] = await tx.select().from(prvs).where(eq(prvs.id, id)).for('update');
    if (!prv) throw new DomainError('NOT_FOUND', 'ไม่พบใบขอเบิก', 404);
    if (prv.status !== 'DRAFT' && prv.status !== 'REJECTED') {
      throw new DomainError('INVALID_STATE', 'แก้ไขใบขอเบิกได้เฉพาะใบร่างหรือใบที่ถูกตีกลับ', 409);
    }
    if (prv.requestedBy !== actor.id) assertCan(actor, 'prv.create', { projectId: prv.projectId });
    if (data.projectId !== prv.projectId) assertCan(actor, 'prv.create', { projectId: data.projectId });

    const [project] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, data.projectId)).limit(1);
    if (!project) throw new DomainError('NOT_FOUND', 'ไม่พบโครงการ', 404);
    const [vendor] = await tx.select({ id: vendors.id, name: vendors.name }).from(vendors).where(eq(vendors.id, data.vendorId)).limit(1);
    if (!vendor) throw new DomainError('NOT_FOUND', 'ไม่พบผู้รับเงินที่เลือก', 404);
    // A claim opened from a PO stays on that PO
    const poId = prv.poId ?? data.poId;
    if (data.category === 'CONTRACTOR_PROGRESS' && !poId) throw new DomainError('PO_REQUIRED', CONTRACTOR_NEEDS_PO);
    if (poId) await checkPoClaim(tx, { ...data, poId }, totals.total.plus(totals.vat), prv.id);
    await checkTasksInProject(tx, data.projectId, data.items);

    const [updated] = await tx
      .update(prvs)
      .set({
        date: data.date ?? prv.date,
        projectId: data.projectId,
        poId,
        vendorId: vendor.id,
        payeeName: vendor.name,
        category: data.category,
        installmentNo: data.installmentNo,
        totalAmount: totals.total.toFixed(2),
        retentionPercent: data.retentionPercent.toFixed(2),
        retentionAmount: totals.retention.toFixed(2),
        whtRate: data.whtRate.toFixed(2),
        whtAmount: totals.wht.toFixed(2),
        vatAmount: totals.vat.toFixed(2),
        netAmount: totals.net.toFixed(2),
        payMethod: data.payMethod,
        payBank: data.payBank,
        notes: data.notes,
        updatedAt: new Date(),
      })
      .where(eq(prvs.id, id))
      .returning();
    await tx.delete(prvItems).where(eq(prvItems.prvId, id));
    await tx.insert(prvItems).values(
      data.items.map((it, i) => ({
        prvId: id,
        description: it.description,
        documentNo: it.documentNo,
        poNumber: it.poNumber,
        quantity: it.quantity.toFixed(3),
        unit: it.unit || 'งาน',
        unitPrice: it.unitPrice.toFixed(2),
        amount: totals.lineAmounts[i].toFixed(2),
        progressPercent: it.progressPercent.toFixed(2),
        taskId: it.taskId,
      })),
    );
    await logActivity(tx, {
      entityType: 'PRV',
      entityId: id,
      action: 'UPDATE',
      userId: actor.id, actor,
      note: `${prv.netAmount} → ${totals.net.toFixed(2)} บาท`,
    });
    return updated!;
  });
}

export type PrvTransition = 'submit' | 'verify' | 'review' | 'approve' | 'reject';

const TRANSITIONS: Record<PrvTransition, { from: PrvStatus[]; to: PrvStatus }> = {
  submit: { from: ['DRAFT', 'REJECTED'], to: 'SUBMITTED' },
  verify: { from: ['SUBMITTED'], to: 'PM_VERIFIED' },
  review: { from: ['PM_VERIFIED'], to: 'PURCHASING_REVIEWED' },
  approve: { from: ['PM_VERIFIED', 'PURCHASING_REVIEWED'], to: 'APPROVED' },
  reject: { from: ['SUBMITTED', 'PM_VERIFIED', 'PURCHASING_REVIEWED'], to: 'REJECTED' },
};

/**
 * Who acts next on a claim at this status. A claim on a PO goes PM → purchasing → owner;
 * any other claim goes PM → owner.
 */
export function prvNextStep(prv: { status: PrvStatus; poId: string | null }): 'verify' | 'review' | 'approve' | null {
  if (prv.status === 'SUBMITTED') return 'verify';
  if (prv.status === 'PM_VERIFIED') return prv.poId ? 'review' : 'approve';
  if (prv.status === 'PURCHASING_REVIEWED') return 'approve';
  return null;
}
/**
 * Who may act on a claim they opened themselves: the project's PM for the PM check (otherwise it would
 * wait for a check nobody else on the project can give), and the owner for any step (user's call,
 * 2026-12-01). Everyone else needs another person.
 */
export function canActOnOwnClaim(actor: SessionUser, prv: { projectId: string }, step: ReturnType<typeof prvNextStep>): boolean {
  if (!step) return false;
  if (actor.roles.includes('OWNER')) return true;
  return step === 'verify' && actor.roles.includes('PM') && can(actor, 'prv.verify', { projectId: prv.projectId });
}
const STEP_POLICY = { verify: 'prv.verify', review: 'prv.review', approve: 'prv.approve' } as const;

/**
 * DRAFT → SUBMITTED (requester) → PM_VERIFIED (project PM / owner) → APPROVED (owner).
 * A claim on a PO has one more check: PM_VERIFIED → PURCHASING_REVIEWED (purchasing) → APPROVED.
 * Either reviewer may reject with a reason; the requester can resubmit. Nobody approves their
 * own request. Approval creates a payable so finance pays it through a PV like any other bill.
 */
export async function transitionPrv(db: Db, actor: SessionUser, id: string, action: PrvTransition, noteInput = '') {
  if (!z.string().uuid().safeParse(id).success) throw new DomainError('NOT_FOUND', 'ไม่พบใบขอเบิก', 404);
  const note = noteInput.trim().slice(0, 1000);
  if (action === 'reject' && !note) throw new DomainError('REASON_REQUIRED', 'กรุณาระบุเหตุผลที่ไม่อนุมัติ');

  return db.transaction(async (tx) => {
    const [prv] = await tx.select().from(prvs).where(eq(prvs.id, id)).for('update');
    if (!prv) throw new DomainError('NOT_FOUND', 'ไม่พบใบขอเบิก', 404);
    const rule = TRANSITIONS[action];
    const step = prvNextStep(prv);
    if (!rule.from.includes(prv.status) || (action !== 'submit' && action !== 'reject' && action !== step)) {
      throw new DomainError('INVALID_STATE', 'สถานะเอกสารเปลี่ยนไปแล้ว กรุณาโหลดหน้าใหม่', 409);
    }

    if (action === 'submit') {
      if (prv.requestedBy !== actor.id) assertCan(actor, 'prv.create', { projectId: prv.projectId });
    } else {
      if (prv.requestedBy === actor.id && !canActOnOwnClaim(actor, prv, step)) throw new DomainError('SELF_APPROVAL', 'ตรวจ/อนุมัติใบขอเบิกของตนเองไม่ได้', 403);
      // Whoever may take the next step may also send it back
      assertCan(actor, STEP_POLICY[step!], { projectId: prv.projectId });
    }

    const now = new Date();
    await tx
      .update(prvs)
      .set({
        status: rule.to,
        updatedAt: now,
        ...(action === 'verify' ? { verifiedBy: actor.id, verifiedAt: now } : {}),
        ...(action === 'approve' ? { approvedBy: actor.id, approvedAt: now } : {}),
        ...(action === 'submit' ? { verifiedBy: null, verifiedAt: null } : {}),
      })
      .where(eq(prvs.id, id));

    if (action === 'approve') {
      if (!prv.vendorId) {
        throw new DomainError('INVALID_PRV', 'ใบขอเบิกนี้ไม่มีผู้รับเงินในระบบ จึงตั้งหนี้ไม่ได้ กรุณาเปิดใบใหม่โดยเลือกผู้รับเหมา/ผู้ขาย');
      }
      const totals = {
        beforeVat: Number(prv.totalAmount) - Number(prv.retentionAmount),
        vat: Number(prv.vatAmount),
      };
      let sourceType: 'CONTRACTOR_CLAIM' | 'EXPENSE' | 'PREPAID_REQUEST' | 'INSTALLMENT' =
        prv.category === 'CONTRACTOR_PROGRESS' ? 'CONTRACTOR_CLAIM' : 'EXPENSE';
      let installmentId: string | null = null;
      if (prv.poId) {
        const po = await lockPo(tx, prv.poId);
        if (!(PAYABLE_PO_STATUSES as readonly string[]).includes(po.status)) {
          throw new DomainError('INVALID_STATUS', `${po.number} ถูกยกเลิกแล้ว จึงอนุมัติจ่ายไม่ได้`, 409);
        }
        // A deposit or an installment of a purchase is booked against the vendor's bill later, as before
        if (po.paymentType === 'PREPAID') sourceType = 'PREPAID_REQUEST';
        if (po.paymentType === 'INSTALLMENT' && prv.installmentNo) {
          const [inst] = await tx
            .select({ id: poInstallments.id, status: poInstallments.status })
            .from(poInstallments)
            .where(and(eq(poInstallments.poId, po.id), eq(poInstallments.seq, prv.installmentNo)))
            .limit(1);
          if (inst && inst.status === 'PENDING') {
            installmentId = inst.id;
            sourceType = 'INSTALLMENT';
            await tx.update(poInstallments).set({ status: 'REQUESTED', updatedAt: now }).where(eq(poInstallments.id, inst.id));
          }
        }
      }
      await tx.insert(payables).values({
        sourceType,
        poId: prv.poId,
        prvId: prv.id,
        installmentId,
        projectId: prv.projectId,
        vendorId: prv.vendorId,
        beforeVat: totals.beforeVat.toFixed(2),
        vat: totals.vat.toFixed(2),
        gross: (totals.beforeVat + totals.vat).toFixed(2),
        dueDate: bangkokDateString(),
        requestedBy: prv.requestedBy,
        note: `${prv.prvNumber}${prv.whtRate !== '0.00' ? ` · หัก ณ ที่จ่าย ${Number(prv.whtRate)}%` : ''}`,
      });
    }

    await logActivity(tx, { entityType: 'PRV', entityId: id, action: action.toUpperCase(), userId: actor.id, actor, note: note || undefined });
    const href = `/prv/${id}`;
    if (action === 'submit') {
      const pms = await tx
        .select({ id: projectMembers.userId })
        .from(projectMembers)
        .innerJoin(userRoles, and(eq(userRoles.userId, projectMembers.userId), eq(userRoles.role, 'PM')))
        .where(eq(projectMembers.projectId, prv.projectId));
      await notify(tx, [...pms.map((p) => p.id), ...(await usersWithRole(tx, ['GENERAL_MANAGER', 'OWNER']))].filter((u) => u !== actor.id), {
        title: `${prv.prvNumber} รอตรวจรับรองผลงาน`,
        href,
        category: 'FINANCE',
        projectId: prv.projectId,
      });
    } else if (action === 'verify' && prv.poId) {
      await notify(tx, (await usersWithRole(tx, ['PURCHASING', 'PURCHASING_HEAD'])).filter((u) => u !== actor.id), {
        title: `${prv.prvNumber} รอจัดซื้อตรวจกับ PO`,
        href,
        category: 'FINANCE',
        projectId: prv.projectId,
      });
    } else if (action === 'verify' || action === 'review') {
      await notify(tx, (await usersWithRole(tx, ['OWNER'])).filter((u) => u !== actor.id), {
        title: `${prv.prvNumber} รออนุมัติจ่าย`,
        href,
        category: 'FINANCE',
        projectId: prv.projectId,
      });
    } else {
      const finance = action === 'approve' ? await usersWithRole(tx, ['FINANCE']) : [];
      await notify(tx, [prv.requestedBy, ...finance], {
        title: `${prv.prvNumber} ${action === 'approve' ? 'อนุมัติแล้ว รอทำจ่าย' : 'ไม่อนุมัติ'}`,
        href,
        category: 'FINANCE',
        projectId: prv.projectId,
      });
    }
    return rule.to;
  });
}

/**
 * Removes a claim for good. Once approved it has a payable, linked only by the number in its note: an open one is
 * cancelled rather than removed, because a cancelled PV may still list it. Money already on a PV or paid stays on
 * record, so the claim stays too. The activity log keeps who removed what.
 */
export async function deletePrv(db: Db, actor: SessionUser, id: string): Promise<void> {
  assertCan(actor, 'prv.delete');
  if (!z.string().uuid().safeParse(id).success) throw new DomainError('NOT_FOUND', 'ไม่พบใบขอเบิก', 404);

  await db.transaction(async (tx) => {
    const [prv] = await tx.select().from(prvs).where(eq(prvs.id, id)).for('update');
    if (!prv) throw new DomainError('NOT_FOUND', 'ไม่พบใบขอเบิก อาจถูกลบไปแล้ว', 404);
    if (prv.status === 'PV_CREATED') throw new DomainError('PRV_IN_USE', `${prv.prvNumber} ออก PV แล้ว จึงลบไม่ได้`, 409);

    const [payable] = await tx
      .select({ id: payables.id, status: payables.status, installmentId: payables.installmentId })
      .from(payables)
      .where(
        and(
          eq(payables.projectId, prv.projectId),
          ne(payables.status, 'CANCELLED'),
          or(eq(payables.prvId, prv.id), eq(payables.note, prv.prvNumber), like(payables.note, `${prv.prvNumber} ·%`)),
        ),
      )
      .for('update');
    if (payable?.status === 'PAID') throw new DomainError('PRV_IN_USE', `${prv.prvNumber} จ่ายเงินแล้ว จึงลบไม่ได้`, 409);
    if (payable?.status === 'IN_PV') throw new DomainError('PRV_IN_USE', `${prv.prvNumber} อยู่ในใบสำคัญจ่ายแล้ว กรุณายกเลิกใบสำคัญจ่ายก่อน`, 409);
    if (payable) await tx.update(payables).set({ status: 'CANCELLED', updatedAt: new Date() }).where(eq(payables.id, payable.id));
    if (payable?.installmentId) {
      await tx
        .update(poInstallments)
        .set({ status: 'PENDING', updatedAt: new Date() })
        .where(and(eq(poInstallments.id, payable.installmentId), eq(poInstallments.status, 'REQUESTED')));
    }
    // Cancelled debts stay on record; they just stop pointing at the claim being removed
    await tx.update(payables).set({ prvId: null }).where(eq(payables.prvId, id));

    const files = await tx.select({ url: attachments.url }).from(attachments).where(and(eq(attachments.entityType, 'PRV'), eq(attachments.entityId, id)));
    await tx.delete(attachments).where(and(eq(attachments.entityType, 'PRV'), eq(attachments.entityId, id)));
    await tx.delete(comments).where(and(eq(comments.entityType, 'PRV'), eq(comments.entityId, id)));
    for (const file of files) await removeStoredFile(tx, file.url);

    await tx.delete(prvs).where(eq(prvs.id, id));
    await logActivity(tx, { entityType: 'PRV', entityId: id, action: 'DELETE', userId: actor.id, actor, note: `${prv.prvNumber} ${prv.payeeName} ${prv.netAmount} บาท`, data: deletedNumbersData([prv.prvNumber]) });
  });
}

function visibleProjectFilter(actor: SessionUser) {
  if (!isSiteScopedOnly(actor)) return undefined;
  return actor.projectIds.length ? inArray(prvs.projectId, actor.projectIds) : sql`false`;
}

export async function getPrvs(db: Db, actor: SessionUser, filters: { projectId?: string } = {}) {
  const rows = await db
    .select({
      prv: prvs,
      projectName: projects.name,
      requestedByName: users.name,
    })
    .from(prvs)
    .innerJoin(projects, eq(projects.id, prvs.projectId))
    .innerJoin(users, eq(users.id, prvs.requestedBy))
    .where(and(visibleProjectFilter(actor), filters.projectId ? eq(prvs.projectId, filters.projectId) : undefined))
    .orderBy(desc(prvs.createdAt));
  return rows.map((r) => ({ ...r.prv, projectName: r.projectName, requestedByName: r.requestedByName }));
}

export async function getPrvById(db: Db, actor: SessionUser, id: string) {
  if (!z.string().uuid().safeParse(id).success) return null;
  const [prv] = await db.select().from(prvs).where(eq(prvs.id, id)).limit(1);
  if (!prv) return null;
  assertCan(actor, 'project.view', { projectId: prv.projectId });

  const [items, [project], [vendor], [po], people, [payment]] = await Promise.all([
    db.select().from(prvItems).where(eq(prvItems.prvId, prv.id)).orderBy(prvItems.createdAt),
    db.select().from(projects).where(eq(projects.id, prv.projectId)).limit(1),
    prv.vendorId ? db.select().from(vendors).where(eq(vendors.id, prv.vendorId)).limit(1) : Promise.resolve([null]),
    prv.poId ? db.select().from(pos).where(eq(pos.id, prv.poId)).limit(1) : Promise.resolve([null]),
    db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, [prv.requestedBy, prv.verifiedBy, prv.approvedBy].filter((x): x is string => !!x))),
    // The debt approval set up, and the payment voucher paying it (the newest, if one was cancelled and redone)
    db
      .select({ payableId: payables.id, payableStatus: payables.status, pvId: pvs.id, pvNumber: pvs.number })
      .from(payables)
      .leftJoin(pvLines, eq(pvLines.payableId, payables.id))
      .leftJoin(pvs, and(eq(pvs.id, pvLines.pvId), ne(pvs.status, 'CANCELLED')))
      .where(and(eq(payables.prvId, prv.id), ne(payables.status, 'CANCELLED')))
      .orderBy(sql`${pvs.createdAt} desc nulls last`)
      .limit(1),
  ]);
  const taskIds = [...new Set(items.map((i) => i.taskId).filter((x): x is string => !!x))];
  const boardTasks = taskIds.length
    ? await withClaimed(
        db,
        await db
          .select({ id: projectTasks.id, title: projectTasks.title, parentId: projectTasks.parentId, progress: projectTasks.progress })
          .from(projectTasks)
          .where(inArray(projectTasks.id, taskIds)),
        prv.id,
      )
    : [];
  const nameOf = (uid: string | null) => (uid ? (people.find((p) => p.id === uid)?.name ?? '-') : null);
  const isRequester = prv.requestedBy === actor.id;
  return {
    ...prv,
    items,
    /** Board tasks the lines took their % from; claimedPercent counts other claims only */
    boardTasks,
    project,
    vendor,
    po,
    requestedByName: nameOf(prv.requestedBy) ?? '-',
    verifiedByName: nameOf(prv.verifiedBy),
    approvedByName: nameOf(prv.approvedBy),
    payment: payment ?? null,
    allowed: {
      submit: (prv.status === 'DRAFT' || prv.status === 'REJECTED') && (isRequester || can(actor, 'prv.create', { projectId: prv.projectId })),
      // The same people, at the same stage, as sending it
      edit: (prv.status === 'DRAFT' || prv.status === 'REJECTED') && (isRequester || can(actor, 'prv.create', { projectId: prv.projectId })),
      verify: prvNextStep(prv) === 'verify' && (!isRequester || canActOnOwnClaim(actor, prv, 'verify')) && can(actor, 'prv.verify', { projectId: prv.projectId }),
      review: prvNextStep(prv) === 'review' && (!isRequester || canActOnOwnClaim(actor, prv, 'review')) && can(actor, 'prv.review', { projectId: prv.projectId }),
      approve: prvNextStep(prv) === 'approve' && (!isRequester || canActOnOwnClaim(actor, prv, 'approve')) && can(actor, 'prv.approve', { projectId: prv.projectId }),
      // Older claims have no linked debt recorded; they keep the button as before
      pay: prv.status === 'APPROVED' && (!payment || payment.payableStatus === 'OPEN') && can(actor, 'pv.manage'),
    },
  };
}

/** Settlement status of the payable an approved PRV created (matched by its note). */
export async function prvPayableStatus(db: Db, prvNumber: string) {
  const [row] = await db
    .select({ status: payables.status })
    .from(payables)
    .where(and(sql`${payables.note} like ${`${prvNumber}%`}`, inArray(payables.sourceType, ['CONTRACTOR_CLAIM', 'EXPENSE'])))
    .limit(1);
  return row?.status ?? null;
}
