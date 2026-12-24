import { integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { SiteFormContent } from '@/domain/site-material-form';
import { users } from './core';

/**
 * Paper documents the company prints blank and fills in by hand (ตั้งค่า › อัปเดตเอกสาร).
 * Not the forms the system prints from its own data: those are form_templates.
 */
export const companyDocuments = pgTable('company_documents', {
  id: uuid('id').defaultRandom().primaryKey(),
  title: text('title').notNull(),
  /** Who fills it in and what happens to it next */
  description: text('description').default('').notNull(),
  /** The form the system can draw from edited items; null when the document is only ever uploaded */
  template: text('template').$type<'SITE_MATERIAL'>(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

/** Every PDF a document has had; the highest version is the one in use */
export const companyDocumentVersions = pgTable(
  'company_document_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => companyDocuments.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    url: text('url').notNull(),
    /** What changed, typed by the person uploading */
    note: text('note').default('').notNull(),
    /** Null for the version that came with the system */
    uploadedBy: uuid('uploaded_by').references(() => users.id),
    /** The items this version was made from in the app; null for an uploaded file */
    content: jsonb('content').$type<SiteFormContent>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('company_document_versions_no_idx').on(t.documentId, t.version)],
);
