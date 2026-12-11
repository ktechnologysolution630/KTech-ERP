import { describe, expect, test } from 'vitest';
import { D } from '@/domain/money';
import { type Db } from '@/db/client';
import { createPr, submitPr, approvePr, getPr } from '@/server/services/pr';
import { createPo, submitPo, approvePo, markOrdered, getPo, reviewPo } from '@/server/services/po';
import { createReceipt } from '@/server/services/receipt';
import { createInvoice } from '@/server/services/invoice';
import { listOpenPayables } from '@/server/services/payable';
import { createPv, submitPv, approvePv, markPvPaid, cancelPv } from '@/server/services/pv';
import { trialBalance } from '@/server/services/gl';
import { createTestDb } from '../helpers/test-db';
import { EARLY_PAY_REASON } from '../helpers/receive';
import { seedBasics } from '../helpers/fixtures';

type Seeded = Awaited<ReturnType<typeof seedBasics>>;

/**
 * The money path PR -> PO -> receive -> bill -> PV -> pay must refuse every step that would
 * pay for goods that never came, pay twice, or pay without the owner. The happy paths live in
 * credit/prepaid/installment.test.ts; these are the guard rails.
 */
async function orderedCreditPo(db: Db, f: Seeded, qty = 100) {
  const pr = await createPr(db, f.users.foreman, {
    projectId: f.projectA,
    lines: [{ description: 'ปูนซีเมนต์', unitName: 'ถุง', qty: D(qty), estUnitPrice: D(100) }],
  });
  await submitPr(db, f.users.foreman, pr.id);
  await approvePr(db, f.users.pm, pr.id);
  const prDoc = await getPr(db, f.users.buyer, pr.id);
  const po = await createPo(db, f.users.buyer, {
    projectId: f.projectA,
    vendorId: f.vendorCo,
    paymentType: 'CREDIT',
    creditDays: 30,
    vatMode: 'INCLUSIVE',
    billDiscount: D(0),
    shipping: D(0),
    lines: [
      { prLineId: prDoc.lines[0]!.id, description: 'ปูนซีเมนต์', unitName: 'ถุง', qty: D(qty), unitPrice: D(107), discount: D(0) },
    ],
  });
  await submitPo(db, f.users.buyer, po.id);
  await reviewPo(db, f.users.buyerHead, po.id);
  await approvePo(db, f.users.owner, po.id);
  await markOrdered(db, f.users.buyer, po.id);
  const poDoc = await getPo(db, f.users.buyer, po.id);
  return { poId: po.id, poLineId: poDoc.lines[0]!.id };
}

async function billedPo(db: Db, f: Seeded, dueDate?: string) {
  const { poId, poLineId } = await orderedCreditPo(db, f);
  await createReceipt(db, f.users.foreman, { poId, receivedAt: '2026-11-02', lines: [{ poLineId, qty: D(100) }] });
  await createInvoice(db, f.users.finance, { poId, invoiceNo: 'IV-GUARD-1', invoiceDate: '2026-11-04', dueDate, beforeVat: D(10000), vat: D(700) });
  const [payable] = await listOpenPayables(db, f.users.finance, {});
  return { poId, payableId: payable!.id };
}

const code = (p: Promise<unknown>) => p.then(() => 'OK', (e: { code?: string }) => e.code ?? String(e));

