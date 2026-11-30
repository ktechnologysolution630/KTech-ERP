import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { DomainError } from '@/domain/errors';
import { resolveAuthSecret } from '@/server/auth/session';

/**
 * Encryption for the password vault: AES-256-GCM with a random 12-byte nonce per value.
 * The key comes from VAULT_SECRET, or from AUTH_SECRET when that is not set. Changing the secret
 * makes stored passwords unreadable, so it must stay the same once passwords are saved.
 * Stored form: "v1:" + base64(nonce | tag | ciphertext).
 */
const VERSION = 'v1:';

function vaultKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const own = env.VAULT_SECRET?.trim() ?? '';
  const secret = own.length >= 32 ? own : resolveAuthSecret(env);
  // Domain-separated so the vault key is never the same bytes as the session-signing key
  return createHash('sha256').update(`ktec-vault:${secret}`).digest();
}

export function encryptSecret(plain: string, env?: NodeJS.ProcessEnv): string {
  if (plain === '') return '';
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', vaultKey(env), nonce);
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return VERSION + Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64');
}

export function decryptSecret(stored: string, env?: NodeJS.ProcessEnv): string {
  if (stored === '') return '';
  if (!stored.startsWith(VERSION)) throw new DomainError('VAULT_FORMAT', 'รูปแบบข้อมูลรหัสผ่านไม่ถูกต้อง', 409);
  const raw = Buffer.from(stored.slice(VERSION.length), 'base64');
  try {
    const decipher = createDecipheriv('aes-256-gcm', vaultKey(env), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    throw new DomainError('VAULT_KEY', 'อ่านรหัสผ่านไม่ได้ เพราะกุญแจเข้ารหัสของระบบถูกเปลี่ยน (VAULT_SECRET / AUTH_SECRET)', 409);
  }
}
