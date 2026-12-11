import { describe, expect, test } from 'vitest';
import { PO_APPROVER_ROLES, poSkipsHeadReview } from '@/domain/po-approval';

describe('po approval routing', () => {
  test('the owner approves every PO', () => {
    expect([...PO_APPROVER_ROLES]).toEqual(['OWNER']);
  });

  test("the head's check is skipped only when no other head can do it", () => {
    expect(poSkipsHeadReview('buyer', ['head'])).toBe(false);
    expect(poSkipsHeadReview('head', ['head'])).toBe(true);
    expect(poSkipsHeadReview('buyer', [])).toBe(true);
  });
});
