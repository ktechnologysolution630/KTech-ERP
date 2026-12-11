import { and, desc, eq } from 'drizzle-orm';
import { type Db } from '@/db/client';
import { activityLogs, users, type EntityType, type SessionUser } from '@/db/schema';
import { onBehalfNote } from '@/domain/delegation';
import { actedForNames } from '@/server/policy';
import { bumpLive } from '@/server/live';

export async function logActivity(
  tx: Db,
  entry: {
    entityType: EntityType;
    entityId: string;
    action: string;
    userId: string;
    note?: string;
    data?: unknown;
    /** The signed-in user: a decision they made as ผู้อนุมัติแทน is kept with อนุมัติแทน <name> */
    actor?: SessionUser;
  },
): Promise<void> {
  const actedFor = entry.actor ? actedForNames(entry.actor) : [];
  const note = actedFor.length ? [entry.note, onBehalfNote(actedFor)].filter(Boolean).join(' · ') : entry.note;
  const data =
    actedFor.length && (entry.data === undefined || entry.data === null || (typeof entry.data === 'object' && !Array.isArray(entry.data)))
      ? { ...((entry.data as object | null | undefined) ?? {}), onBehalfOf: actedFor }
      : entry.data;
  await tx.insert(activityLogs).values({
    entityType: entry.entityType,
    entityId: entry.entityId,
    action: entry.action,
    userId: entry.userId,
    note: note ?? null,
    data: data ?? null,
  });
  bumpLive();
}

export async function listActivity(
  db: Db,
  entityType: EntityType,
  entityId: string,
) {
  return db
    .select({
      id: activityLogs.id,
      entityType: activityLogs.entityType,
      entityId: activityLogs.entityId,
      action: activityLogs.action,
      userId: activityLogs.userId,
      userName: users.name,
      note: activityLogs.note,
      data: activityLogs.data,
      createdAt: activityLogs.createdAt,
    })
    .from(activityLogs)
    .innerJoin(users, eq(users.id, activityLogs.userId))
    .where(and(eq(activityLogs.entityType, entityType), eq(activityLogs.entityId, entityId)))
    .orderBy(desc(activityLogs.createdAt), desc(activityLogs.id));
}
