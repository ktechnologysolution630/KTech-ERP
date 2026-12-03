import { and, asc, desc, eq, notInArray } from 'drizzle-orm';
import { z } from 'zod';
import { type Db } from '@/db/client';
import { activityLogs, users, vaultEntries, vaultMembers, type SessionUser } from '@/db/schema';
import { DomainError } from '@/domain/errors';
import { can } from '@/server/policy';
import { decryptSecret, encryptSecret } from '@/server/vault-crypto';
import { logActivity } from './activity';

/** The vault itself, for access changes in the log */
const VAULT_ID = '00000000-0000-0000-0000-000000000000';

export interface VaultEntryDto {
  id: string;
  title: string;
  category: string;
  url: string;
  username: string;
  hasNotes: boolean;
  updatedAt: string;
  updatedByName: string;
}

export interface VaultMemberDto {
  userId: string;
  name: string;
  email: string;
  grantedAt: string;
}

export interface VaultLogDto {
  id: string;
  at: string;
  userName: string;
  action: string;
  title: string;
}

/** Administrators manage the vault and who may open it */
export const canManageVault = (actor: SessionUser) => can(actor, 'users.manage');

export async function canOpenVault(db: Db, actor: SessionUser): Promise<boolean> {
  if (canManageVault(actor)) return true;
  const [row] = await db.select({ userId: vaultMembers.userId }).from(vaultMembers).where(eq(vaultMembers.userId, actor.id)).limit(1);
  return !!row;
}

async function assertCanOpenVault(db: Db, actor: SessionUser): Promise<void> {
  if (!(await canOpenVault(db, actor))) throw new DomainError('FORBIDDEN', 'ไม่มีสิทธิ์เปิดคลังรหัสผ่าน', 403);
}

function assertCanManageVault(actor: SessionUser): void {
  if (!canManageVault(actor)) throw new DomainError('FORBIDDEN', 'เฉพาะผู้ดูแลระบบที่กำหนดสิทธิ์คลังรหัสผ่านได้', 403);
}

const entrySchema = z.object({
  title: z.string().trim().min(1, 'กรุณาใส่ชื่อระบบหรือเว็บไซต์').max(200),
  category: z.string().trim().max(100),
  url: z.string().trim().max(1000),
  username: z.string().trim().max(300),
  /** Left empty when editing to keep the stored password */
  password: z.string().max(1000),
  notes: z.string().max(5000),
});
export type VaultEntryInput = z.input<typeof entrySchema>;

const parse = (input: unknown) => {
  const r = entrySchema.safeParse(input);
  if (!r.success) throw new DomainError('VALIDATION', r.error.issues[0]?.message ?? 'ข้อมูลไม่ถูกต้อง');
  return r.data;
};

export async function listVaultEntries(db: Db, actor: SessionUser): Promise<VaultEntryDto[]> {
  await assertCanOpenVault(db, actor);
  const rows = await db
    .select({
      id: vaultEntries.id,
      title: vaultEntries.title,
      category: vaultEntries.category,
      url: vaultEntries.url,
      username: vaultEntries.username,
      notesEnc: vaultEntries.notesEnc,
      updatedAt: vaultEntries.updatedAt,
      updatedByName: users.name,
    })
    .from(vaultEntries)
    .innerJoin(users, eq(users.id, vaultEntries.updatedBy))
    .orderBy(asc(vaultEntries.category), asc(vaultEntries.title));
  return rows.map(({ notesEnc, updatedAt, ...r }) => ({ ...r, hasNotes: notesEnc !== '', updatedAt: updatedAt.toISOString() }));
}

export async function createVaultEntry(db: Db, actor: SessionUser, input: unknown): Promise<string> {
  await assertCanOpenVault(db, actor);
  const d = parse(input);
  if (!d.password) throw new DomainError('VALIDATION', 'กรุณาใส่รหัสผ่าน');
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(vaultEntries)
      .values({
        title: d.title,
        category: d.category,
        url: d.url,
        username: d.username,
        passwordEnc: encryptSecret(d.password),
        notesEnc: encryptSecret(d.notes.trim()),
        createdBy: actor.id,
        updatedBy: actor.id,
      })
      .returning();
    await logActivity(tx, { entityType: 'VAULT', entityId: row!.id, action: 'CREATE', userId: actor.id, actor, note: d.title });
    return row!.id;
  });
}

