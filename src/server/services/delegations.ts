import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { type Db } from '@/db/client';
import { approvalDelegations, userRoles, users, type Role, type SessionUser } from '@/db/schema';
import { delegableRoles, delegationState, type DelegationState } from '@/domain/delegation';
import { DomainError } from '@/domain/errors';
import { bangkokDateString } from '@/domain/thai';
import { logActivity } from './activity';
import { notify } from './notifications';

/** The owner and administrators set a stand-in for any approver; an approver sets their own. */
export const managesAllDelegations = (actor: SessionUser): boolean => actor.roles.some((r) => r === 'OWNER' || r === 'ADMIN');

/** Whether this user may open the ผู้อนุมัติแทน page at all */
export const canSetDelegation = (actor: SessionUser): boolean =>
  managesAllDelegations(actor) || delegableRoles(actor.roles).length > 0;

export interface DelegationRow {
  id: string;
  delegatorId: string;
  delegatorName: string;
  delegateId: string;
  delegateName: string;
  startDate: string;
  endDate: string;
  reason: string;
  createdByName: string;
  createdAt: Date;
  cancelledByName: string | null;
  cancelledAt: Date | null;
  state: DelegationState;
  canCancel: boolean;
}

export interface DelegationPerson {
  id: string;
  name: string;
  roles: Role[];
}

const mayCancel = (actor: SessionUser, d: { delegatorId: string; createdBy: string }) =>
  managesAllDelegations(actor) || d.delegatorId === actor.id || d.createdBy === actor.id;

/** The stand-ins this user may see: all of them for the owner/admin, otherwise those they give or receive */
export async function listDelegations(db: Db, actor: SessionUser): Promise<DelegationRow[]> {
  const delegator = alias(users, 'delegator');
  const delegate = alias(users, 'delegate');
  const creator = alias(users, 'creator');
  const canceller = alias(users, 'canceller');
  const rows = await db
    .select({
      d: approvalDelegations,
      delegatorName: delegator.name,
      delegateName: delegate.name,
      createdByName: creator.name,
      cancelledByName: canceller.name,
    })
    .from(approvalDelegations)
    .innerJoin(delegator, eq(delegator.id, approvalDelegations.delegatorId))
    .innerJoin(delegate, eq(delegate.id, approvalDelegations.delegateId))
    .innerJoin(creator, eq(creator.id, approvalDelegations.createdBy))
    .leftJoin(canceller, eq(canceller.id, approvalDelegations.cancelledBy))
    .where(
      managesAllDelegations(actor)
        ? undefined
        : or(eq(approvalDelegations.delegatorId, actor.id), eq(approvalDelegations.delegateId, actor.id), eq(approvalDelegations.createdBy, actor.id)),
    )
    .orderBy(desc(approvalDelegations.startDate), desc(approvalDelegations.createdAt))
    .limit(200);
  const today = bangkokDateString();
  return rows.map(({ d, delegatorName, delegateName, createdByName, cancelledByName }) => {
    const state = delegationState(d, today);
    return {
      id: d.id,
      delegatorId: d.delegatorId,
      delegatorName,
      delegateId: d.delegateId,
      delegateName,
      startDate: d.startDate,
      endDate: d.endDate,
      reason: d.reason,
      createdByName,
      createdAt: d.createdAt,
      cancelledByName,
      cancelledAt: d.cancelledAt,
      state,
      canCancel: (state === 'ACTIVE' || state === 'UPCOMING') && mayCancel(actor, d),
    };
  });
}

/** Active users with their roles: approvers to choose from (owner/admin) and anyone as the stand-in */
export async function listDelegationPeople(db: Db): Promise<DelegationPerson[]> {
  const rows = await db
    .select({ id: users.id, name: users.name, role: userRoles.role })
    .from(users)
    .leftJoin(userRoles, eq(userRoles.userId, users.id))
    .where(eq(users.active, true))
    .orderBy(users.name);
  const byId = new Map<string, DelegationPerson>();
  for (const r of rows) {
    const p = byId.get(r.id) ?? { id: r.id, name: r.name, roles: [] };
    if (r.role) p.roles.push(r.role);
    byId.set(r.id, p);
  }
  return [...byId.values()];
}

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'กรุณาเลือกวันที่');
const createSchema = z.object({
  delegatorId: z.string().uuid('กรุณาเลือกผู้อนุมัติ'),
  delegateId: z.string().uuid('กรุณาเลือกผู้อนุมัติแทน'),
  startDate: dateString,
  endDate: dateString,
  reason: z.string().trim().max(300).default(''),
});

export type DelegationInput = z.input<typeof createSchema>;

