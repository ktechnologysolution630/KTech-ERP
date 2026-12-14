/**
 * ป้ายสถานะแยกตามฝ่าย: every list badge says which department the work is waiting on and what it has to
 * do ("รอจัดซื้อเปิด PO"), coloured by that department. The stage is worked out from the data already
 * stored, so old documents show the new badge without any change to them.
 */
import { type Role } from '@/db/schema/core';

export const DEPTS = ['SITE', 'PM', 'PURCHASING', 'PURCHASING_HEAD', 'OWNER', 'FINANCE', 'EXTERNAL', 'DONE'] as const;
export type Dept = (typeof DEPTS)[number];

export const DEPT_META: Record<Dept, { label: string; filterLabel: string; color: string; dot: string }> = {
  SITE: { label: 'หน้างาน', filterLabel: 'รอหน้างาน', color: 'bg-sky-50 text-sky-800 border-sky-300', dot: 'bg-sky-500' },
  PM: { label: 'PM', filterLabel: 'รอ PM', color: 'bg-violet-50 text-violet-800 border-violet-300', dot: 'bg-violet-500' },
  PURCHASING: { label: 'จัดซื้อ', filterLabel: 'รอจัดซื้อ', color: 'bg-yellow-50 text-yellow-800 border-yellow-300', dot: 'bg-yellow-500' },
  PURCHASING_HEAD: {
    label: 'หัวหน้าจัดซื้อ / GM',
    filterLabel: 'รอหัวหน้าจัดซื้อ / GM',
    color: 'bg-orange-50 text-orange-800 border-orange-300',
    dot: 'bg-orange-500',
  },
  OWNER: { label: 'เจ้าของ', filterLabel: 'รอเจ้าของ', color: 'bg-rose-50 text-rose-800 border-rose-300', dot: 'bg-rose-500' },
  FINANCE: { label: 'การเงิน / บัญชี', filterLabel: 'รอการเงิน', color: 'bg-blue-50 text-blue-800 border-blue-300', dot: 'bg-blue-600' },
  EXTERNAL: {
    label: 'ภายนอก (ผู้ขาย / ลูกค้า / รอวัน)',
    filterLabel: 'รอภายนอก',
    color: 'bg-slate-100 text-slate-700 border-slate-300',
    dot: 'bg-slate-400',
  },
  DONE: { label: 'จบแล้ว', filterLabel: 'จบแล้ว', color: 'bg-emerald-50 text-emerald-800 border-emerald-300', dot: 'bg-emerald-500' },
};

/** Tone overrides the department colour: returned work and overdue money show red, cancelled grey */
export type StageTone = 'normal' | 'alert' | 'muted';

export interface DeptStage {
  dept: Dept;
  label: string;
  tone?: StageTone;
  /** Position in the flow, smaller = earlier; a document with several parts shows its earliest one */
  rank: number;
}

export const ALERT_COLOR = 'bg-red-50 text-red-700 border-red-300';
export const MUTED_COLOR = 'bg-slate-200 text-slate-600 border-slate-300';

export function stageColor(s: DeptStage): string {
  if (s.tone === 'alert') return ALERT_COLOR;
  if (s.tone === 'muted') return MUTED_COLOR;
  return DEPT_META[s.dept].color;
}

const st = (dept: Dept, label: string, rank: number, tone?: StageTone): DeptStage => ({ dept, label, rank, ...(tone ? { tone } : {}) });

export const DONE_STAGE = st('DONE', 'จบแล้ว', 1000);
const cancelled = (label = 'ยกเลิก') => st('DONE', label, 1001, 'muted');

/** The departments a user works in, most specific first; admin sees no default */
export function deptsOfRoles(roles: readonly Role[]): Dept[] {
  const out: Dept[] = [];
  const add = (d: Dept) => {
    if (!out.includes(d)) out.push(d);
  };
  for (const r of roles) {
    if (r === 'OWNER') add('OWNER');
    else if (r === 'FINANCE') add('FINANCE');
    else if (r === 'PURCHASING_HEAD' || r === 'GENERAL_MANAGER') add('PURCHASING_HEAD');
    else if (r === 'PURCHASING') add('PURCHASING');
    else if (r === 'PM') add('PM');
    else if (r === 'FOREMAN' || r === 'ENGINEER' || r === 'ARCHITECT' || r === 'PROJECT_CLERK') add('SITE');
  }
  return out;
}