export async function updateVaultEntry(db: Db, actor: SessionUser, id: string, input: unknown): Promise<void> {
  await assertCanOpenVault(db, actor);
  const d = parse(input);
  await db.transaction(async (tx) => {
    const res = await tx
      .update(vaultEntries)
      .set({
        title: d.title,
        category: d.category,
        url: d.url,
        username: d.username,
        ...(d.password ? { passwordEnc: encryptSecret(d.password) } : {}),
        notesEnc: encryptSecret(d.notes.trim()),
        updatedBy: actor.id,
        updatedAt: new Date(),
      })
      .where(eq(vaultEntries.id, id))
      .returning();
    if (res.length === 0) throw new DomainError('NOT_FOUND', 'ไม่พบรายการนี้', 404);
    await logActivity(tx, { entityType: 'VAULT', entityId: id, action: d.password ? 'UPDATE_PASSWORD' : 'UPDATE', userId: actor.id, actor, note: d.title });
  });
}

export async function deleteVaultEntry(db: Db, actor: SessionUser, id: string): Promise<void> {
  await assertCanOpenVault(db, actor);
  await db.transaction(async (tx) => {
    const [row] = await tx.delete(vaultEntries).where(eq(vaultEntries.id, id)).returning();
    if (!row) throw new DomainError('NOT_FOUND', 'ไม่พบรายการนี้', 404);
    await logActivity(tx, { entityType: 'VAULT', entityId: id, action: 'DELETE', userId: actor.id, actor, note: row.title });
  });
}

/** The password and notes of one entry. Each reveal or copy is written to the log. */
export async function revealVaultEntry(db: Db, actor: SessionUser, id: string, purpose: 'VIEW' | 'COPY'): Promise<{ password: string; notes: string }> {
  await assertCanOpenVault(db, actor);
  const [row] = await db.select().from(vaultEntries).where(eq(vaultEntries.id, id)).limit(1);
  if (!row) throw new DomainError('NOT_FOUND', 'ไม่พบรายการนี้', 404);
  const out = { password: decryptSecret(row.passwordEnc), notes: decryptSecret(row.notesEnc) };
  await logActivity(db, { entityType: 'VAULT', entityId: id, action: purpose, userId: actor.id, actor, note: row.title });
  return out;
}

export async function listVaultMembers(db: Db, actor: SessionUser): Promise<VaultMemberDto[]> {
  assertCanManageVault(actor);
  const rows = await db
    .select({ userId: vaultMembers.userId, name: users.name, email: users.email, grantedAt: vaultMembers.grantedAt })
    .from(vaultMembers)
    .innerJoin(users, eq(users.id, vaultMembers.userId))
    .orderBy(asc(users.name));
  return rows.map((r) => ({ ...r, grantedAt: r.grantedAt.toISOString() }));
}

export async function setVaultMember(db: Db, actor: SessionUser, userId: string, allowed: boolean): Promise<void> {
  assertCanManageVault(actor);
  const [user] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw new DomainError('NOT_FOUND', 'ไม่พบผู้ใช้งาน', 404);
  await db.transaction(async (tx) => {
    if (allowed) await tx.insert(vaultMembers).values({ userId, grantedBy: actor.id }).onConflictDoNothing();
    else await tx.delete(vaultMembers).where(eq(vaultMembers.userId, userId));
    await logActivity(tx, { entityType: 'VAULT', entityId: VAULT_ID, action: allowed ? 'GRANT' : 'REVOKE', userId: actor.id, actor, note: user.name });
  });
}

/** Who did what in the vault, newest first; for administrators */
export async function listVaultLog(db: Db, actor: SessionUser, limit = 200): Promise<VaultLogDto[]> {
  assertCanManageVault(actor);
  const rows = await db
    .select({ id: activityLogs.id, at: activityLogs.createdAt, userName: users.name, action: activityLogs.action, note: activityLogs.note })
    .from(activityLogs)
    .innerJoin(users, eq(users.id, activityLogs.userId))
    .where(eq(activityLogs.entityType, 'VAULT'))
    .orderBy(desc(activityLogs.createdAt))
    .limit(limit);
  return rows.map((r) => ({ id: r.id, at: r.at.toISOString(), userName: r.userName, action: r.action, title: r.note ?? '' }));
}

/** Active users an administrator may add, for the access picker */
export async function listVaultCandidates(db: Db, actor: SessionUser): Promise<{ id: string; label: string }[]> {
  assertCanManageVault(actor);
  const members = await db.select({ userId: vaultMembers.userId }).from(vaultMembers);
  const taken = members.map((m) => m.userId);
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(taken.length > 0 ? and(eq(users.active, true), notInArray(users.id, taken)) : eq(users.active, true))
    .orderBy(asc(users.name));
  return rows.filter((r) => r.id !== actor.id).map((r) => ({ id: r.id, label: `${r.name} (${r.email})` }));
}
