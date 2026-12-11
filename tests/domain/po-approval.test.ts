import { describe, expect, it } from 'vitest';
import { isPoApproverRole, PO_APPROVER_ROLES } from '@/domain/po-approval';

describe('PO approval: the owner approves every PO after the purchasing head', () => {
  it('only the owner gives a PO its final approval', () => {
    expect(PO_APPROVER_ROLES).toEqual(['OWNER']);
    expect(isPoApproverRole(['OWNER'])).toBe(true);
  });

  it('the purchasing head and the GM never give the final approval', () => {
    expect(isPoApproverRole(['PURCHASING_HEAD'])).toBe(false);
    expect(isPoApproverRole(['GENERAL_MANAGER'])).toBe(false);
    expect(isPoApproverRole(['PURCHASING', 'PURCHASING_HEAD', 'ADMIN'])).toBe(false);
  });
});