/** The filter a list opens on: the user's first department that has something waiting, else everything */
export function defaultDeptFilter(roles: readonly Role[], present: Iterable<Dept>): Dept | 'ALL' {
  const have = new Set(present);
  return deptsOfRoles(roles).find((d) => have.has(d)) ?? 'ALL';
}

/** The earliest stage among several (e.g. a PR's POs); ties keep the first */
export function slowest(stages: DeptStage[]): DeptStage | null {
  let best: DeptStage | null = null;
  for (const s of stages) if (!best || s.rank < best.rank) best = s;
  return best;
}

const thaiShortDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d}/${m}/${(y + 543) % 100}`;
};

function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86_400_000);
}

// ---------------------------------------------------------------- PV

export interface PvStageInput {
  status: 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'PAID' | 'CANCELLED';
  chequeStatus?: string | null;
  /** Tax withheld but no active 50 ทวิ yet */
  whtCertMissing?: boolean;
}

export function pvStage(p: PvStageInput): DeptStage {
  switch (p.status) {
    case 'DRAFT':
      return st('FINANCE', 'ร่าง (การเงิน)', 40);
    case 'PENDING_APPROVAL':
      return st('OWNER', 'รอเจ้าของอนุมัติจ่าย', 41);
    case 'APPROVED':
      return st('FINANCE', 'รอการเงินโอนเงิน', 42);
    case 'REJECTED':
      return st('FINANCE', 'ตีกลับ ให้การเงินแก้', 39, 'alert');
    case 'CANCELLED':
      return cancelled();
    case 'PAID':
      if (p.chequeStatus === 'ISSUED' || p.chequeStatus === 'COLLECTED') return st('EXTERNAL', 'รอเช็คขึ้นเงิน', 43);
      if (p.whtCertMissing) return st('FINANCE', 'จ่ายแล้ว รอออก 50 ทวิ', 44);
      return st('DONE', 'จ่ายแล้ว', 1000);
  }
}

// ---------------------------------------------------------------- PRV

export interface PrvStageInput {
  status: 'DRAFT' | 'SUBMITTED' | 'PM_VERIFIED' | 'PURCHASING_REVIEWED' | 'APPROVED' | 'PV_CREATED' | 'REJECTED';
  /** A claim on a PO goes to purchasing after the PM */
  hasPo: boolean;
  /** The PV that pays it, once made */
  pv?: PvStageInput | null;
}

export function prvStage(p: PrvStageInput): DeptStage {
  switch (p.status) {
    case 'DRAFT':
      return st('SITE', 'ร่าง ยังไม่ส่งขอเบิก', 30);
    case 'SUBMITTED':
      return st('PM', 'รอ PM ตรวจ', 31);
    case 'PM_VERIFIED':
      return p.hasPo ? st('PURCHASING', 'รอจัดซื้อตรวจกับ PO', 32) : st('OWNER', 'รอเจ้าของอนุมัติ', 33);
    case 'PURCHASING_REVIEWED':
      return st('OWNER', 'รอเจ้าของอนุมัติ', 33);
    case 'APPROVED':
      return st('FINANCE', 'รอการเงินทำจ่าย (PV)', 38);
    case 'REJECTED':
      return st('SITE', 'ตีกลับ ให้ผู้ขอแก้', 29, 'alert');
    case 'PV_CREATED':
      return p.pv ? pvStage(p.pv) : st('FINANCE', 'รอการเงินโอนเงิน', 42);
  }
}

// ---------------------------------------------------------------- Payable (ใบ AP / รายการรอทำจ่าย)

export interface PayableStageInput {
  status: 'OPEN' | 'IN_PV' | 'PAID' | 'CANCELLED';
  dueDate: string;
  today: string;
  pv?: PvStageInput | null;
}

export function payableStage(p: PayableStageInput): DeptStage {
  if (p.status === 'CANCELLED') return cancelled();
  if (p.status === 'PAID') return DONE_STAGE;
  if (p.status === 'IN_PV') return p.pv ? pvStage(p.pv) : st('OWNER', 'รอเจ้าของอนุมัติจ่าย', 41);
  if (p.dueDate > p.today) return st('EXTERNAL', `รอครบกำหนดจ่าย ${thaiShortDate(p.dueDate)}`, 36);
  const late = daysBetween(p.dueDate, p.today);
  if (late > 0) return st('FINANCE', `เลยกำหนด ${late} วัน รอการเงินทำจ่าย`, 38, 'alert');
  return st('FINANCE', 'รอการเงินทำจ่าย', 38);
}

// ---------------------------------------------------------------- PO

export type PoRoute = 'GOODS_CASH' | 'GOODS_CREDIT' | 'LABOR' | 'OTHER';

export interface PoStageInput {
  status: 'DRAFT' | 'PENDING_REVIEW' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'ORDERED' | 'COMPLETED' | 'CANCELLED';
  route: PoRoute;
  /** PREPAID / INSTALLMENT pay before the goods; CREDIT (any days) after the goods and the bill */
  payFirst: boolean;
  /** An over-budget BOQ category request still waiting for the owner */
  overrunPending: boolean;
  receive: 'NONE' | 'PARTIAL' | 'FULL';
  closedShort: boolean;
  /** Paid in full (PVs marked paid cover the PO total) */
  fullyPaid: boolean;
  /** Something already paid or on the way to being paid */
  anyMoneyStarted: boolean;
  /** Bills recorded (payables) cover the PO total */
  billsCoverTotal: boolean;
  /** Paid ahead: the vendor's tax invoices / receipts recorded cover what was paid (missing = true) */
  taxInvoicesCoverPaid?: boolean;
  /** Money documents in flight, each with its own stage */
  inFlight: DeptStage[];
  /** Installments not claimed yet: "งวด 2/4" */
  nextInstallment?: { index: number; count: number } | null;
}

export function poStage(p: PoStageInput): DeptStage {
  switch (p.status) {
    case 'DRAFT':
      return st('PURCHASING', 'ร่าง (จัดซื้อ)', 11);
    case 'PENDING_REVIEW':
      return st('PURCHASING_HEAD', 'รอหัวหน้าจัดซื้อตรวจ', 12);
    case 'PENDING_APPROVAL':
      // The owner approves every PO once the purchasing head has checked it
      return p.overrunPending
        ? st('OWNER', 'รอเจ้าของอนุมัติ (เกินงบหมวด)', 14)
        : st('OWNER', 'รอเจ้าของอนุมัติ', 13);
    case 'REJECTED':
      return st('PURCHASING', 'ตีกลับ ให้จัดซื้อแก้', 10, 'alert');
    case 'CANCELLED':
      return cancelled();
  }

  const received = p.receive === 'FULL' || p.closedShort;
  const flying = slowest(p.inFlight);

  if (p.route === 'LABOR') {
    if (flying) return flying;
    if (p.fullyPaid) return DONE_STAGE;
    if (p.nextInstallment) {
      return st('SITE', `รอหน้างานขอเบิกงวด ${p.nextInstallment.index}/${p.nextInstallment.count}`, 22);
    }
    return st('SITE', 'รอหน้างานขอเบิก (PRV)', 22);
  }

  // Paid ahead (cash/prepaid/installment goods, or a prepaid PO without a PR): money first, then goods
  const payAhead = p.payFirst && p.route !== 'GOODS_CREDIT';
  if (payAhead) {
    if (flying) return flying;
    if (!p.fullyPaid) return st('FINANCE', 'รอการเงินทำจ่าย', 38);
    if (!received) {
      return p.receive === 'PARTIAL'
        ? st('SITE', 'จ่ายแล้ว รับของบางส่วน', 21)
        : st('EXTERNAL', 'จ่ายแล้ว รอผู้ขายส่งของ', 20);
    }
    // Cash: the tax invoice / receipt that came with the goods still has to be recorded
    if (p.taxInvoicesCoverPaid === false) return st('FINANCE', 'จ่ายแล้ว รอบันทึกใบกำกับภาษี', 36);
    return DONE_STAGE;
  }

  // Credit: goods, then the bill, then the due date, then the PV
  if (!received) {
    if (flying) return flying;
    return p.receive === 'PARTIAL' ? st('SITE', 'รับของบางส่วน', 21) : st('EXTERNAL', 'รอผู้ขายส่งของ', 20);
  }
  if (flying) return flying;
  if (p.fullyPaid) return DONE_STAGE;
  if (!p.billsCoverTotal) return st('FINANCE', 'รอการเงินบันทึกวางบิล (ใบ AP)', 35);
  return st('FINANCE', 'รอการเงินทำจ่าย', 38);
}

// ---------------------------------------------------------------- PR

export interface PrStageInput {
  status: 'DRAFT' | 'SUBMITTED' | 'OWNER_REVIEW' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'CLOSED';
  /** Some requested lines have no live PO yet */
  linesWithoutPo: boolean;
  /** Stages of the live (not cancelled / rejected) POs made from it */
  poStages: DeptStage[];
}

export function prStage(p: PrStageInput): DeptStage {
  switch (p.status) {
    case 'DRAFT':
      return st('SITE', 'ร่าง ยังไม่ส่ง', 1);
    case 'SUBMITTED':
      return st('PM', 'รอ PM อนุมัติ', 2);
    case 'OWNER_REVIEW':
      return st('OWNER', 'รอเจ้าของอนุมัติ (นอก/เกิน BOQ)', 3);
    case 'REJECTED':
      return st('SITE', 'ตีกลับ ให้ผู้ขอแก้', 0, 'alert');
    case 'CANCELLED':
      return cancelled();
    case 'CLOSED':
      return st('DONE', 'ปิดใบขอซื้อแล้ว', 1000);
  }
  if (p.linesWithoutPo) return st('PURCHASING', 'รอจัดซื้อเปิด PO', 9);
  const open = p.poStages.filter((s) => s.rank < 1000);
  const first = slowest(open);
  if (!first) return DONE_STAGE;
  const same = open.filter((s) => s.label === first.label).length;
  return p.poStages.length > 1 ? { ...first, label: `${first.label} (${same}/${p.poStages.length} PO)` } : first;
}

// ---------------------------------------------------------------- simple documents

/** Stock count adjustments: the purchasing head (or GM/owner) approves */
export function stockAdjustStage(status: 'PENDING' | 'PENDING_OWNER' | 'APPROVED' | 'REJECTED'): DeptStage {
  if (status === 'PENDING') return st('PURCHASING_HEAD', 'รอหัวหน้าจัดซื้ออนุมัติปรับยอด', 12);
  // Whatever the purchasing head approves, the owner approves too
  if (status === 'PENDING_OWNER') return st('OWNER', 'รอเจ้าของอนุมัติปรับยอด', 13);
  if (status === 'APPROVED') return st('DONE', 'ปรับยอดแล้ว', 1000);
  return st('DONE', 'ไม่อนุมัติ', 1001, 'muted');
}

/** A stock receipt's accounting side */
export function stockReceiveStage(accountingStatus: 'PENDING' | 'AWAITING_TAX_INVOICE' | 'POSTED'): DeptStage {
  if (accountingStatus === 'AWAITING_TAX_INVOICE') return st('EXTERNAL', 'รอผู้ขายส่งใบกำกับภาษี', 34);
  if (accountingStatus === 'PENDING') return st('FINANCE', 'รอบัญชีลงบัญชี', 35);
  return st('DONE', 'ลงบัญชีแล้ว', 1000);
}

export function advanceStage(
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'PAID' | 'PARTIALLY_CLEARED' | 'CLEARED' | 'CANCELLED',
): DeptStage {
  switch (status) {
    case 'PENDING':
      return st('OWNER', 'รอผู้บริหารอนุมัติ', 3);
    case 'APPROVED':
      return st('FINANCE', 'รอการเงินจ่ายเงินทดรอง', 38);
    case 'PAID':
      return st('SITE', 'รอผู้ขอเคลียร์ใบเสร็จ', 50);
    case 'PARTIALLY_CLEARED':
      return st('SITE', 'เคลียร์บางส่วน รอผู้ขอส่งที่เหลือ', 50);
    case 'CLEARED':
      return st('DONE', 'เคลียร์ครบ', 1000);
    case 'REJECTED':
      return st('DONE', 'ไม่อนุมัติ', 1001, 'muted');
    case 'CANCELLED':
      return cancelled();
  }
}

export function receiptSubstituteStage(status: 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'): DeptStage {
  switch (status) {
    case 'DRAFT':
      return st('SITE', 'ร่าง ยังไม่ส่ง', 1);
    case 'PENDING':
      return st('FINANCE', 'รอการเงินรับรอง', 38);
    case 'APPROVED':
      return st('DONE', 'รับรองแล้ว', 1000);
    case 'REJECTED':
      return st('SITE', 'ตีกลับ ให้ผู้ขอแก้', 0, 'alert');
    case 'CANCELLED':
      return cancelled();
  }
}

export function pettyCashClaimStage(status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'PAID' | 'CANCELLED'): DeptStage {
  switch (status) {
    case 'PENDING':
      return st('OWNER', 'รอผู้บริหารอนุมัติ', 3);
    case 'APPROVED':
      return st('FINANCE', 'รอการเงินจ่ายคืนเข้ากองทุน', 38);
    case 'PAID':
      return st('DONE', 'จ่ายคืนแล้ว', 1000);
    case 'REJECTED':
      return st('DONE', 'ไม่อนุมัติ', 1001, 'muted');
    case 'CANCELLED':
      return cancelled();
  }
}

export function taskStage(status: 'TODO' | 'IN_PROGRESS' | 'IN_REVIEW' | 'PENDING_APPROVAL' | 'DONE' | 'REJECTED'): DeptStage {
  switch (status) {
    case 'TODO':
      return st('SITE', 'รอหน้างานเริ่ม', 20);
    case 'IN_PROGRESS':
      return st('SITE', 'หน้างานกำลังทำ', 21);
    case 'IN_REVIEW':
      return st('PM', 'รอ PM ตรวจงาน', 22);
    case 'PENDING_APPROVAL':
      return st('OWNER', 'รอผู้บริหารอนุมัติงาน', 23);
    case 'DONE':
      return st('DONE', 'เสร็จแล้ว', 1000);
    case 'REJECTED':
      return st('SITE', 'ตีกลับ ให้หน้างานแก้', 19, 'alert');
  }
}

export function dailyReportStage(status: 'DRAFT' | 'SUBMITTED'): DeptStage {
  return status === 'DRAFT' ? st('SITE', 'ร่าง ยังไม่ส่ง', 1) : st('DONE', 'ส่งถึง PM แล้ว', 1000);
}

export function milestoneStage(kind: 'PAY' | 'RECEIVE', status: 'PLANNED' | 'CLAIMED' | 'APPROVED' | 'PAID' | 'CANCELLED'): DeptStage {
  if (status === 'CANCELLED') return cancelled();
  if (kind === 'PAY') {
    if (status === 'PLANNED') return st('SITE', 'รอหน้างานส่งเบิกงวด', 22);
    if (status === 'CLAIMED') return st('OWNER', 'รอผู้บริหารอนุมัติงวด', 33);
    if (status === 'APPROVED') return st('FINANCE', 'รอการเงินทำจ่าย', 38);
    return st('DONE', 'จ่ายแล้ว', 1000);
  }
  if (status === 'PLANNED') return st('PM', 'รอ PM ส่งเบิกงวด', 22);
  if (status === 'CLAIMED') return st('EXTERNAL', 'รอลูกค้าอนุมัติงวด', 33);
  if (status === 'APPROVED') return st('FINANCE', 'รอการเงินวางบิล', 35);
  return st('DONE', 'รับเงินแล้ว', 1000);
}

export function voStage(status: 'DRAFT' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'): DeptStage {
  switch (status) {
    case 'DRAFT':
      return st('PM', 'ร่าง (PM)', 1);
    case 'PENDING':
      return st('OWNER', 'รอเจ้าของอนุมัติ VO', 3);
    case 'APPROVED':
      return st('DONE', 'อนุมัติแล้ว', 1000);
    case 'REJECTED':
      return st('PM', 'ตีกลับ ให้ PM แก้', 0, 'alert');
    case 'CANCELLED':
      return cancelled();
  }
}

export function ownerRequestStage(status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'): DeptStage {
  if (status === 'PENDING') return st('OWNER', 'รอเจ้าของอนุมัติ', 3);
  if (status === 'APPROVED') return st('DONE', 'อนุมัติแล้ว', 1000);
  if (status === 'REJECTED') return st('DONE', 'ไม่อนุมัติ', 1001, 'muted');
  return cancelled();
}

export function tripStage(status: 'REQUESTED' | 'OWNER_REVIEW' | 'APPROVED' | 'REJECTED' | 'IN_USE' | 'RETURNED' | 'CANCELLED'): DeptStage {
  switch (status) {
    case 'REQUESTED':
      return st('PURCHASING_HEAD', 'รอหัวหน้าจัดซื้อ / GM อนุมัติรถ', 12);
    case 'OWNER_REVIEW':
      return st('OWNER', 'รอเจ้าของอนุมัติรถ', 13);
    case 'APPROVED':
      return st('SITE', 'รอผู้ขอรับรถ', 20);
    case 'IN_USE':
      return st('SITE', 'กำลังใช้ รอคืนรถ', 21);
    case 'RETURNED':
      return st('DONE', 'คืนรถแล้ว', 1000);
    case 'REJECTED':
      return st('DONE', 'ไม่อนุมัติ', 1001, 'muted');
    case 'CANCELLED':
      return cancelled();
  }
}

export function handoverStage(status: 'SCHEDULED' | 'HANDED_OVER' | 'ACCEPTED'): DeptStage {
  if (status === 'SCHEDULED') return st('PM', 'รอ PM ส่งมอบงาน', 20);
  if (status === 'HANDED_OVER') return st('EXTERNAL', 'รอลูกค้าตรวจรับ', 30);
  return st('DONE', 'ลูกค้าตรวจรับแล้ว', 1000);
}

export function defectStage(status: 'OPEN' | 'IN_PROGRESS' | 'FIXED' | 'REJECTED'): DeptStage {
  if (status === 'OPEN') return st('SITE', 'รอหน้างานเข้าซ่อม', 20);
  if (status === 'IN_PROGRESS') return st('SITE', 'หน้างานกำลังซ่อม', 21);
  if (status === 'FIXED') return st('DONE', 'ซ่อมเสร็จ', 1000);
  return st('DONE', 'ไม่อยู่ในเงื่อนไขประกัน', 1001, 'muted');
}

export function arInvoiceStage(
  status: 'DRAFT' | 'ISSUED' | 'PARTIAL' | 'PAID' | 'VOID',
  dueDate: string | null,
  today: string,
): DeptStage {
  if (status === 'DRAFT') return st('FINANCE', 'ร่าง (การเงิน)', 1);
  if (status === 'VOID') return cancelled();
  if (status === 'PAID') return st('DONE', 'รับเงินครบ', 1000);
  const late = dueDate ? daysBetween(dueDate, today) : 0;
  if (late > 0) return st('FINANCE', `เลยกำหนด ${late} วัน รอการเงินทวง`, 30, 'alert');
  const due = dueDate ? ` (กำหนด ${thaiShortDate(dueDate)})` : '';
  return status === 'PARTIAL'
    ? st('EXTERNAL', `รับบางส่วน รอลูกค้าชำระที่เหลือ${due}`, 31)
    : st('EXTERNAL', `รอลูกค้าชำระ${due}`, 31);
}

/** QT → SO → TI: a quotation waits for the customer until an SO is made from it; an SO for its invoice */
export function salesDocStage(kind: string, cancelledDoc: boolean, converted: boolean): DeptStage | null {
  if (cancelledDoc) return cancelled();
  if (kind === 'QT') return converted ? st('DONE', 'เปิด SO แล้ว', 1000) : st('EXTERNAL', 'รอลูกค้าตอบรับ', 10);
  if (kind === 'SO') return converted ? st('DONE', 'ออกใบกำกับแล้ว', 1000) : st('FINANCE', 'รอบัญชีออกใบกำกับ', 20);
  return null;
}

/** ?dept= on a server-rendered list: a known department, ALL, or the user's default when absent */
export function resolveDeptParam(raw: string | string[] | undefined, roles: readonly Role[], present: Iterable<Dept>): Dept | 'ALL' {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (v === 'ALL') return 'ALL';
  if (v && (DEPTS as readonly string[]).includes(v)) return v as Dept;
  return defaultDeptFilter(roles, present);
}
