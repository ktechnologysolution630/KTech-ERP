import { pgTable, uuid, text, timestamp, numeric, date, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { type ExpenseEvidence } from '@/domain/advance';
import { type PettyCashClaimStatus, type PettyCashFundStatus, type PettyCashPayMethod } from '@/domain/petty-cash';
import { users } from './core';
import { projects } from './master';
import { receiptSubstitutes } from './advances';

/** วงเงินสดย่อย: a float held by one custodian, for the office or one project */
export const pettyCashFunds = pgTable(
  'petty_cash_funds',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    number: text('number').notNull(),
    name: text('name').notNull(),
    custodianId: uuid('custodian_id')
      .notNull()
      .references(() => users.id),
    projectId: uuid('project_id').references(() => projects.id),
    /** วงเงิน: what the custodian holds when every expense has been paid back */
    amount: numeric('amount', { precision: 16, scale: 2 }).notNull(),
    status: text('status').$type<PettyCashFundStatus>().default('ACTIVE').notNull(),
    /** When finance handed over the float, and from where */
    openedOn: date('opened_on').notNull(),
    openMethod: text('open_method').$type<PettyCashPayMethod>().default('CASH').notNull(),
    closedOn: date('closed_on'),
    closeMethod: text('close_method').$type<PettyCashPayMethod>(),
    note: text('note').default('').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('petty_cash_funds_number_idx').on(t.number), index('petty_cash_funds_custodian_idx').on(t.custodianId)],
);

/** ใบเบิกชดเชยเงินสดย่อย: the custodian asks for what was spent back */
export const pettyCashClaims = pgTable(
  'petty_cash_claims',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    number: text('number').notNull(),
    fundId: uuid('fund_id')
      .notNull()
      .references(() => pettyCashFunds.id),
    requestDate: date('request_date').notNull(),
    total: numeric('total', { precision: 16, scale: 2 }).notNull(),
    vat: numeric('vat', { precision: 16, scale: 2 }).default('0.00').notNull(),
    status: text('status').$type<PettyCashClaimStatus>().default('PENDING').notNull(),
    decidedBy: uuid('decided_by').references(() => users.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note').default('').notNull(),
    paidOn: date('paid_on'),
    payMethod: text('pay_method').$type<PettyCashPayMethod>(),
    paidBy: uuid('paid_by').references(() => users.id),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('petty_cash_claims_number_idx').on(t.number), index('petty_cash_claims_fund_idx').on(t.fundId)],
);

/** ใบสำคัญจ่ายเงินสดย่อย: one expense paid from the float */
export const pettyCashVouchers = pgTable(
  'petty_cash_vouchers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    number: text('number').notNull(),
    fundId: uuid('fund_id')
      .notNull()
      .references(() => pettyCashFunds.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').references(() => projects.id),
    spentOn: date('spent_on').notNull(),
    description: text('description').notNull(),
    /** Who was paid (shop, worker), as on the receipt */
    paidTo: text('paid_to').default('').notNull(),
    /** What was paid, VAT included */
    amount: numeric('amount', { precision: 16, scale: 2 }).notNull(),
    vat: numeric('vat', { precision: 16, scale: 2 }).default('0.00').notNull(),
    evidence: text('evidence').$type<ExpenseEvidence>().default('RECEIPT').notNull(),
    reference: text('reference').default('').notNull(),
    substituteId: uuid('substitute_id').references(() => receiptSubstitutes.id),
    /** The claim it was put on; cleared when that claim is rejected or cancelled */
    claimId: uuid('claim_id').references(() => pettyCashClaims.id, { onDelete: 'set null' }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('petty_cash_vouchers_number_idx').on(t.number),
    index('petty_cash_vouchers_fund_idx').on(t.fundId),
    index('petty_cash_vouchers_claim_idx').on(t.claimId),
  ],
);
