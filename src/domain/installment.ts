import type { InstallmentCondition } from '@/db/schema/po';

/** When an installment falls due, as shown to people */
export const CONDITION_LABELS: Record<InstallmentCondition, string> = {
  BEFORE_PRODUCTION: 'ก่อนผลิต',
  BEFORE_DELIVERY: 'ก่อนส่งของ',
  AFTER_DELIVERY: 'หลังรับของ',
  OTHER: 'อื่นๆ',
};
