import { date, index, numeric, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './core';
import { pos } from './po';
import { pvs } from './finance';

/**
 * แอดมินจัดซื้อ-บัญชี follows the paper side of a PO between purchasing and accounting: purchasing sends
 * the PO's documents to the admin in the system, the admin takes them in, then closes the follow-up once
 * every bill is in. One row per PO, made the first time either side touches it.
 */
export const poDocFollows = pgTable('po_doc_follows', {
  poId: uuid('po_id')
    .primaryKey()
    .references(() => pos.id, { onDelete: 'cascade' }),
  /** ส่งเอกสารให้แอดมิน: purchasing handed the papers over (files filed on the PO) */
  sentAt: timestamp('sent_at', { withTimezone: true }),
  sentBy: uuid('sent_by').references(() => users.id),
  sentNote: text('sent_note').default('').notNull(),
  collectedAt: timestamp('collected_at', { withTimezone: true }),
  collectedBy: uuid('collected_by').references(() => users.id),
  /** Every bill of the PO is in and with accounting: it leaves the follow-up list */
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closedBy: uuid('closed_by').references(() => users.id),
  note: text('note').default('').notNull(),
});

/** With the admin, handed to accounting, then taken in by accounting */
export type VendorBillStatus = 'WITH_ADMIN' | 'SENT' | 'ACCEPTED' | 'CANCELLED';

/** A supplier's ใบแจ้งหนี้ / ใบวางบิล against a PO, as the admin received it. The scan is a PO attachment. */
export const vendorBillNotices = pgTable(
  'vendor_bill_notices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    poId: uuid('po_id')
      .notNull()
      .references(() => pos.id, { onDelete: 'cascade' }),
    billNo: text('bill_no').default('').notNull(),
    billDate: date('bill_date').notNull(),
    amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
    dueDate: date('due_date'),
    note: text('note').default('').notNull(),
    status: text('status').$type<VendorBillStatus>().default('WITH_ADMIN').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    sentBy: uuid('sent_by').references(() => users.id),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedBy: uuid('accepted_by').references(() => users.id),
  },
  (t) => [index('vendor_bill_notices_po_idx').on(t.poId), index('vendor_bill_notices_status_idx').on(t.status)],
);

/** The admin sent the supplier proof that a paid PV was paid (slip, cheque copy). The file is a PV attachment. */
export const pvPaymentProofs = pgTable('pv_payment_proofs', {
  pvId: uuid('pv_id')
    .primaryKey()
    .references(() => pvs.id, { onDelete: 'cascade' }),
  /** How it went to the supplier: LINE, อีเมล, ส่งพร้อมเช็ค… */
  channel: text('channel').default('').notNull(),
  note: text('note').default('').notNull(),
  /** Null for PVs paid before the follow-up began, marked sent by the migration */
  sentBy: uuid('sent_by').references(() => users.id),
  sentAt: timestamp('sent_at', { withTimezone: true }).defaultNow().notNull(),
});