export async function createDelegation(db: Db, actor: SessionUser, input: DelegationInput): Promise<string> {
  const parsed = createSchema.safeParse(input);
  if (!parsed.success) throw new DomainError('INVALID_INPUT', parsed.error.issues[0].message);
  const { delegatorId, delegateId, startDate, endDate, reason } = parsed.data;

  if (delegatorId !== actor.id && !managesAllDelegations(actor)) {
    throw new DomainError('FORBIDDEN', 'ตั้งผู้อนุมัติแทนได้เฉพาะของตัวเอง', 403);
  }
  if (delegatorId === delegateId) throw new DomainError('INVALID_INPUT', 'ผู้อนุมัติแทนต้องเป็นคนอื่น');
  if (endDate < startDate) throw new DomainError('INVALID_INPUT', 'วันสิ้นสุดต้องไม่ก่อนวันเริ่ม');
  if (endDate < bangkokDateString()) throw new DomainError('INVALID_INPUT', 'ช่วงวันที่เลือกผ่านไปแล้ว');

  const people = await db
    .select({ id: users.id, name: users.name, active: users.active, role: userRoles.role })
    .from(users)
    .leftJoin(userRoles, eq(userRoles.userId, users.id))
    .where(inArray(users.id, [delegatorId, delegateId]));
  const delegator = people.filter((p) => p.id === delegatorId);
  const delegate = people.find((p) => p.id === delegateId);
  if (delegator.length === 0 || !delegator[0].active) throw new DomainError('NOT_FOUND', 'ไม่พบผู้อนุมัติ', 404);
  if (!delegate || !delegate.active) throw new DomainError('NOT_FOUND', 'ไม่พบผู้อนุมัติแทน', 404);
  const roles = delegableRoles(delegator.map((p) => p.role).filter((r): r is Role => !!r));
  if (roles.length === 0) {
    throw new DomainError('INVALID_INPUT', 'ผู้ที่เลือกไม่มีขั้นอนุมัติหรือตรวจเอกสารให้ส่งต่อ');
  }

  return db.transaction(async (tx) => {
    // One stand-in at a time per approver: an overlapping period would leave it unclear who decides
    const existing = await tx
      .select({ startDate: approvalDelegations.startDate, endDate: approvalDelegations.endDate })
      .from(approvalDelegations)
      .where(and(eq(approvalDelegations.delegatorId, delegatorId), isNull(approvalDelegations.cancelledAt)));
    if (existing.some((e) => e.startDate <= endDate && startDate <= e.endDate)) {
      throw new DomainError('OVERLAP', 'ช่วงวันนี้ตั้งผู้อนุมัติแทนไว้แล้ว ยกเลิกรายการเดิมก่อนตั้งใหม่', 409);
    }
    const [row] = await tx
      .insert(approvalDelegations)
      .values({ delegatorId, delegateId, startDate, endDate, reason, createdBy: actor.id })
      .returning();
    await logActivity(tx, {
      entityType: 'DELEGATION',
      entityId: row.id,
      action: 'create',
      userId: actor.id,
      note: `${delegator[0].name} → ${delegate.name} (${startDate} ถึง ${endDate})`,
    });
    await notify(tx, [delegateId], {
      title: `คุณได้รับมอบหมายให้อนุมัติแทน ${delegator[0].name} (${startDate} ถึง ${endDate})`,
      href: '/approvals',
      category: 'GENERAL',
    });
    if (delegatorId !== actor.id) {
      await notify(tx, [delegatorId], {
        title: `${actor.name} ตั้ง ${delegate.name} เป็นผู้อนุมัติแทนคุณ (${startDate} ถึง ${endDate})`,
        href: '/approvals/delegates',
        category: 'GENERAL',
      });
    }
    return row.id;
  });
}

export async function cancelDelegation(db: Db, actor: SessionUser, id: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [d] = await tx.select().from(approvalDelegations).where(eq(approvalDelegations.id, id)).limit(1);
    if (!d) throw new DomainError('NOT_FOUND', 'ไม่พบรายการผู้อนุมัติแทน', 404);
    if (!mayCancel(actor, d)) throw new DomainError('FORBIDDEN', 'ไม่มีสิทธิ์ยกเลิกรายการนี้', 403);
    const state = delegationState(d, bangkokDateString());
    if (state !== 'ACTIVE' && state !== 'UPCOMING') throw new DomainError('INVALID_STATE', 'รายการนี้สิ้นสุดหรือยกเลิกไปแล้ว', 409);
    await tx.update(approvalDelegations).set({ cancelledAt: new Date(), cancelledBy: actor.id }).where(eq(approvalDelegations.id, id));
    await logActivity(tx, { entityType: 'DELEGATION', entityId: id, action: 'cancel', userId: actor.id });
    await notify(tx, [d.delegateId], { title: 'การอนุมัติแทนของคุณถูกยกเลิกแล้ว', href: '/approvals/delegates', category: 'GENERAL' });
  });
}

