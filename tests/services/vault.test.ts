import { describe, expect, test } from 'vitest';
import { vaultEntries } from '@/db/schema';
import { decryptSecret, encryptSecret } from '@/server/vault-crypto';
import {
  canOpenVault,
  createVaultEntry,
  deleteVaultEntry,
  listVaultEntries,
  listVaultLog,
  revealVaultEntry,
  setVaultMember,
  updateVaultEntry,
} from '@/server/services/vault';
import { createTestDb } from '../helpers/test-db';
import { seedBasics } from '../helpers/fixtures';

const entry = { title: 'K-Biz', category: 'ธนาคาร', url: 'kbiz.kasikornbank.com', username: 'ktec01', password: 'S3cret!รหัส', notes: 'OTP เบอร์ 081' };

describe('vault crypto', () => {
  test('round-trips text, uses a fresh nonce, and refuses another key', () => {
    const env = { AUTH_SECRET: 'a'.repeat(40), NODE_ENV: 'production' } as NodeJS.ProcessEnv;
    const a = encryptSecret('รหัสผ่าน-123', env);
    expect(a.startsWith('v1:')).toBe(true);
    expect(a).not.toContain('รหัสผ่าน');
    expect(encryptSecret('รหัสผ่าน-123', env)).not.toBe(a);
    expect(decryptSecret(a, env)).toBe('รหัสผ่าน-123');
    expect(() => decryptSecret(a, { ...env, AUTH_SECRET: 'b'.repeat(40) })).toThrow(/กุญแจ/);
    // VAULT_SECRET takes over from AUTH_SECRET
    const own = { ...env, VAULT_SECRET: 'c'.repeat(40) } as NodeJS.ProcessEnv;
    expect(() => decryptSecret(a, own)).toThrow();
    expect(decryptSecret(encryptSecret('x', own), own)).toBe('x');
    expect(encryptSecret('', env)).toBe('');
  });
});

describe('password vault', () => {
  test('admin and granted users only; passwords stored encrypted; reveals logged', async () => {
    const db = await createTestDb();
    const { users } = await seedBasics(db);

    expect(await canOpenVault(db, users.admin)).toBe(true);
    expect(await canOpenVault(db, users.finance)).toBe(false);
    await expect(listVaultEntries(db, users.finance)).rejects.toThrow(/สิทธิ์/);
    await expect(setVaultMember(db, users.owner, users.finance.id, true)).rejects.toThrow(/ผู้ดูแลระบบ/);

    const id = await createVaultEntry(db, users.admin, entry);
    const [row] = await db.select().from(vaultEntries);
    expect(row!.passwordEnc).not.toContain('S3cret');
    expect(row!.notesEnc).not.toContain('OTP');

    const [listed] = await listVaultEntries(db, users.admin);
    expect(listed).toMatchObject({ title: 'K-Biz', username: 'ktec01', hasNotes: true });
    expect(JSON.stringify(listed)).not.toContain('S3cret');

    await setVaultMember(db, users.admin, users.finance.id, true);
    expect(await canOpenVault(db, users.finance)).toBe(true);
    expect(await revealVaultEntry(db, users.finance, id, 'COPY')).toEqual({ password: 'S3cret!รหัส', notes: 'OTP เบอร์ 081' });

    // Blank password keeps the old one
    await updateVaultEntry(db, users.finance, id, { ...entry, password: '', title: 'K-Biz ใหม่' });
    expect((await revealVaultEntry(db, users.admin, id, 'VIEW')).password).toBe('S3cret!รหัส');

    await setVaultMember(db, users.admin, users.finance.id, false);
    await expect(revealVaultEntry(db, users.finance, id, 'VIEW')).rejects.toThrow(/สิทธิ์/);

    await deleteVaultEntry(db, users.admin, id);
    expect(await listVaultEntries(db, users.admin)).toEqual([]);

    const log = await listVaultLog(db, users.admin);
    expect(log.map((l) => l.action).reverse()).toEqual(['CREATE', 'GRANT', 'COPY', 'UPDATE', 'VIEW', 'REVOKE', 'DELETE']);
    expect(log.find((l) => l.action === 'COPY')!.userName).toBe(users.finance.name);
  });
});
