import { type Role, type SessionUser } from '@/db/schema';
import { DomainError } from '@/domain/errors';

export type Action =
  | 'pr.create'
  | 'pr.approve'
  | 'po.manage'
  /** Finance splits an installment PO into its payment installments (%) */
  | 'po.installments'
  | 'po.review'
  | 'po.approve'
  | 'receipt.create'
  | 'invoice.manage'
  | 'payable.request'
  | 'pv.manage'
  | 'pv.approve'
  | 'pv.pay'
  | 'closeShort.approve'
  | 'master.manage'
  | 'users.manage'
  | 'settings.manage'
  | 'export.view'
  | 'project.view'
  | 'project.finance'
  | 'boq.manage'
  | 'project.manage'
  | 'project.delete'
  | 'task.manage'
  | 'task.create'
  | 'task.progress'
  | 'milestone.manage'
  | 'milestone.approve'
  | 'milestone.pay'
  | 'boqOverrun.approve'
  | 'pr.approveOverBoq'
  | 'vo.manage'
  | 'vo.approve'
  | 'ar.manage'
  | 'advance.request'
  | 'advance.approve'
  | 'advance.pay'
  | 'pettyCash.manage'
  | 'prv.create'
  | 'prv.verify'
  /** Purchasing checks a claim on a PO against the PO, after the PM and before the owner */
  | 'prv.review'
  | 'prv.approve'
  | 'stock.items'
  | 'stock.move'
  | 'stock.ownStore'
  | 'stock.approveAdjust'
  /** The owner's approval of a stock adjustment the purchasing head (or GM) has passed on */
  | 'stock.approveAdjustOwner'
  /** Prices, costs and values in the stock menus: hidden from site staff, PM and office roles see them */
  | 'stock.prices'
  | 'asset.manage'
  | 'asset.inspect'
  | 'asset.delete'
  | 'prv.delete'
  | 'vendor.delete'
  | 'pr.delete'
  | 'item.delete'
  | 'po.delete'
  | 'accounting.delete'
  | 'data.delete'
  | 'vehicle.request'
  | 'vehicle.approve'
  /** The owner's approval of a vehicle request the purchasing head (or GM) has passed on */
  | 'vehicle.approveOwner'
  | 'vehicle.track'
  | 'vehicle.manage'
  | 'gl.view'
  | 'gl.manage'
  /** แอดมินจัดซื้อ-บัญชี: collect a PO's papers, record supplier bills, hand them to accounting, send payment proof */
  | 'vendorDocs.manage'
  /** Accounting takes in the supplier bills the admin handed over */
  | 'vendorDocs.accept';

export interface PolicyContext {
  projectId?: string | null;
  createdBy?: string;
  /** The project has an active PM; the owner only stands in for the PM where it has none */
  projectHasPm?: boolean;
  /**
   * The PM named on the project (PM ประจำไซต์). When set, only this user (or whoever stands in for
   * them) takes the PM's step on the project's PRs; other PMs who sit on the project's team do not.
   */
  sitePmId?: string | null;
}

const SITE_ROLES: Role[] = ['FOREMAN', 'ENGINEER', 'ARCHITECT', 'PROJECT_CLERK', 'PM'];
const GLOBAL_PROJECT_VIEW_ROLES: Role[] = [
  'PURCHASING',
  'PURCHASING_HEAD',
  'PROCUREMENT_ADMIN',
  'FINANCE',
  'GENERAL_MANAGER',
  'OWNER',
  'ADMIN',
];

/** Site staff below the PM: they see stock quantities but no prices, costs or values */
const STOCK_PRICE_HIDDEN_ROLES: Role[] = ['FOREMAN', 'ENGINEER', 'ARCHITECT', 'PROJECT_CLERK'];

export const ASSET_OFFICE_ROLES: Role[] = ['FINANCE', 'PURCHASING_HEAD', 'OWNER', 'ADMIN'];
/** Who approves vehicle use and watches the fleet */
export const VEHICLE_OFFICE_ROLES: Role[] = ['GENERAL_MANAGER', 'PURCHASING_HEAD', 'OWNER', 'ADMIN'];

function hasRole(u: SessionUser, roles: Role[]): boolean {
  return u.roles.some((r) => roles.includes(r));
}

function isProjectMember(u: SessionUser, projectId?: string | null): boolean {
  if (!projectId) return false;
  return u.projectIds.includes(projectId);
}

