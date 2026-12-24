import { index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './core';
import { projects } from './master';

/**
 * DRAFT: written by the system from new album photos, waiting for an admin.
 * APPROVED: will go to the page at scheduledAt. POSTED: on the page. SKIPPED: an admin chose not to post.
 * FAILED: Facebook refused it; the error says why and an admin may approve it again.
 */
/** POSTING: a run has taken it and is putting it on the page right now */
export type FacebookPostStatus = 'DRAFT' | 'APPROVED' | 'POSTING' | 'POSTED' | 'SKIPPED' | 'FAILED';

/** One Facebook Page post about one project, made from photos uploaded to that project's albums. */
export const facebookPosts = pgTable(
  'facebook_posts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    status: text('status').$type<FacebookPostStatus>().default('DRAFT').notNull(),
    caption: text('caption').default('').notNull(),
    /** Attachment ids of the photos in this post, in order */
    photoIds: jsonb('photo_ids').$type<string[]>().default([]).notNull(),
    /** Every new photo this draft was made from, chosen or not, so none of them is offered again */
    sourcePhotoIds: jsonb('source_photo_ids').$type<string[]>().default([]).notNull(),
    /** When an approved post goes to the page */
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
    approvedBy: uuid('approved_by').references(() => users.id),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    /** Facebook's id of the post, for the link back to it */
    facebookPostId: text('facebook_post_id'),
    error: text('error').default('').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('facebook_posts_project_idx').on(t.projectId, t.createdAt),
    index('facebook_posts_status_idx').on(t.status, t.scheduledAt),
  ],
);
