import { describe, expect, test } from 'vitest';
import { poApprovalWaitsOn, poFallsToOwner } from '@/domain/po-approval';

describe('po approval routing', () => {
  test('the owner only steps in when no other head or GM can approve', () => {
    expect(poFallsToOwner('buyer', ['head'])).toBe(false);
    expect(poFallsToOwner('head', ['head'])).toBe(true);
    expect(poFallsToOwner('buyer', [])).toBe(true);
  });

  test('queues a PO for the head, and for the owner only as the fallback', () => {
    const head = { roles: ['PURCHASING_HEAD'] };
    const owner = { roles: ['OWNER'] };
    expect(poApprovalWaitsOn(head, 'buyer', ['head'], true)).toBe(true);
    expect(poApprovalWaitsOn(owner, 'buyer', ['head'], true)).toBe(false);
    expect(poApprovalWaitsOn(owner, 'head', ['head'], true)).toBe(true);
    expect(poApprovalWaitsOn(head, 'head', ['head'], false)).toBe(false);
  });
});