describe('money guards: PR -> PO -> receive -> bill -> PV -> pay', () => {
  test('goods cannot be received beyond what the PO ordered', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const { poId, poLineId } = await orderedCreditPo(db, f);
    await createReceipt(db, f.users.foreman, { poId, receivedAt: '2026-11-02', lines: [{ poLineId, qty: D(60) }] });
    expect(await code(createReceipt(db, f.users.foreman, { poId, receivedAt: '2026-11-03', lines: [{ poLineId, qty: D(41) }] }))).toBe('OVER_RECEIPT');
    expect(await code(createReceipt(db, f.users.foreman, { poId, receivedAt: '2026-11-03', lines: [{ poLineId, qty: D(0) }] }))).toBe('INVALID_QTY');
  });

  test('a credit bill waits for the goods and never exceeds what arrived', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const { poId, poLineId } = await orderedCreditPo(db, f);
    const bill = (no: string, beforeVat: number, vat: number) =>
      createInvoice(db, f.users.finance, { poId, invoiceNo: no, invoiceDate: '2026-11-04', beforeVat: D(beforeVat), vat: D(vat) });

    expect(await code(bill('IV-1', 10000, 700))).toBe('NOT_RECEIVED');
    await createReceipt(db, f.users.foreman, { poId, receivedAt: '2026-11-02', lines: [{ poLineId, qty: D(50) }] });
    // Half arrived (฿5,350): billing the whole PO is refused, billing half is fine
    expect(await code(bill('IV-1', 10000, 700))).toBe('INVOICE_EXCEEDS_RECEIVED');
    expect(await code(bill('IV-1', 5000, 350))).toBe('OK');
    // The same bill number from the same vendor cannot be entered twice
    expect(await code(bill('IV-1', 100, 7))).toBe('DUPLICATE_INVOICE');
    // Gross must equal before-VAT + VAT
    expect(
      await code(createInvoice(db, f.users.finance, { poId, invoiceNo: 'IV-2', invoiceDate: '2026-11-04', beforeVat: D(100), vat: D(7), gross: D(200) })),
    ).toBe('INVALID_TOTAL');
  });

  test('a PO that is not approved cannot be received or billed', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const pr = await createPr(db, f.users.foreman, {
      projectId: f.projectA,
      lines: [{ description: 'ทราย', unitName: 'คิว', qty: D(10), estUnitPrice: D(100) }],
    });
    await submitPr(db, f.users.foreman, pr.id);
    await approvePr(db, f.users.pm, pr.id);
    const prDoc = await getPr(db, f.users.buyer, pr.id);
    const po = await createPo(db, f.users.buyer, {
      projectId: f.projectA,
      vendorId: f.vendorCo,
      paymentType: 'CREDIT',
      creditDays: 30,
      vatMode: 'INCLUSIVE',
      billDiscount: D(0),
      shipping: D(0),
      lines: [{ prLineId: prDoc.lines[0]!.id, description: 'ทราย', unitName: 'คิว', qty: D(10), unitPrice: D(100), discount: D(0) }],
    });
    const poLineId = (await getPo(db, f.users.buyer, po.id)).lines[0]!.id;
    expect(await code(createReceipt(db, f.users.foreman, { poId: po.id, receivedAt: '2026-11-02', lines: [{ poLineId, qty: D(1) }] }))).toBe('INVALID_STATE');
    expect(
      await code(createInvoice(db, f.users.finance, { poId: po.id, invoiceNo: 'IV-X', invoiceDate: '2026-11-04', beforeVat: D(100), vat: D(7) })),
    ).toBe('INVALID_STATUS');
  });

  test('a payable goes into one PV at a time, and comes back if that PV is cancelled', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const { payableId } = await billedPo(db, f);
    const first = await createPv(db, f.users.finance, { vendorId: f.vendorCo, payableIds: [payableId], whtRates: { [payableId]: 0 } });
    expect(await code(createPv(db, f.users.finance, { vendorId: f.vendorCo, payableIds: [payableId], whtRates: { [payableId]: 0 } }))).toBe(
      'PAYABLE_NOT_OPEN',
    );
    await cancelPv(db, f.users.finance, first.id, 'ทดสอบยกเลิก');
    expect(await code(createPv(db, f.users.finance, { vendorId: f.vendorCo, payableIds: [payableId], whtRates: { [payableId]: 0 } }))).toBe('OK');
  });

  test('only the owner approves, money moves only after approval, and only once', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    // Due far in the future, so the early-payment rule applies whatever day the test runs
    const { payableId } = await billedPo(db, f, '2099-01-31');
    const pv = await createPv(db, f.users.finance, { vendorId: f.vendorCo, payableIds: [payableId], whtRates: { [payableId]: 0 } });
    const pay = () => markPvPaid(db, f.users.finance, pv.id, { paidAt: '2026-11-05', payMethod: 'TRANSFER' });

    expect(await code(pay())).toBe('INVALID_STATUS'); // still a draft
    await submitPv(db, f.users.finance, pv.id);
    expect(await code(pay())).toBe('INVALID_STATUS'); // waiting for the owner
    for (const notOwner of [f.users.finance, f.users.buyerHead, f.users.pm, f.users.admin]) {
      expect(await code(approvePv(db, notOwner, pv.id, EARLY_PAY_REASON))).toBe('FORBIDDEN');
    }
    // A bill not yet due needs the owner's reason
    expect(await code(approvePv(db, f.users.owner, pv.id))).toBe('EARLY_PAYMENT');
    await approvePv(db, f.users.owner, pv.id, EARLY_PAY_REASON);
    // Only finance or the owner records the payment
    expect(await code(markPvPaid(db, f.users.buyer, pv.id, { paidAt: '2026-11-05', payMethod: 'TRANSFER' }))).toBe('FORBIDDEN');
    // A cheque needs its number, bank and date
    expect(await code(markPvPaid(db, f.users.finance, pv.id, { paidAt: '2026-11-05', payMethod: 'CHEQUE' }))).toBe('CHEQUE_REQUIRED');
    expect(await code(pay())).toBe('OK');
    expect(await code(pay())).toBe('INVALID_STATUS'); // not twice
    expect(await code(cancelPv(db, f.users.finance, pv.id, 'ลองยกเลิกหลังจ่าย'))).toBe('INVALID_STATUS');
  });

  test('after the whole path the books balance and AP is cleared', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const { payableId } = await billedPo(db, f);
    const pv = await createPv(db, f.users.finance, { vendorId: f.vendorCo, payableIds: [payableId], whtRates: { [payableId]: 0 } });
    await submitPv(db, f.users.finance, pv.id);
    await approvePv(db, f.users.owner, pv.id, EARLY_PAY_REASON);
    await markPvPaid(db, f.users.finance, pv.id, { paidAt: '2026-11-05', payMethod: 'TRANSFER' });

    const tb = await trialBalance(db, f.users.finance, { from: '2026-01-01', to: '2026-12-31' });
    expect(tb.totals.closingDebit).toBeCloseTo(tb.totals.closingCredit, 2);
    expect(tb.rows.find((r) => r.code === '2110')).toMatchObject({ closingDebit: 0, closingCredit: 0 });
    expect(await listOpenPayables(db, f.users.finance, {})).toHaveLength(0);
  });
});
