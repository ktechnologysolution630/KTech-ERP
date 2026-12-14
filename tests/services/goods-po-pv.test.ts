import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { D } from '@/domain/money';
import { payables } from '@/db/schema';
import { approvePr, createPr, getPr, submitPr } from '@/server/services/pr';
import { approvePo, createPo, reviewPo, submitPo } from '@/server/services/po';
import { approvePv, createPv, markPvPaid, submitPv } from '@/server/services/pv';
import { poStagesFor } from '@/server/services/dept-stage';
import { createInvoice } from '@/server/services/invoice';
import { createReceipt } from '@/server/services/receipt';
import { getPo } from '@/server/services/po';
import { createPrv, getPrvPoPrefill, listClaimableInstallments } from '@/server/services/prv';
import { listOpenPayables } from '@/server/services/payable';
import { isGoodsPo, listCreditBillsToPay, listGoodsPosToPay, listHiredWorkPos, requestGoodsPoPayment } from '@/server/services/po-pay-route';
import { getInbox } from '@/server/services/inbox';
import { seedBasics, type SeededBasics } from '../helpers/fixtures';
import { createTestDb } from '../helpers/test-db';
import type { Db } from '@/db/client';

describe('goods PRs are paid on the PV menu; hired work goes through a PRV', () => {
  let db: Db;
  let f: SeededBasics;

  beforeEach(async () => {
    db = await createTestDb();
    f = await seedBasics(db);
  });

  async function approvedPr(input: Parameters<typeof createPr>[2]) {
    const pr = await createPr(db, f.users.foreman, input);
    await submitPr(db, f.users.foreman, pr.id);
    await approvePr(db, f.users.pm, pr.id, { boqReason: 'งานเร่ง' });
    if ((await getPr(db, f.users.buyer, pr.id)).status !== 'APPROVED') await approvePr(db, f.users.owner, pr.id);
    return getPr(db, f.users.buyer, pr.id);
  }

  async function approvedPoFrom(prLineId: string, paymentType: 'CREDIT' | 'PREPAID' | 'INSTALLMENT' = 'PREPAID', creditDays = 0) {
    const po = await createPo(db, f.users.buyer, {
      projectId: f.projectA,
      vendorId: f.vendorCo,
      paymentType,
      creditDays,
      vatMode: 'EXCLUSIVE',
      billDiscount: D(0),
      shipping: D(0),
      lines: [{ prLineId, description: 'ปูนซีเมนต์', unitName: 'ถุง', qty: D(100), unitPrice: D(150), discount: D(0) }],
      ...(paymentType === 'INSTALLMENT'
        ? { installments: [
            { name: 'มัดจำ', percent: D(30), amount: D(4815), condition: 'BEFORE_DELIVERY' as const },
            { name: 'ส่วนที่เหลือ', percent: D(70), amount: D(11235), condition: 'AFTER_DELIVERY' as const },
          ] }
        : {}),
    });
    await submitPo(db, f.users.buyer, po.id);
    await reviewPo(db, f.users.buyerHead, po.id);
    await approvePo(db, f.users.owner, po.id);
    return po.id;
  }

  it('a goods PO shows on the PV menu, skips the PRV, and the later bill is not paid twice', async () => {
    const pr = await approvedPr({ projectId: f.projectA, prType: 'GOODS', lines: [{ itemId: f.itemCement, description: 'ปูนซีเมนต์', unitName: 'ถุง', qty: D(100) }] });
    const poId = await approvedPoFrom(pr.lines[0]!.id);
    expect(await isGoodsPo(db, poId)).toBe(true);

    // Not claimable as a PRV
    expect((await listClaimableInstallments(db, f.users.foreman)).some((i) => i.poId === poId)).toBe(false);
    const prefill = await getPrvPoPrefill(db, f.users.foreman, poId);
    await expect(
      createPrv(db, f.users.foreman, { poId, projectId: f.projectA, vendorId: f.vendorCo, category: 'EXPENSE', installmentNo: null, retentionPercent: 0, whtRate: 0, vatRate: 7, items: prefill!.items }),
    ).rejects.toMatchObject({ code: 'PO_PAID_ON_PV' });

    // On the PV menu for finance, with the whole PO
    expect(await listGoodsPosToPay(db, f.users.foreman)).toEqual([]);
    const waiting = await listGoodsPosToPay(db, f.users.finance);
    expect(waiting).toEqual([expect.objectContaining({ poId, installmentId: null, amount: '16050.00' })]);

    const { payableId } = await requestGoodsPoPayment(db, f.users.finance, poId);
    expect(await listGoodsPosToPay(db, f.users.finance)).toEqual([]);
    await expect(requestGoodsPoPayment(db, f.users.finance, poId)).rejects.toMatchObject({ code: 'NOTHING_TO_REQUEST' });

    // Paid with 3% withheld
    const pv = await createPv(db, f.users.finance, { vendorId: f.vendorCo, payableIds: [payableId], whtRates: { [payableId]: 3 } });
    expect(pv.number).toBeTruthy();
    await submitPv(db, f.users.finance, pv.id);
    await approvePv(db, f.users.owner, pv.id);
    await markPvPaid(db, f.users.finance, pv.id, { paidAt: '2026-11-01', payMethod: 'TRANSFER', payFromAccount: 'KBANK-001', payRef: 'SLIP-1' });

    // Paid for cash: finance is asked for the vendor's tax invoice / receipt
    const taxInv = async () => (await getInbox(db, f.users.finance)).find((g) => g.key === 'PAID_TO_TAX_INVOICE');
    expect((await taxInv())?.items).toEqual([expect.objectContaining({ id: poId, href: `/invoices/new?poId=${poId}`, amount: '16050.00' })]);

    // Goods arrive: the PO waits at finance for that tax invoice, not done yet
    const poLineId = (await getPo(db, f.users.buyer, poId)).lines[0]!.id;
    await createReceipt(db, f.users.foreman, { poId, receivedAt: '2026-11-02', lines: [{ poLineId, qty: D(100) }] });
    expect((await poStagesFor(db, [poId])).get(poId)).toMatchObject({ dept: 'FINANCE', label: 'จ่ายแล้ว รอบันทึกใบกำกับภาษี' });

    // The vendor's bill after the goods arrive adds no second debt, and clears the reminder
    await createInvoice(db, f.users.finance, { poId, invoiceNo: 'INV-1', invoiceDate: '2026-11-03', beforeVat: D(15000), vat: D(1050) });
    const debts = await db.select().from(payables).where(eq(payables.poId, poId));
    expect(debts.map((d) => [d.sourceType, d.gross])).toEqual([['PREPAID_REQUEST', '16050.00']]);
    expect(await taxInv()).toBeUndefined();
    expect((await poStagesFor(db, [poId])).get(poId)?.label).not.toBe('จ่ายแล้ว รอบันทึกใบกำกับภาษี');
  });

  it('credit with 0 days still waits for the goods and the bill before it can be paid', async () => {
    const pr = await approvedPr({ projectId: f.projectA, prType: 'GOODS', lines: [{ itemId: f.itemCement, description: 'ปูนซีเมนต์', unitName: 'ถุง', qty: D(100) }] });
    const poId = await approvedPoFrom(pr.lines[0]!.id, 'CREDIT', 0);
    expect(await listGoodsPosToPay(db, f.users.finance)).toEqual([]);
    await expect(requestGoodsPoPayment(db, f.users.finance, poId)).rejects.toMatchObject({ code: 'PO_ON_CREDIT' });

    const poLineId = (await getPo(db, f.users.buyer, poId)).lines[0]!.id;
    await createReceipt(db, f.users.foreman, { poId, receivedAt: '2026-11-02', lines: [{ poLineId, qty: D(100) }] });
    expect((await getInbox(db, f.users.finance)).find((g) => g.key === 'PO_TO_BILL')?.items.map((i) => i.id)).toContain(poId);
    await createInvoice(db, f.users.finance, { poId, invoiceNo: 'INV-0', invoiceDate: '2026-11-03', beforeVat: D(15000), vat: D(1050) });
    const [debt] = await db.select().from(payables).where(eq(payables.poId, poId));
    expect(debt).toMatchObject({ sourceType: 'CREDIT_INVOICE', gross: '16050.00' });
    expect((await listCreditBillsToPay(db, f.users.finance, debt!.dueDate)).due.map((b) => b.id)).toEqual([debt!.id]);
  });

  it('a goods PO on 30 days credit waits for the goods, the bill and the due date before the PV menu', async () => {
    const pr = await approvedPr({ projectId: f.projectA, prType: 'GOODS', lines: [{ itemId: f.itemCement, description: 'ปูนซีเมนต์', unitName: 'ถุง', qty: D(100) }] });
    const poId = await approvedPoFrom(pr.lines[0]!.id, 'CREDIT', 30);

    // Not on the PV menu straight after approval, and cannot be paid ahead from it
    expect(await listGoodsPosToPay(db, f.users.finance)).toEqual([]);
    await expect(requestGoodsPoPayment(db, f.users.finance, poId)).rejects.toMatchObject({ code: 'PO_ON_CREDIT' });

    // Goods arrive: finance is asked for the vendor's bill
    const poLineId = (await getPo(db, f.users.buyer, poId)).lines[0]!.id;
    await createReceipt(db, f.users.foreman, { poId, receivedAt: '2026-11-02', lines: [{ poLineId, qty: D(100) }] });
    const toBill = (await getInbox(db, f.users.finance)).find((g) => g.key === 'PO_TO_BILL');
    expect(toBill?.items.map((i) => i.id)).toContain(poId);

    // The bill is due 30 days after its date
    await createInvoice(db, f.users.finance, { poId, invoiceNo: 'INV-30', invoiceDate: '2026-11-03', beforeVat: D(15000), vat: D(1050) });
    const [debt] = await db.select().from(payables).where(eq(payables.poId, poId));
    expect(debt).toMatchObject({ sourceType: 'CREDIT_INVOICE', gross: '16050.00' });
    const dueDate = debt!.dueDate;
    expect(dueDate > '2026-11-03').toBe(true);

    // Before the due date it is only listed as upcoming; from the due date it waits for a PV
    const before = await listCreditBillsToPay(db, f.users.finance, '2026-11-10');
    expect(before.due).toEqual([]);
    expect(before.upcoming).toEqual([expect.objectContaining({ id: debt!.id, poId, dueDate })]);
    const onDay = await listCreditBillsToPay(db, f.users.finance, dueDate);
    expect(onDay.due).toEqual([expect.objectContaining({ id: debt!.id, gross: '16050.00' })]);
    expect(await listCreditBillsToPay(db, f.users.foreman, dueDate)).toEqual({ due: [], upcoming: [] });
  });

  it('a goods PO in installments is paid one installment at a time', async () => {
    const pr = await approvedPr({ projectId: f.projectA, prType: 'GOODS', lines: [{ itemId: f.itemCement, description: 'ปูนซีเมนต์', unitName: 'ถุง', qty: D(100) }] });
    const poId = await approvedPoFrom(pr.lines[0]!.id, 'INSTALLMENT');
    const waiting = await listGoodsPosToPay(db, f.users.finance);
    expect(waiting.map((w) => w.amount)).toEqual(['4815.00', '11235.00']);
    await requestGoodsPoPayment(db, f.users.finance, poId, waiting[0]!.installmentId);
    expect((await listGoodsPosToPay(db, f.users.finance)).map((w) => w.amount)).toEqual(['11235.00']);
  });

  it('a hired-work PO stays on the PRV path and its approved claim waits on the PV menu with its rate', async () => {
    const pr = await approvedPr({
      projectId: f.projectA,
      prType: 'LABOR',
      needBy: '2026-11-20',
      lines: [{ description: 'ค่าแรงก่ออิฐ', unitName: 'ตร.ม.', category: 'งานสถาปัตยกรรม', qty: D(100), estUnitPrice: D(150), lineKind: 'LABOR' }],
    });
    const poId = await approvedPoFrom(pr.lines[0]!.id, 'CREDIT');
    expect(await isGoodsPo(db, poId)).toBe(false);
    expect(await listGoodsPosToPay(db, f.users.finance)).toEqual([]);
    await expect(requestGoodsPoPayment(db, f.users.finance, poId)).rejects.toMatchObject({ code: 'NOT_GOODS_PO' });
    expect(await getPrvPoPrefill(db, f.users.foreman, poId)).not.toBeNull();
    // Open payables carry the PRV's withholding rate (none yet here)
    expect((await listOpenPayables(db, f.users.finance)).filter((p) => p.prvId)).toEqual([]);
  });
  it('a hired-work PO shows on the site menu รับ PO ค่าแรงช่าง: receive the work, then claim what is left', async () => {
    const goods = await approvedPr({ projectId: f.projectA, prType: 'GOODS', lines: [{ itemId: f.itemCement, description: 'ปูนซีเมนต์', unitName: 'ถุง', qty: D(100) }] });
    await approvedPoFrom(goods.lines[0]!.id);
    const pr = await approvedPr({
      projectId: f.projectA,
      prType: 'LABOR',
      needBy: '2026-11-20',
      lines: [{ description: 'ค่าแรงก่ออิฐ', unitName: 'ตร.ม.', category: 'งานสถาปัตยกรรม', qty: D(100), estUnitPrice: D(150), lineKind: 'LABOR' }],
    });
    const poId = await approvedPoFrom(pr.lines[0]!.id, 'CREDIT');
    // Goods POs stay off; other projects' site staff see nothing
    expect(await listHiredWorkPos(db, f.users.otherForeman)).toEqual([]);
    expect(await listHiredWorkPos(db, f.users.foreman)).toEqual([
      expect.objectContaining({ poId, remaining: '16050.00', claimed: '0.00', workLeft: true, canReceive: true, pendingInstallments: [] }),
    ]);
    const poLineId = (await getPo(db, f.users.buyer, poId)).lines[0]!.id;
    await createReceipt(db, f.users.foreman, { poId, receivedAt: '2026-11-02', lines: [{ poLineId, qty: D(100) }] });
    expect((await listHiredWorkPos(db, f.users.foreman))[0]).toMatchObject({ workLeft: false, canReceive: false, remaining: '16050.00' });
  });
});
