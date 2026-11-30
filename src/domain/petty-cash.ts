import { D, Decimal, round2, sum } from './money';

/**
 * เงินสดย่อย (imprest petty cash). Finance hands a custodian a fixed float (วงเงิน); the custodian pays
 * small expenses from it and records each one; when the float runs low they ask for the spent amount
 * back (เบิกชดเชย), which tops the cash on hand up to the float again. The books see the float when it is
 * set up and the expenses when they are reimbursed, as in Express.
 */

export const PETTY_CASH_FUND_STATUSES = ['ACTIVE', 'CLOSED'] as const;
export type PettyCashFundStatus = (typeof PETTY_CASH_FUND_STATUSES)[number];
export const PETTY_CASH_FUND_STATUS_LABELS: Record<PettyCashFundStatus, string> = {
  ACTIVE: 'ใช้งาน',
  CLOSED: 'ปิดวงเงินแล้ว',
};

export const PETTY_CASH_CLAIM_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'PAID', 'CANCELLED'] as const;
export type PettyCashClaimStatus = (typeof PETTY_CASH_CLAIM_STATUSES)[number];
export const PETTY_CASH_CLAIM_STATUS_LABELS: Record<PettyCashClaimStatus, string> = {
  PENDING: 'รออนุมัติ',
  APPROVED: 'อนุมัติแล้ว รอจ่ายคืน',
  REJECTED: 'ไม่อนุมัติ',
  PAID: 'จ่ายคืนแล้ว',
  CANCELLED: 'ยกเลิก',
};

/** Claims that still hold their expenses; a rejected or cancelled one lets them go to be claimed again */
export const LIVE_CLAIM_STATUSES: PettyCashClaimStatus[] = ['PENDING', 'APPROVED', 'PAID'];

/** How money moves between the company and the fund: cash from the safe, or the bank */
export const PETTY_CASH_PAY_METHODS = ['CASH', 'TRANSFER', 'CHEQUE'] as const;
export type PettyCashPayMethod = (typeof PETTY_CASH_PAY_METHODS)[number];
export const PETTY_CASH_PAY_METHOD_LABELS: Record<PettyCashPayMethod, string> = {
  CASH: 'เงินสด',
  TRANSFER: 'โอนเงิน',
  CHEQUE: 'เช็ค',
};

export interface PettyCashBalance {
  /** Spent and not yet paid back */
  unreimbursed: Decimal;
  /** Cash the custodian should be holding now */
  onHand: Decimal;
}

/** Cash on hand = float − expenses not yet reimbursed. Expenses already paid back no longer reduce it. */
export function pettyCashBalance(float: Decimal.Value, unreimbursed: Decimal.Value[]): PettyCashBalance {
  const out = sum(unreimbursed.map((v) => D(v)));
  return { unreimbursed: out, onHand: D(float).minus(out) };
}

/** An expense's amount before VAT; VAT can never exceed the amount paid. */
export function expenseNet(amount: Decimal.Value, vat: Decimal.Value): Decimal {
  return round2(D(amount).minus(vat));
}
