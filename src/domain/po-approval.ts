/**
 * Who approves a PO. Purchasing opens it; the purchasing head checks it (PO_REVIEW, the
 * ผู้จัดการแผนกจัดซื้อ box); then the owner approves every PO, whatever its amount. A PO the head sends
 * themselves counts as checked by them and goes straight to the owner, and so does one nobody else can
 * check (no purchasing head other than its creator).
 */
export const PO_APPROVER_ROLES = ['OWNER'] as const;

/** True when no purchasing head other than the PO's creator exists to check it, so it goes on to the owner. */
export function poSkipsHeadReview(createdBy: string, headIds: readonly string[]): boolean {
  return !headIds.some((id) => id !== createdBy);
}
