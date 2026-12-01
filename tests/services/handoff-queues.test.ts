import { beforeEach, describe, expect, test } from 'vitest';
import { eq } from 'drizzle-orm';
import { D } from '@/domain/money';
import { pvs, whtCerts } from '@/db/schema';
import { approvePo, createPo, reviewPo, submitPo } from '@/server/services/po';
import { createInvoice } from '@/server/services/invoice';
import { listOpenPayables } from '@/server/services/payable';
import { approvePv, createPv, markPvPaid, submitPv } from '@/server/services/pv';
import { issueMissingWhtCert, listPendingWhtCerts } from '@/server/services/wht-cert';
import { createPrv, getPrvPoPrefill, listClaimableReceivedPos, transitionPrv } from '@/server/services/prv';
import { createSalesDoc } from '@/server/services/sales-docs';
import { getInbox } from '@/server/services/inbox';
import { seedBasics, type SeededBasics } from '../helpers/fixtures';
import { EARLY_PAY_REASON, receiveAll } from '../helpers/receive';
import { createTestDb } from '../helpers/test-db';
import type { Db } from '@/db/client';

const group = async (db: Db, actor: Parameters<typeof getInbox>[1], key: string) => (await getInbox(db, actor)).find((g) => g.key === key);

describe('work waits at the next department', () => {
  let db: Db;
  let f: SeededBasics;

  beforeEach(async () => {
    db = await createTestDb();
    f = await seedBasics(db);
  });

  async function approvedPo(over: Partial<Parameters<typeof createPo>[2]> = {}) {
    const po = await createPo(db, f.users.buyer, {
      projectId: f.projectA,
      vendorId: f.vendorPerson,
      paymentType: 'CREDIT',
      creditDays: 0,
      vatMode: 'NONE',
      billDiscount: D(0),
      shipping: D(0),
      lines: [{ description: 'ค่าแรงติดตั้ง', qty: D(1), unitName: 'งาน', unitPrice: D(10000), discount: D(0) }],
      ...over,
    });
    await submitPo(db, f.users.buyer, po.id);
    await reviewPo(db, f.users.buyerHead, po.id);
    await approvePo(db, f.users.owner, po.id);
    return po.id;
  }

  test('a PV with tax withheld waits in the 50 ทวิ register until paid; a paid one without a certificate can be issued', async () => {
    const poId = await approvedPo({ projectId: null });
    await receiveAll(db, f.users.buyer, poId);
    await createInvoice(db, f.users.finance, { poId, invoiceNo: 'IV-1', invoiceDate: '2026-11-02', beforeVat: D(10000), vat: D(0) });
    const [p] = await listOpenPayables(db, f.users.finance, {});
    const created = await createPv(db, f.users.finance, { vendorId: f.vendorPerson, payableIds: [p!.id], whtRates: { [p!.id]: 3 } });
    await submitPv(db, f.users.finance, created.id);
    await approvePv(db, f.users.owner, created.id, EARLY_PAY_REASON);

    const waiting = await listPendingWhtCerts(db, f.users.finance);
    expect(waiting).toMatchObject([{ pvId: created.id, status: 'APPROVED', missing: false, wht: '300.00' }]);

    await markPvPaid(db, f.users.finance, created.id, { paidAt: '2026-11-03', payMethod: 'TRANSFER' });
    expect(await listPendingWhtCerts(db, f.users.finance)).toEqual([]);

    // A paid PV left without its certificate shows in finance's inbox and on the register, and one click issues it
    await db.update(pvs).set({ whtCertId: null }).where(eq(pvs.id, created.id));
    await db.delete(whtCerts).where(eq(whtCerts.pvId, created.id));
    expect((await group(db, f.users.finance, 'WHT_TO_ISSUE'))?.count).toBe(1);
    expect(await listPendingWhtCerts(db, f.users.finance)).toMatchObject([{ pvId: created.id, missing: true }]);
    await issueMissingWhtCert(db, f.users.finance, created.id);
    expect(await group(db, f.users.finance, 'WHT_TO_ISSUE')).toBeUndefined();
    const [cert] = await db.select().from(whtCerts).where(eq(whtCerts.pvId, created.id));
    expect(cert).toMatchObject({ status: 'ACTIVE', wht: '300.00' });
  });

  test('received hired work waits for the site to claim, then the claim waits for the PM', async () => {
    const poId = await approvedPo();
    expect(await listClaimableReceivedPos(db, f.users.foreman)).toEqual([]);
    await receiveAll(db, f.users.foreman, poId);

    const claim = await group(db, f.users.foreman, 'PO_TO_CLAIM');
    expect(claim?.items).toMatchObject([{ id: poId, href: `/prv/new?poId=${poId}`, amount: '10000.00' }]);

    const prefill = (await getPrvPoPrefill(db, f.users.foreman, poId))!;
    const prv = await createPrv(db, f.users.foreman, {
      poId,
      projectId: prefill.projectId,
      vendorId: prefill.vendorId,
      category: 'CONTRACTOR_PROGRESS',
      installmentNo: 1,
      retentionPercent: 0,
      whtRate: 3,
      vatRate: prefill.vatRate,
      items: prefill.items,
    });
    await transitionPrv(db, f.users.foreman, prv.id, 'submit');
    expect(await group(db, f.users.foreman, 'PO_TO_CLAIM')).toBeUndefined();

    const pmQueue = await group(db, f.users.pm, 'PRV_TO_ACT');
    expect(pmQueue?.items[0]).toMatchObject({ id: prv.id, href: `/prv/${prv.id}` });
    expect(pmQueue?.items[0]!.title).toContain('รอ PM ตรวจ');
  });

  test('a hired-work deposit (PREPAID) waits for the site to claim as soon as the PO is approved', async () => {
    const poId = await approvedPo({ paymentType: 'PREPAID' });
    expect(await listClaimableReceivedPos(db, f.users.foreman)).toMatchObject([{ poId, paymentType: 'PREPAID', remaining: '10000.00' }]);
    expect((await group(db, f.users.foreman, 'PO_TO_CLAIM'))?.items[0]?.title).toContain('จ่ายล่วงหน้า');
  });

  test('a received credit PO outside a project waits for finance to record the vendor bill', async () => {
    const poId = await approvedPo({ projectId: null });
    expect(await group(db, f.users.finance, 'PO_TO_BILL')).toBeUndefined();
    await receiveAll(db, f.users.buyer, poId);
    expect((await group(db, f.users.finance, 'PO_TO_BILL'))?.items).toMatchObject([{ id: poId, href: `/invoices/new?poId=${poId}` }]);
    await createInvoice(db, f.users.finance, { poId, invoiceNo: 'IV-2', invoiceDate: '2026-11-02', beforeVat: D(10000), vat: D(0) });
    expect(await group(db, f.users.finance, 'PO_TO_BILL')).toBeUndefined();
  });

  test('sales: an SO waits for its tax invoice, a tax invoice waits for its receipt', async () => {
    const lines = [{ name: 'งานบริการ', qty: 1, unit: 'งาน', unitPrice: 1000 }];
    const so = await createSalesDoc(db, f.users.finance, { kind: 'SO', docDate: '2026-11-10', customerName: 'ลูกค้า ก', vatMode: 'NONE', lines });
    expect((await group(db, f.users.finance, 'SO_TO_INVOICE'))?.items).toMatchObject([{ id: so.id }]);

    const ti = await createSalesDoc(db, f.users.finance, { kind: 'TI', docDate: '2026-11-11', customerName: 'ลูกค้า ก', vatMode: 'NONE', lines }, { sourceId: so.id });
    expect(await group(db, f.users.finance, 'SO_TO_INVOICE')).toBeUndefined();
    expect((await group(db, f.users.finance, 'TI_TO_COLLECT'))?.items).toMatchObject([{ id: ti.id, amount: '1000.00' }]);

    await createSalesDoc(db, f.users.finance, { kind: 'RC', docDate: '2026-11-12', customerName: 'ลูกค้า ก', vatMode: 'NONE', lines: [{ ...lines[0]!, unitPrice: 400 }] }, { sourceId: ti.id });
    expect((await group(db, f.users.finance, 'TI_TO_COLLECT'))?.items[0]!.amount).toBe('600.00');
    await createSalesDoc(db, f.users.finance, { kind: 'RC', docDate: '2026-11-13', customerName: 'ลูกค้า ก', vatMode: 'NONE', lines: [{ ...lines[0]!, unitPrice: 600 }] }, { sourceId: ti.id });
    expect(await group(db, f.users.finance, 'TI_TO_COLLECT')).toBeUndefined();
  });
});
