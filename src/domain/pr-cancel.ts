/**
 * Who may cancel or close a requisition (PR) once the PM has approved it.
 *
 * Before the PM approves, whoever may open PRs on the project (the site team) can still cancel one.
 * From the PM's approval on (waiting on the owner, approved, waiting for purchasing to open a PO),
 * the site team that asked for it can no longer cancel or close it: only the project's PM,
 * purchasing (จัดซื้อ / หัวหน้าจัดซื้อ), the owner or an admin can.
 */
export const PM_APPROVED_STATUSES = ['OWNER_REVIEW', 'APPROVED'];
const APPROVED_PR_MANAGER_ROLES = ['PURCHASING', 'PURCHASING_HEAD', 'OWNER', 'ADMIN'];

type Actor = { roles: readonly string[]; projectIds: readonly string[] };

/** The project's PM, purchasing, the owner or an admin. */
export function canManageApprovedPr(actor: Actor, projectId: string): boolean {
  if (actor.roles.some((r) => APPROVED_PR_MANAGER_ROLES.includes(r))) return true;
  return actor.roles.includes('PM') && actor.projectIds.includes(projectId);
}

/** Whether the PR has passed the PM's step. */
export function isPmApproved(status: string): boolean {
  return PM_APPROVED_STATUSES.includes(status);
}
