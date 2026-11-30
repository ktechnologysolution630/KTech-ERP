import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './core';

/**
 * The company password vault. The password and the notes are stored encrypted (AES-256-GCM, see
 * src/server/vault-crypto.ts); the rest is plain so the list can be searched without decrypting.
 */
export const vaultEntries = pgTable('vault_entries', {
  id: uuid('id').defaultRandom().primaryKey(),
  title: text('title').notNull(),
  category: text('category').default('').notNull(),
  url: text('url').default('').notNull(),
  username: text('username').default('').notNull(),
  passwordEnc: text('password_enc').notNull(),
  notesEnc: text('notes_enc').default('').notNull(),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  updatedBy: uuid('updated_by')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/** People other than administrators who may open the vault, chosen by an administrator */
export const vaultMembers = pgTable('vault_members', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  grantedBy: uuid('granted_by')
    .notNull()
    .references(() => users.id),
  grantedAt: timestamp('granted_at', { withTimezone: true }).defaultNow().notNull(),
});
