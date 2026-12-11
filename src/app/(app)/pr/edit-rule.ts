import { type PrStatus, type SessionUser } from '@/db/schema';
import { prEditMode } from '@/domain/pr-edit';

/**
 * Whether the edit button shows: the rule updatePr enforces (see domain/pr-edit), so it only shows
 * where saving works.
 */
export function canEditPr(actor: SessionUser, pr: { status: PrStatus; requestedBy: string }): boolean {
  return prEditMode(actor, pr) !== null;
}
