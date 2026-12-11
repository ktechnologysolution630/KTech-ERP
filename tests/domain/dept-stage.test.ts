import { describe, expect, it } from 'vitest';
import { defaultDeptFilter, deptsOfRoles, poStage, prStage, prvStage, pvStage, stockAdjustStage, tripStage } from '@/domain/dept-stage';

const base = {
  route: 'LABOR' as const,
  payFirst: true,
  overrunPending: false,
  receive: 'NONE' as const,
  closedShort: false,
  fullyPaid: false,
  anyMoneyStarted: false,
  billsCoverTotal: false,
  inFlight: [],
};

describe('department stages', () => {
  it('a PR with several POs shows the one furthest behind and how many are there', () => {
    const s = prStage({
      status: 'APPROVED',
      linesWithoutPo: false,
      poStages: [
        { dept: 'EXTERNAL', label: 'รอผู้ขายส่งของ', rank: 20 },
        { dept: 'PURCHASING_HEAD', label: 'รอหัวหน้าจัดซื้อตรวจ', rank: 12 },
        { dept: 'DONE', label: 'จบแล้ว', rank: 1000 },
      ],
    });
    expect(s).toMatchObject({ dept: 'PURCHASING_HEAD', label: 'รอหัวหน้าจัดซื้อตรวจ (1/3 PO)' });
  });

  it('a PO checked by the purchasing head always waits for the owner', () => {
    expect(poStage({ ...base, status: 'PENDING_REVIEW' }).dept).toBe('PURCHASING_HEAD');
    expect(poStage({ ...base, status: 'PENDING_APPROVAL', overrunPending: true }).dept).toBe('OWNER');
    expect(poStage({ ...base, status: 'PENDING_APPROVAL' })).toMatchObject({ dept: 'OWNER', label: 'รอเจ้าของอนุมัติ' });
  });

  it('a stock adjustment or vehicle request the head approved waits for the owner', () => {
    expect(stockAdjustStage('PENDING').dept).toBe('PURCHASING_HEAD');
    expect(stockAdjustStage('PENDING_OWNER')).toMatchObject({ dept: 'OWNER', label: 'รอเจ้าของอนุมัติปรับยอด' });
    expect(tripStage('REQUESTED').dept).toBe('PURCHASING_HEAD');
    expect(tripStage('OWNER_REVIEW')).toMatchObject({ dept: 'OWNER', label: 'รอเจ้าของอนุมัติรถ' });
  });

  it('hired work waits for the site to claim the next installment', () => {
    expect(poStage({ ...base, status: 'APPROVED', nextInstallment: { index: 2, count: 4 } })).toMatchObject({
      dept: 'SITE',
      label: 'รอหน้างานขอเบิกงวด 2/4',
    });
  });

  it('a PRV on a PO goes to purchasing after the PM; one without a PO goes to the owner', () => {
    expect(prvStage({ status: 'PM_VERIFIED', hasPo: true }).dept).toBe('PURCHASING');
    expect(prvStage({ status: 'PM_VERIFIED', hasPo: false }).dept).toBe('OWNER');
    expect(prvStage({ status: 'PV_CREATED', hasPo: true, pv: { status: 'PENDING_APPROVAL' } }).label).toBe('รอเจ้าของอนุมัติจ่าย');
  });

  it('a paid PV still waits on a cheque or a missing 50 ทวิ', () => {
    expect(pvStage({ status: 'PAID', chequeStatus: 'ISSUED' }).dept).toBe('EXTERNAL');
    expect(pvStage({ status: 'PAID', whtCertMissing: true }).label).toBe('จ่ายแล้ว รอออก 50 ทวิ');
    expect(pvStage({ status: 'PAID' }).dept).toBe('DONE');
  });

  it('a list opens on the user’s own department when it has work there', () => {
    expect(deptsOfRoles(['GENERAL_MANAGER', 'FOREMAN'])).toEqual(['PURCHASING_HEAD', 'SITE']);
    expect(defaultDeptFilter(['FINANCE'], ['FINANCE', 'OWNER'])).toBe('FINANCE');
    expect(defaultDeptFilter(['FINANCE'], ['OWNER'])).toBe('ALL');
    expect(defaultDeptFilter(['ADMIN'], ['OWNER'])).toBe('ALL');
  });
});