export function isSiteScopedOnly(u: SessionUser): boolean {
  return !hasRole(u, GLOBAL_PROJECT_VIEW_ROLES);
}

/**
 * Decisions a ผู้อนุมัติแทน may make in the place of the approver they stand in for, plus opening that
 * approver's projects so the documents can be read. Nothing else is handed over: paying, editing and
 * deleting follow the user's own roles only.
 */
export const DELEGATED_ACTIONS: ReadonlySet<Action> = new Set<Action>([
  'project.view',
  'pr.approve',
  'pr.approveOverBoq',
  'po.review',
  'po.approve',
  'pv.approve',
  'closeShort.approve',
  'boqOverrun.approve',
  'vo.approve',
  'advance.approve',
  /** Finance's sign-off on a receipt substitute (ใบรับรองแทนใบเสร็จ) */
  'advance.pay',
  'prv.verify',
  'prv.review',
  'prv.approve',
  'stock.approveAdjust',
  'stock.approveAdjustOwner',
  'milestone.approve',
  'vehicle.approve',
  'vehicle.approveOwner',
]);

/** Every role the user approves with today: their own and those of the approvers they stand in for */
export function approvalRoles(u: SessionUser): Role[] {
  return [...new Set([...u.roles, ...(u.actingFor ?? []).flatMap((a) => a.roles)])];
}

/**
 * The approvers whose place lets this user do `action`, when the user's own roles do not. Empty when
 * the user may do it themselves, or may not do it at all.
 */
export function actingForNames(u: SessionUser, action: Action, ctx: PolicyContext = {}): string[] {
  if (!u.actingFor?.length || !DELEGATED_ACTIONS.has(action) || canOwn(u, action, ctx)) return [];
  return u.actingFor
    .filter((a) => canOwn({ ...u, roles: a.roles, projectIds: a.projectIds, actingFor: undefined }, action, ctx, a.userId))
    .map((a) => a.name);
}

/** Decisions made in someone else's place during this request, read when the decision is logged */
const usedActingFor = new WeakMap<SessionUser, Set<string>>();

/** Names of the approvers this user stood in for so far in this request (for อนุมัติแทน on the log) */
export function actedForNames(u: SessionUser): string[] {
  return [...(usedActingFor.get(u) ?? [])];
}

export function can(u: SessionUser, action: Action, ctx: PolicyContext = {}): boolean {
  if (canOwn(u, action, ctx)) return true;
  return actingForNames(u, action, ctx).length > 0;
}

