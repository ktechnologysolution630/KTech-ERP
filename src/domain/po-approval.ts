/**
 * Who approves a PO. The purchasing head checks every PO (PENDING_REVIEW) and the owner then approves
 * it (PENDING_APPROVAL), at any amount and in every case: the head's check never approves a PO on its
 * own. A PO that takes a BOQ category (หมวด) over its budget also needs the owner's AP first.
 */
export const PO_APPROVER_ROLES = ['OWNER'] as const;

/** True when the user holds the role that gives a PO its final approval. */
export function isPoApproverRole(roles: readonly string[]): boolean {
  return roles.some((r) => (PO_APPROVER_ROLES as readonly string[]).includes(r));
}
