import type { Role } from '@/db/schema';

/**
 * ผู้อนุมัติแทน. Every role that approves or checks something can hand that step to someone else while
 * the holder is away. Only the approval steps go with it (DELEGATED_ACTIONS in policy.ts).
 */
export const DELEGABLE_ROLES: Role[] = ['PURCHASING', 'PURCHASING_HEAD', 'PM', 'FINANCE', 'GENERAL_MANAGER', 'OWNER', 'ADMIN'];

export const delegableRoles = (roles: readonly Role[]): Role[] => roles.filter((r) => DELEGABLE_ROLES.includes(r));

/** In force on `today` (Bangkok YYYY-MM-DD): both end days included, and not cancelled */
export function delegationActive(d: { startDate: string; endDate: string; cancelledAt: Date | null }, today: string): boolean {
  return !d.cancelledAt && d.startDate <= today && today <= d.endDate;
}

export type DelegationState = 'ACTIVE' | 'UPCOMING' | 'ENDED' | 'CANCELLED';

export function delegationState(d: { startDate: string; endDate: string; cancelledAt: Date | null }, today: string): DelegationState {
  if (d.cancelledAt) return 'CANCELLED';
  if (today < d.startDate) return 'UPCOMING';
  if (today > d.endDate) return 'ENDED';
  return 'ACTIVE';
}

export const DELEGATION_STATE_LABELS: Record<DelegationState, string> = {
  ACTIVE: 'กำลังใช้งาน',
  UPCOMING: 'รอเริ่ม',
  ENDED: 'สิ้นสุดแล้ว',
  CANCELLED: 'ยกเลิกแล้ว',
};

/** The words kept with a decision made in someone else's place */
export const onBehalfNote = (names: readonly string[]): string => `อนุมัติแทน ${names.join(', ')}`;

export const DELEGABLE_ROLE_LABELS: Partial<Record<Role, string>> = {
  PURCHASING: 'จัดซื้อ',
  PURCHASING_HEAD: 'หัวหน้าจัดซื้อ',
  PM: 'PM',
  FINANCE: 'การเงิน',
  GENERAL_MANAGER: 'GM',
  OWNER: 'เจ้าของ',
  ADMIN: 'ผู้ดูแลระบบ',
};
