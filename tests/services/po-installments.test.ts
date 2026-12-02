import { beforeEach, describe, expect, it } from 'vitest';
import { D } from '@/domain/money';
import { approvePo, createPo, getPo, reviewPo, submitPo } from '@/server/services/po';
import { setPoInstallments } from '@/server/services/po-installments';
import { createPrv, getPrvPoPrefill, listClaimableInstallments } from '@/server/services/prv';
import { getInbox } from '@/server/services/inbox';
import { seedBasics, type SeededBasics } from '../helpers/fixtures';
import { createTestDb } from '../helpers/test-db';
import type { Db } from '@/db/client';

describe('finance splits an installment PO by %', () => {
  let db: Db;
  let f: SeededBasics;

  beforeEach(async () => {
    db = await createTestDb();
    f = await seedBasics(db);
  });

  async function approvedInstallmentPo() {
    // Purchasing picks แบ่งจ่ายหลายงวด without a schedule
    const po = await createPo(db, f.users.buyer, {
      projectId: f.projectA,
      vendorId: f.vendorPerson,
      paymentType: 'INSTALLMENT',
      vatMode: 'NONE',
      billDiscount: D(0),
      shipping: D(0),
      lines: [{ description: 'ค่าแรงช่างงานโครงสร้าง', qty: D(1), unitName: 'งาน', unitPrice: D(100000), discount: D(0) }],
    });
    await submitPo(db, f.users.buyer, po.id);
    await reviewPo(db, f.users.buyerHead, po.id);
    await approvePo(db, f.users.owner, po.id);
    return po.id;
  }

  const rows = [
    { name: 'งวดที่ 1', percent: 30, condition: 'AFTER_DELIVERY' as const },
    { name: 'งวดที่ 2', percent: 70, condition: 'AFTER_DELIVERY' as const },
  ];

  it('waits in finance inbox, finance splits it, then the site can claim each installment', async () => {
    const poId = await approvedInstallmentPo();
    const inbox = await getInbox(db, f.users.finance);
    expect(inbox.find((g) => g.key === 'PO_TO_SPLIT')?.items.map((i) => i.id)).toEqual([poId]);
    expect(await listClaimableInstallments(db, f.users.foreman)).toEqual([]);

    // Only finance (and owner/admin) set the shares
    await expect(setPoInstallments(db, f.users.buyer, poId, rows)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(setPoInstallments(db, f.users.finance, poId, [{ ...rows[0], percent: 50 }])).rejects.toMatchObject({ code: 'INSTALLMENT_SUM' });
    await setPoInstallments(db, f.users.finance, poId, rows);

    const po = await getPo(db, f.users.finance, poId);
    expect(po.installments.map((i) => [i.name, i.percent, i.amount])).toEqual([
      ['งวดที่ 1', '30.00', '30000.00'],
      ['งวดที่ 2', '70.00', '70000.00'],
    ]);
    expect((await getInbox(db, f.users.finance)).find((g) => g.key === 'PO_TO_SPLIT')).toBeUndefined();
    expect((await listClaimableInstallments(db, f.users.foreman)).map((i) => i.seq)).toEqual([1, 2]);

    // Once a claim is raised the shares are locked
    const prefill = await getPrvPoPrefill(db, f.users.foreman, poId, 1);
    await createPrv(db, f.users.foreman, {
      poId,
      projectId: prefill!.projectId,
      vendorId: prefill!.vendorId,
      category: 'CONTRACTOR_PROGRESS',
      installmentNo: 1,
      items: prefill!.items,
    });
    await expect(setPoInstallments(db, f.users.finance, poId, rows)).rejects.toMatchObject({ code: 'INSTALLMENTS_LOCKED' });
  });
});
