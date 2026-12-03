import { date, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './core';

/**
 * ผู้อนุมัติแทน: while an approver is away (startDate–endDate, Bangkok dates, both days included) the
 * delegate decides the approvals that would wait on them. Cancelling keeps the row, so who set it,
 * for when, and who stopped it stay on record.
 */
export const approvalDelegations = pgTable(
  'approval_delegations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    delegatorId: uuid('delegator_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    delegateId: uuid('delegate_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    reason: text('reason').default('').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    cancelledBy: uuid('cancelled_by').references(() => users.id),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  },
  (t) => [index('approval_delegations_delegate_idx').on(t.delegateId), index('approval_delegations_delegator_idx').on(t.delegatorId)],
);
