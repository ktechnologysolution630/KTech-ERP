import { and, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import { SignJWT, jwtVerify } from 'jose';
import { cookies } from 'next/headers';
import { type Db } from '@/db/client';
import { approvalDelegations, projectMembers, projects, userRoles, users, type ActingFor, type SessionUser } from '@/db/schema';
import { delegableRoles } from '@/domain/delegation';
import { bangkokDateString } from '@/domain/thai';
import { verifyPassword } from './password';

export type { SessionUser };

export const SESSION_COOKIE_NAME = 'ktec_session';

export const MIN_AUTH_SECRET_LENGTH = 32;
const PLACEHOLDER_SECRET = 'replace-with-at-least-32-character-secret-key';
// Only for local development and tests; production refuses to run without a real secret
const DEV_ONLY_SECRET = 'dev-secret-change-in-production-ktec-erp-2026';

/** AUTH_SECRET is missing, too short or still the .env.example placeholder in production. */
export class AuthConfigError extends Error {
  constructor() {
    super(
      `AUTH_SECRET must be set to a random value of at least ${MIN_AUTH_SECRET_LENGTH} characters ` +
        '(e.g. `openssl rand -base64 48`); sessions cannot be signed or verified without it.',
    );
    this.name = 'AuthConfigError';
  }
}

/**
 * Resolves the session signing secret. A known fallback secret would let anyone forge a session
 * cookie for any user, so outside development/test a proper AUTH_SECRET is mandatory.
 */
export function resolveAuthSecret(env: { AUTH_SECRET?: string; NODE_ENV?: string } = process.env): string {
  const secret = env.AUTH_SECRET?.trim() ?? '';
  if (secret.length >= MIN_AUTH_SECRET_LENGTH && secret !== PLACEHOLDER_SECRET) return secret;
  if (env.NODE_ENV === 'development' || env.NODE_ENV === 'test') return DEV_ONLY_SECRET;
  throw new AuthConfigError();
}

function getSecretKey(): Uint8Array {
  return new TextEncoder().encode(resolveAuthSecret());
}

export async function loadSessionUserById(db: Db, userId: string): Promise<SessionUser | null> {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user || !user.active) return null;

  const [rolesRows, memberRows, pmRows, actingFor] = await Promise.all([
    db
      .select({ role: userRoles.role })
      .from(userRoles)
      .where(eq(userRoles.userId, user.id)),
    db
      .select({ projectId: projectMembers.projectId })
      .from(projectMembers)
      .where(eq(projectMembers.userId, user.id)),
    // The PM named on a project works on it even when nobody added them to its team
    db.select({ projectId: projects.id }).from(projects).where(eq(projects.pmUserId, user.id)),
    loadActingFor(db, user.id),
  ]);

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    roles: rolesRows.map((r) => r.role),
    projectIds: [...new Set([...memberRows, ...pmRows].map((m) => m.projectId))],
    hiddenMenus: user.hiddenMenus,
    ...(actingFor.length ? { actingFor } : {}),
  };
}

/** The approvers this user stands in for today (ผู้อนุมัติแทน), with the roles and projects they approve for */
async function loadActingFor(db: Db, userId: string): Promise<ActingFor[]> {
  const today = bangkokDateString();
  const rows = await db
    .select({
      id: approvalDelegations.id,
      delegatorId: approvalDelegations.delegatorId,
      endDate: approvalDelegations.endDate,
      name: users.name,
    })
    .from(approvalDelegations)
    .innerJoin(users, and(eq(users.id, approvalDelegations.delegatorId), eq(users.active, true)))
    .where(
      and(
        eq(approvalDelegations.delegateId, userId),
        isNull(approvalDelegations.cancelledAt),
        lte(approvalDelegations.startDate, today),
        gte(approvalDelegations.endDate, today),
      ),
    );
  if (rows.length === 0) return [];
  const ids = [...new Set(rows.map((r) => r.delegatorId))];
  const [roleRows, memberRows, pmRows] = await Promise.all([
    db.select({ userId: userRoles.userId, role: userRoles.role }).from(userRoles).where(inArray(userRoles.userId, ids)),
    db.select({ userId: projectMembers.userId, projectId: projectMembers.projectId }).from(projectMembers).where(inArray(projectMembers.userId, ids)),
    db.select({ userId: projects.pmUserId, projectId: projects.id }).from(projects).where(inArray(projects.pmUserId, ids)),
  ]);
  const out: ActingFor[] = [];
  for (const r of rows) {
    if (out.some((a) => a.userId === r.delegatorId)) continue;
    const roles = delegableRoles(roleRows.filter((x) => x.userId === r.delegatorId).map((x) => x.role));
    if (roles.length === 0) continue;
    const projectIds = [...new Set([...memberRows, ...pmRows].filter((x) => x.userId === r.delegatorId).map((x) => x.projectId))];
    out.push({ delegationId: r.id, userId: r.delegatorId, name: r.name, roles, projectIds, endDate: r.endDate });
  }
  return out;
}

export async function authenticate(
  db: Db,
  email: string,
  password: string,
): Promise<SessionUser | null> {
  const cleanEmail = email.trim().toLowerCase();
  const [user] = await db.select().from(users).where(eq(users.email, cleanEmail)).limit(1);
  if (!user || !user.active) return null;

  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) return null;

  return loadSessionUserById(db, user.id);
}

export async function signSessionToken(userId: string): Promise<string> {
  return new SignJWT({ sub: userId })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('30d')
    .sign(getSecretKey());
}

export async function verifySessionToken(token: string): Promise<string | null> {
  const key = getSecretKey();
  try {
    const { payload } = await jwtVerify(token, key);
    return typeof payload.sub === 'string' ? payload.sub : null;
  } catch {
    // Invalid, expired or tampered token: treat as signed out
    return null;
  }
}

export async function createSessionCookie(userId: string): Promise<void> {
  const token = await signSessionToken(userId);
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
    secure: process.env.NODE_ENV === 'production',
  });
}

export async function destroySession(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE_NAME);
}
