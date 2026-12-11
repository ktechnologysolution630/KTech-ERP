/**
 * Who may change a requisition (PR), and how.
 *
 * - The requester, the owner or an admin rewrite a draft or a PR that was sent back, then send it again.
 * - Purchasing (จัดซื้อ / หัวหน้าจัดซื้อ, and the owner or an admin) may correct a PR that is waiting for
 *   approval or already approved, keeping its status. Lines a PO was already opened from are locked:
 *   they cannot be changed or removed.
 */
export type PrEditMode = 'DRAFT' | 'PURCHASING';

const DRAFT_STATUSES = ['DRAFT', 'REJECTED'];
export const PURCHASING_EDIT_STATUSES = ['SUBMITTED', 'OWNER_REVIEW', 'APPROVED'];
const PURCHASING_EDIT_ROLES = ['PURCHASING', 'PURCHASING_HEAD', 'OWNER', 'ADMIN'];

export function prEditMode(
  actor: { id: string; roles: readonly string[] },
  pr: { status: string; requestedBy: string },
): PrEditMode | null {
  if (DRAFT_STATUSES.includes(pr.status)) {
    const mine = pr.requestedBy === actor.id || actor.roles.includes('OWNER') || actor.roles.includes('ADMIN');
    return mine ? 'DRAFT' : null;
  }
  if (PURCHASING_EDIT_STATUSES.includes(pr.status) && actor.roles.some((r) => PURCHASING_EDIT_ROLES.includes(r))) {
    return 'PURCHASING';
  }
  return null;
}
