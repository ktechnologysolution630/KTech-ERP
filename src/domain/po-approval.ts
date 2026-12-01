/**
 * Who approves a PO. At any amount the purchasing head (or the GM) approves a PO they did not open
 * themselves. The owner's say is kept for what really needs it: a PO that takes a BOQ category (หมวด)
 * over its budget waits for the owner's AP before it can be approved.
 */
export const PO_APPROVER_ROLES = ['PURCHASING_HEAD', 'GENERAL_MANAGER'] as const;

/** True when no purchasing head or GM other than the PO's creator exists, so the owner must approve it. */
export function poFallsToOwner(createdBy: string, approverIds: readonly string[]): boolean {
  return !approverIds.some((id) => id !== createdBy);
}

/** True when the user holds a role that approves POs in the normal course (not the owner's fallback). */
export function isPoApproverRole(roles: readonly string[]): boolean {
  return roles.some((r) => (PO_APPROVER_ROLES as readonly string[]).includes(r));
}

/**
 * Whether a PO waiting for approval belongs in this user's queue. `mayApprove` is the policy answer;
 * the owner, who may approve any PO, is only queued the ones nobody else can approve.
 */
export function poApprovalWaitsOn(
  user: { roles: readonly string[] },
  createdBy: string,
  approverIds: readonly string[],
  mayApprove: boolean,
): boolean {
  if (!mayApprove) return false;
  return isPoApproverRole(user.roles) || poFallsToOwner(createdBy, approverIds);
}