/** `asUserId` is the approver whose place the user takes, when checking a ผู้อนุมัติแทน */
function canOwn(u: SessionUser, action: Action, ctx: PolicyContext = {}, asUserId: string = u.id): boolean {
  switch (action) {
    case 'project.view': {
      if (hasRole(u, GLOBAL_PROJECT_VIEW_ROLES)) return true;
      if (ctx.projectId === null || ctx.projectId === undefined) return false;
      return hasRole(u, SITE_ROLES) && isProjectMember(u, ctx.projectId);
    }
    case 'project.finance': {
      // Income, payments and cost performance: management, office money roles and the project's PM
      if (hasRole(u, ['FINANCE', 'PURCHASING', 'PURCHASING_HEAD', 'GENERAL_MANAGER', 'OWNER', 'ADMIN'])) return true;
      return hasRole(u, ['PM']) && isProjectMember(u, ctx.projectId);
    }
    case 'pr.create': {
      if (hasRole(u, ['OWNER', 'ADMIN'])) return true;
      return hasRole(u, SITE_ROLES) && isProjectMember(u, ctx.projectId);
    }
    case 'pr.approve': {
      // The PM's step. The owner sees a PR only once the PM has passed it on (pr.approveOverBoq),
      // except on a project with no PM, where the owner decides in the PM's place.
      // A project with a named site PM waits on that PM only; without one, any PM on its team.
      if (hasRole(u, ['GENERAL_MANAGER'])) return true;
      if (ctx.sitePmId) return asUserId === ctx.sitePmId;
      if (hasRole(u, ['PM']) && isProjectMember(u, ctx.projectId)) return true;
      return hasRole(u, ['OWNER']) && ctx.projectHasPm === false;
    }
    case 'po.installments': {
      return hasRole(u, ['FINANCE', 'OWNER', 'ADMIN']);
    }
    case 'po.manage':
    case 'payable.request': {
      return hasRole(u, ['PURCHASING', 'PURCHASING_HEAD', 'OWNER', 'ADMIN']);
    }
    case 'po.review': {
      // The purchasing head checks a PO before the owner approves it, though not one they opened themselves
      if (!hasRole(u, ['PURCHASING_HEAD'])) return false;
      return !(ctx.createdBy && ctx.createdBy === u.id);
    }
    case 'po.approve': {
      // The owner gives every PO its final approval, after the purchasing head has checked it
      // (po.review). Nobody else approves a PO, whatever its amount.
      return hasRole(u, ['OWNER']);
    }
    case 'receipt.create': {
      if (ctx.projectId === null) {
        return hasRole(u, ['PURCHASING', 'PURCHASING_HEAD', 'ADMIN', 'OWNER']);
      }
      if (hasRole(u, ['OWNER', 'ADMIN'])) return true;
      return hasRole(u, SITE_ROLES) && isProjectMember(u, ctx.projectId);
    }
    case 'advance.request': {
      // Any active staff member may ask for a cash advance
      return true;
    }
    case 'prv.create': {
      // Site staff raise claims for their projects; purchasing/finance/management for any
      if (hasRole(u, ['PURCHASING', 'PURCHASING_HEAD', 'FINANCE', 'OWNER', 'ADMIN'])) return true;
      return hasRole(u, SITE_ROLES) && isProjectMember(u, ctx.projectId);
    }
    case 'prv.verify': {
      if (hasRole(u, ['OWNER', 'GENERAL_MANAGER'])) return true;
      return hasRole(u, ['PM']) && isProjectMember(u, ctx.projectId);
    }
    case 'prv.review': {
      return hasRole(u, ['PURCHASING', 'PURCHASING_HEAD', 'OWNER']);
    }
    case 'prv.approve': {
      return hasRole(u, ['OWNER']);
    }
    case 'stock.items': {
      return hasRole(u, ['PURCHASING', 'PURCHASING_HEAD', 'OWNER', 'ADMIN']);
    }
    case 'stock.move': {
      // Purchasing and management handle every location (incl. the central store, projectId null);
      // site staff record receipts/issues/transfers only for projects they belong to
      if (hasRole(u, ['PURCHASING', 'PURCHASING_HEAD', 'OWNER', 'ADMIN'])) return true;
      return hasRole(u, SITE_ROLES) && isProjectMember(u, ctx.projectId);
    }
    case 'stock.ownStore': {
      // จ่ายออก/โอนย้าย/ปรับยอด จากหน้าต่างบันทึกรายการสต็อก: เฉพาะคลังของโครงการที่ตัวเองสังกัด · คลังกลางเฉพาะจัดซื้อและผู้บริหาร
      if (!canOwn(u, 'stock.move', ctx)) return false;
      return ctx.projectId ? isProjectMember(u, ctx.projectId) : true;
    }
    case 'stock.prices': {
      return u.roles.some((r) => !STOCK_PRICE_HIDDEN_ROLES.includes(r));
    }
    case 'stock.approveAdjustOwner':
    case 'vehicle.approveOwner': {
      // Whatever the purchasing head (or GM) approves still needs the owner
      return hasRole(u, ['OWNER']);
    }
    case 'stock.approveAdjust': {
      return hasRole(u, ['PURCHASING_HEAD', 'GENERAL_MANAGER', 'OWNER', 'ADMIN']);
    }
    case 'advance.approve': {
      return hasRole(u, ['GENERAL_MANAGER', 'OWNER', 'ADMIN']);
    }
    case 'advance.pay': {
      return hasRole(u, ['FINANCE', 'OWNER']);
    }
    case 'pettyCash.manage': {
      // Finance sets up, tops up and closes the floats; it sees every fund
      return hasRole(u, ['FINANCE', 'OWNER', 'ADMIN']);
    }
    case 'gl.view': {
      return hasRole(u, ['FINANCE', 'GENERAL_MANAGER', 'OWNER', 'ADMIN']);
    }
    case 'gl.manage':
    case 'ar.manage':
    case 'invoice.manage':
    case 'pv.manage': {
      return hasRole(u, ['FINANCE', 'OWNER', 'ADMIN']);
    }
    case 'pv.approve':
    case 'closeShort.approve': {
      return hasRole(u, ['OWNER']);
    }
    case 'pv.pay': {
      return hasRole(u, ['FINANCE', 'OWNER']);
    }
    case 'vo.approve':
    case 'boqOverrun.approve': {
      // Buying beyond the agreed BOQ is a commercial decision for the owner
      return hasRole(u, ['OWNER']);
    }
    case 'pr.approveOverBoq': {
      // After the PM, a PR asking for more than the BOQ (or for things outside it) needs the owner
      return hasRole(u, ['OWNER']);
    }
    case 'milestone.approve': {
      return hasRole(u, ['GENERAL_MANAGER', 'OWNER', 'ADMIN']);
    }
    case 'milestone.pay': {
      return hasRole(u, ['FINANCE', 'OWNER']);
    }
    case 'vo.manage':
    case 'milestone.manage':
    case 'project.manage': {
      if (hasRole(u, ['GENERAL_MANAGER', 'OWNER', 'ADMIN'])) return true;
      return hasRole(u, ['PM']) && isProjectMember(u, ctx.projectId);
    }
    case 'task.progress': {
      // Site staff report progress on tasks of their own projects
      if (hasRole(u, ['GENERAL_MANAGER', 'OWNER', 'ADMIN'])) return true;
      return hasRole(u, SITE_ROLES) && isProjectMember(u, ctx.projectId);
    }
    case 'task.create': {
      // Site foremen add tasks too; they may then edit/delete only the tasks they added
      if (hasRole(u, ['GENERAL_MANAGER', 'OWNER', 'ADMIN'])) return true;
      return hasRole(u, ['PM', 'ENGINEER', 'ARCHITECT', 'FOREMAN']) && isProjectMember(u, ctx.projectId);
    }
    case 'task.manage':
    case 'boq.manage': {
      if (hasRole(u, ['GENERAL_MANAGER', 'OWNER', 'ADMIN'])) return true;
      return hasRole(u, ['PM', 'ENGINEER', 'ARCHITECT']) && isProjectMember(u, ctx.projectId);
    }
    case 'asset.manage': {
      return hasRole(u, ASSET_OFFICE_ROLES);
    }
    case 'asset.inspect': {
      // Site staff check what is on their projects; the office checks everything, incl. what is held at the office
      if (hasRole(u, ASSET_OFFICE_ROLES)) return true;
      return hasRole(u, SITE_ROLES) && isProjectMember(u, ctx.projectId);
    }
    case 'project.delete':
    case 'asset.delete':
    case 'prv.delete':
    case 'pr.delete':
    case 'item.delete': {
      return hasRole(u, ['OWNER', 'ADMIN']);
    }
    case 'vendor.delete': {
      return hasRole(u, ['OWNER', 'ADMIN']);
    }
    case 'po.delete': {
      return hasRole(u, ['ADMIN']);
    }
    case 'data.delete':
    case 'accounting.delete': {
      // Accounting documents and the wipe of all of them: the owner and admin only
      return hasRole(u, ['OWNER', 'ADMIN']);
    }
    case 'master.manage': {
      return hasRole(u, ['PURCHASING', 'PURCHASING_HEAD', 'GENERAL_MANAGER', 'ADMIN', 'OWNER']);
    }
    case 'users.manage': {
      return hasRole(u, ['ADMIN']);
    }
    case 'settings.manage': {
      return hasRole(u, ['ADMIN', 'OWNER']);
    }
    case 'vehicle.request': {
      // Anyone signed in may ask for a vehicle
      return u.roles.length > 0;
    }
    case 'vehicle.approve':
    case 'vehicle.manage': {
      return hasRole(u, VEHICLE_OFFICE_ROLES);
    }
    case 'vehicle.track': {
      // The live map and every trip; finance sees them for the costs
      return hasRole(u, [...VEHICLE_OFFICE_ROLES, 'FINANCE']);
    }
    case 'vendorDocs.manage': {
      return hasRole(u, ['PROCUREMENT_ADMIN', 'OWNER', 'ADMIN']);
    }
    case 'vendorDocs.accept': {
      return hasRole(u, ['FINANCE', 'OWNER', 'ADMIN']);
    }
    case 'export.view': {
      return hasRole(u, ['FINANCE', 'GENERAL_MANAGER', 'OWNER', 'ADMIN']);
    }
    default:
      return false;
  }
}

export function assertCan(u: SessionUser, action: Action, ctx: PolicyContext = {}): void {
  if (canOwn(u, action, ctx)) return;
  const names = actingForNames(u, action, ctx);
  if (names.length === 0) {
    throw new DomainError('FORBIDDEN', 'ไม่มีสิทธิ์ดำเนินการนี้', 403);
  }
  const used = usedActingFor.get(u) ?? new Set<string>();
  names.forEach((n) => used.add(n));
  usedActingFor.set(u, used);
}
