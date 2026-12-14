import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { D } from '@/domain/money';
import { payables } from '@/db/schema';
import { approvePr, createPr, getPr, submitPr } from '@/server/services/pr';
import { approvePo, createPo, getPo, reviewPo, submitPo } from '@/server/services/po';
import { approvePv, createPv, markPvPaid, submitPv } from '@/server/services/pv';
import { createInvoice } from '@/server/services/invoice';
import { createReceipt } from '@/server/services/receipt';
import { requestGoodsPoPayment } from '@/server/services/po-pay-route';
import { poStagesFor, prStagesFor } from '@/server/services/dept-stage';
import { seedBasics, type SeededBasics } from '../helpers/fixtures';
import { createTestDb } from '../helpers/test-db';
import type { Db } from '@/db/client';

describe('department badges follow the work across departments', () => {
  let db: Db;
  let f: SeededBasics;

  beforeEach(async () => {
    db = await createTestDb();
    f = await seedBasics(db);
  });

  const prLabel = async (id: string) => (await prStagesFor(db, [id])).get(id)!;
  const poLabel = async (id: string, today?: string) => (await poStagesFor(db, [id], today)).get(id)!;

  async function goodsPr() {
    const pr = await createPr(db, f.users.foreman, {
      projectId: f.projectA,
      prType: 'GOODS',
      lines: [{ itemId: f.itemCement, description: 'ปูนซีเมนต์', unitName: 'ถุง', qty: D(100) }],
    });
    return pr.id;
  }

  async function poFrom(prId: string, creditDays: number, paymentType: 'CREDIT' | 'PREPAID' = 'CREDIT') {
    const prLineId = (await getPr(db, f.users.buyer, prId)).lines[0]!.id;
    const po = await createPo(db, f.users.buyer, {
      projectId: f.projectA,
      vendorId: f.vendorCo,
      paymentType,
      creditDays,
      vatMode: 'EXCLUSIVE',
      billDiscount: D(0),
      shipping: D(0),
      lines: [{ prLineId, description: 'ปูนซีเมนต์', unitName: 'ถุง', qty: D(100), unitPrice: D(150), discount: D(0) }],
    });
    return po.id;
  }

  it('a cash goods PR: PM → purchasing → head → finance → owner → vendor → done', async () => {
    const prId = await goodsPr();
    expect(await prLabel(prId)).toMatchObject({ dept: 'SITE', label: 'ร่าง ยังไม่ส่ง' });
    await submitPr(db, f.users.foreman, prId);
    expect(await prLabel(prId)).toMatchObject({ dept: 'PM', label: 'รอ PM อนุมัติ' });
    await approvePr(db, f.users.pm, prId, { boqReason: 'งานเร่ง' });
    if ((await getPr(db, f.users.buyer, prId)).status !== 'APPROVED') {
      expect(await prLabel(prId)).toMatchObject({ dept: 'OWNER' });
      await approvePr(db, f.users.owner, prId);
    }
    expect(await prLabel(prId)).toMatchObject({ dept: 'PURCHASING', label: 'รอจัดซื้อเปิด PO' });

    const poId = await poFrom(prId, 0, 'PREPAID');
    expect(await prLabel(prId)).toMatchObject({ dept: 'PURCHASING', label: 'ร่าง (จัดซื้อ)' });
    await submitPo(db, f.users.buyer, poId);
    expect(await prLabel(prId)).toMatchObject({ dept: 'PURCHASING_HEAD', label: 'รอหัวหน้าจัดซื้อตรวจ' });
    await reviewPo(db, f.users.buyerHead, poId);
    expect(await poLabel(poId)).toMatchObject({ dept: 'OWNER', label: 'รอเจ้าของอนุมัติ' });
    await approvePo(db, f.users.owner, poId);

    // Cash goods: paid on a PV straight away
    expect(await prLabel(prId)).toMatchObject({ dept: 'FINANCE', label: 'รอการเงินทำจ่าย' });
    const { payableId } = await requestGoodsPoPayment(db, f.users.finance, poId);
    const pv = await createPv(db, f.users.finance, { vendorId: f.vendorCo, payableIds: [payableId] });
    await submitPv(db, f.users.finance, pv.id);
    expect(await poLabel(poId)).toMatchObject({ dept: 'OWNER', label: 'รอเจ้าของอนุมัติจ่าย' });
    await approvePv(db, f.users.owner, pv.id);
    expect(await poLabel(poId)).toMatchObject({ dept: 'FINANCE', label: 'รอการเงินโอนเงิน' });
    await markPvPaid(db, f.users.finance, pv.id, { paidAt: '2026-11-10', payMethod: 'TRANSFER', payFromAccount: 'KBANK', payRef: 'S1' });
    expect(await prLabel(prId)).toMatchObject({ dept: 'EXTERNAL', label: 'จ่ายแล้ว รอผู้ขายส่งของ' });

    const poLineId = (await getPo(db, f.users.buyer, poId)).lines[0]!.id;
    await createReceipt(db, f.users.foreman, { poId, receivedAt: '2026-11-12', lines: [{ poLineId, qty: D(40) }] });
    expect(await prLabel(prId)).toMatchObject({ dept: 'SITE', label: 'จ่ายแล้ว รับของบางส่วน' });
    await createReceipt(db, f.users.foreman, { poId, receivedAt: '2026-11-13', lines: [{ poLineId, qty: D(60) }] });
    // Cash: the vendor's tax invoice still has to be recorded
    expect(await prLabel(prId)).toMatchObject({ dept: 'FINANCE', label: 'จ่ายแล้ว รอบันทึกใบกำกับภาษี' });
    await createInvoice(db, f.users.finance, { poId, invoiceNo: 'TAX-1', invoiceDate: '2026-11-13', beforeVat: D(15000), vat: D(1050) });
    expect(await prLabel(prId)).toMatchObject({ dept: 'DONE' });
  });

  it('a credit PO waits for the goods, the bill, then the due date', async () => {
    const prId = await goodsPr();
    await submitPr(db, f.users.foreman, prId);
    await approvePr(db, f.users.pm, prId, { boqReason: 'งานเร่ง' });
    if ((await getPr(db, f.users.buyer, prId)).status !== 'APPROVED') await approvePr(db, f.users.owner, prId);
    const poId = await poFrom(prId, 30);
    await submitPo(db, f.users.buyer, poId);
    await reviewPo(db, f.users.buyerHead, poId);
    await approvePo(db, f.users.owner, poId);
    expect(await poLabel(poId)).toMatchObject({ dept: 'EXTERNAL', label: 'รอผู้ขายส่งของ' });

    const poLineId = (await getPo(db, f.users.buyer, poId)).lines[0]!.id;
    await createReceipt(db, f.users.foreman, { poId, receivedAt: '2026-11-02', lines: [{ poLineId, qty: D(100) }] });
    expect(await poLabel(poId)).toMatchObject({ dept: 'FINANCE', label: 'รอการเงินบันทึกวางบิล (ใบ AP)' });

    await createInvoice(db, f.users.finance, { poId, invoiceNo: 'INV-30', invoiceDate: '2026-11-03', beforeVat: D(15000), vat: D(1050) });
    const [debt] = await db.select().from(payables).where(eq(payables.poId, poId));
    expect(await poLabel(poId, '2026-11-10')).toMatchObject({ dept: 'EXTERNAL', label: expect.stringContaining('รอครบกำหนดจ่าย') });
    expect(await poLabel(poId, debt!.dueDate)).toMatchObject({ dept: 'FINANCE', label: 'รอการเงินทำจ่าย' });
    expect(await poLabel(poId, '2027-12-31')).toMatchObject({ dept: 'FINANCE', tone: 'alert', label: expect.stringContaining('เลยกำหนด') });
  });
});
