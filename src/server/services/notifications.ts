import { bumpLive } from '@/server/live';
import { and, desc, eq, gte, isNull, inArray, lte } from 'drizzle-orm';
import { type Db } from '@/db/client';
import {
  approvalDelegations,
  notifications,
  projectMembers,
  userRoles,
  users,
  type NotificationCategory,
  type NotificationLevel,
  type Role,
  type SessionUser,
} from '@/db/schema';
import { DELEGABLE_ROLES } from '@/domain/delegation';
import { bangkokDateString } from '@/domain/thai';

const SITE_ROLES: Role[] = ['FOREMAN', 'ENGINEER', 'ARCHITECT', 'PROJECT_CLERK', 'PM'];

export interface NotificationInput {
  title: string;
  href: string;
  category?: NotificationCategory;
  level?: NotificationLevel;
  projectId?: string | null;
}

export async function notify(tx: Db, userIds: string[], n: NotificationInput): Promise<void> {
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  if (uniqueIds.length === 0) return;
  bumpLive();
  await tx.insert(notifications).values(
    uniqueIds.map((userId) => ({
      userId,
      title: n.title,
      href: n.href,
      category: n.category ?? 'GENERAL',
      level: n.level ?? 'INFO',
      projectId: n.projectId ?? null,
    })),
  );
}

export async function usersWithRole(
  tx: Db,
  roles: Role[],
  projectId?: string | null,
): Promise<string[]> {
  if (roles.length === 0) return [];
  const roleRows = await tx
    .select({ userId: userRoles.userId, role: userRoles.role })
    .from(userRoles)
    .innerJoin(users, and(eq(users.id, userRoles.userId), eq(users.active, true)))
    .where(inArray(userRoles.role, roles));

  if (!projectId) {
    return withStandIns(tx, roleRows);
  }

  const members = await tx
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .where(eq(projectMembers.projectId, projectId));
  const memberSet = new Set(members.map((m) => m.userId));

  const matched = roleRows.filter((r) => {
    if (SITE_ROLES.includes(r.role)) {
      return memberSet.has(r.userId);
    }
    return true;
  });

  return withStandIns(tx, matched);
}

/** These named approvers (taking the PM's step) plus whoever stands in for them today */
export async function withStandInsOf(tx: Db, userIds: string[]): Promise<string[]> {
  return withStandIns(tx, userIds.map((userId) => ({ userId, role: 'PM' as Role })));
}

/**
 * The users found, plus whoever stands in for one of them today (ผู้อนุมัติแทน) through a role that can
 * be handed over, so documents waiting on an approver who is away reach the person deciding them.
 */
async function withStandIns(tx: Db, rows: { userId: string; role: Role }[]): Promise<string[]> {
  const ids = new Set(rows.map((r) => r.userId));
  const delegators = [...new Set(rows.filter((r) => DELEGABLE_ROLES.includes(r.role)).map((r) => r.userId))];
  if (delegators.length === 0) return [...ids];
  const today = bangkokDateString();
  const standIns = await tx
    .select({ userId: approvalDelegations.delegateId })
    .from(approvalDelegations)
    .innerJoin(users, and(eq(users.id, approvalDelegations.delegateId), eq(users.active, true)))
    .where(
      and(
        inArray(approvalDelegations.delegatorId, delegators),
        isNull(approvalDelegations.cancelledAt),
        lte(approvalDelegations.startDate, today),
        gte(approvalDelegations.endDate, today),
      ),
    );
  standIns.forEach((s) => ids.add(s.userId));
  return [...ids];
}

export async function countUnreadNotifications(db: Db, userId: string): Promise<number> {
  const rows = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  return rows.length;
}

export async function listNotifications(db: Db, actor: SessionUser, category?: NotificationCategory) {
  return db
    .select({
      id: notifications.id,
      title: notifications.title,
      href: notifications.href,
      category: notifications.category,
      level: notifications.level,
      projectId: notifications.projectId,
      readAt: notifications.readAt,
      createdAt: notifications.createdAt,
    })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, actor.id),
        category ? eq(notifications.category, category) : undefined,
      ),
    )
    .orderBy(desc(notifications.createdAt))
    .limit(category ? 30 : 50);
}

/** Marks one of the actor's own notifications read; someone else's id changes nothing. */
export async function markNotificationRead(db: Db, actor: SessionUser, id: string) {
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.id, id), eq(notifications.userId, actor.id), isNull(notifications.readAt)));
}

export async function markAllRead(db: Db, actor: SessionUser) {
  await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.userId, actor.id), isNull(notifications.readAt)));
}
