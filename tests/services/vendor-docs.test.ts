import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { D } from '@/domain/money';
import { attachments, invoices, pvs, userRoles, users, type SessionUser } from '@/db/schema';
import { approvePo, createPo, reviewPo, submitPo } from '@/server/services/po';
import { getInbox } from '@/server/services/inbox';
import { addAttachment } from '@/server/services/attachments';
import { can } from '@/server/policy';
import { hiddenMenusForRole } from '@/domain/role-presets';
import {
  acceptVendorBill,
  getBillPrefill,
  closePoDocFollow,
  getVendorDocsBoard,
  markPaymentProofSent,
  markPoDocsCollected,
  recordVendorBill,
  sendPoDocsToAdmin,
  sendVendorBill,
} from '@/server/services/vendor-docs';
import { seedBasics, type SeededBasics } from '../helpers/fixtures';
import { createTestDb } from '../helpers/test-db';
import type { Db } from '@/db/client';

describe('แอดมินจัดซื้อ-บัญชี: PO papers, supplier bills to accounting, payment proof to the supplier', () => {
  let db: Db;
  let f: SeededBasics;
  let docAdmin: SessionUser;

  beforeEach(async () => {
    db = await createTestDb();
    f = await seedBasics(db);
    const [u] = await db
      .insert(users)
      .values({ email: 'docadmin@ktec.local', name: 'มาลี แอดมินจัดซื้อ', passwordHash: 'x' })
      .returning();
    await db.insert(userRoles).values({ userId: u.id, role: 'PROCUREMENT_ADMIN' });
    docAdmin = { id: u.id, name: u.name, email: u.email, roles: ['PROCUREMENT_ADMIN'], projectIds: [], hiddenMenus: [] };
  });

  async function approvedPo() {
    const po = await createPo(db, f.users.buyer, {
      projectId: f.projectA,
      vendorId: f.vendorCo,
      paymentType: 'CREDIT',
      creditDays: 30,
      vatMode: 'EXCLUSIVE',
      billDiscount: D(0),
      shipping: D(0),
      lines: [{ description: 'ปูนซีเมนต์', unitName: 'ถุง', qty: D(10), unitPrice: D(150), discount: D(0) }],
    });
    await submitPo(db, f.users.buyer, po.id);
    await reviewPo(db, f.users.buyerHead, po.id);
    await approvePo(db, f.users.owner, po.id);
    return po;
  }

  it('the role sees every project and follows papers, but cannot approve or pay', () => {
    expect(can(docAdmin, 'project.view', { projectId: f.projectA })).toBe(true);
    expect(can(docAdmin, 'vendorDocs.manage')).toBe(true);
    for (const action of ['po.approve', 'po.review', 'pv.manage', 'pv.approve', 'pv.pay', 'prv.approve', 'pr.approve'] as const) {
      expect(can(docAdmin, action, { projectId: f.projectA })).toBe(false);
    }
    expect(can(f.users.buyer, 'vendorDocs.manage')).toBe(false);
    expect(can(f.users.finance, 'vendorDocs.accept')).toBe(true);
    expect(hiddenMenusForRole('PROCUREMENT_ADMIN')).not.toContain('PUR_VENDOR_DOCS');
    expect(hiddenMenusForRole('FOREMAN')).toContain('PUR_VENDOR_DOCS');
  });

  it('purchasing sends the PO papers to the admin in the system; the admin takes them in', async () => {
    const po = await approvedPo();
    const toSend = async (u: SessionUser) => (await getInbox(db, u)).find((g) => g.key === 'PO_DOCS_TO_SEND')?.items.map((i) => i.id) ?? [];
    expect(await toSend(f.users.buyer)).toContain(po.id);
    expect(await toSend(docAdmin)).not.toContain(po.id);

    await expect(sendPoDocsToAdmin(db, docAdmin, po.id, { note: 'x' })).rejects.toMatchObject({ status: 403 });
    await expect(sendPoDocsToAdmin(db, f.users.buyer, po.id, {})).rejects.toThrow('แนบไฟล์');

    const signed = new File([new Uint8Array([1, 2, 3])], 'po-signed.pdf', { type: 'application/pdf' });
    await sendPoDocsToAdmin(db, f.users.buyer, po.id, { note: 'ใบเสนอราคาแนบด้วย', files: [signed] });
    expect(await toSend(f.users.buyer)).not.toContain(po.id);

    let card = (await getVendorDocsBoard(db, docAdmin)).pos.find((p) => p.id === po.id)!;
    expect(card.sentAt).not.toBeNull();
    expect(card.sentNote).toBe('ใบเสนอราคาแนบด้วย');
    expect(card.sentFiles.map((x) => x.name)).toEqual(['po-signed.pdf']);
    expect(card.collectedAt).toBeNull();
    expect((await getInbox(db, docAdmin)).find((g) => g.key === 'VENDOR_DOCS_TO_FOLLOW')?.items.find((i) => i.id === po.id)?.title).toContain('จัดซื้อส่งเอกสารแล้ว');

    await markPoDocsCollected(db, docAdmin, po.id);
    card = (await getVendorDocsBoard(db, docAdmin)).pos.find((p) => p.id === po.id)!;
    expect(card.collectedAt).not.toBeNull();

    // More papers later: back in front of the admin to take in
    await sendPoDocsToAdmin(db, f.users.buyer, po.id, { note: 'ใบส่งของเพิ่ม' });
    card = (await getVendorDocsBoard(db, docAdmin)).pos.find((p) => p.id === po.id)!;
    expect(card.collectedAt).toBeNull();
    expect(card.sentFiles).toHaveLength(1);
  });

  it('the admin only takes the papers in; accounting records the supplier bill itself', async () => {
    const po = await approvedPo();
    let board = await getVendorDocsBoard(db, docAdmin);
    expect(board.pos.map((p) => p.number)).toContain(po.number);
    expect((await getInbox(db, docAdmin)).find((g) => g.key === 'VENDOR_DOCS_TO_FOLLOW')?.items.map((i) => i.id)).toContain(po.id);

    // The admin can no longer record or send a bill (user 2026-12-14)
    await expect(recordVendorBill(db, docAdmin, po.id, { billNo: 'X', billDate: '2026-12-14', amount: '1' })).rejects.toMatchObject({ status: 403 });
    await expect(recordVendorBill(db, f.users.buyer, po.id, { billNo: 'X', billDate: '2026-12-14', amount: '1' })).rejects.toMatchObject({ status: 403 });

    await markPoDocsCollected(db, docAdmin, po.id);
    // Papers in: nothing more waits on the admin for this PO
    expect((await getInbox(db, docAdmin)).find((g) => g.key === 'VENDOR_DOCS_TO_FOLLOW')?.items.map((i) => i.id) ?? []).not.toContain(po.id);
    expect((await getVendorDocsBoard(db, docAdmin)).pos.find((p) => p.id === po.id)?.billed).toBe('0.00');

    // An older bill still held at the admin desk: accounting may send, take it in and go to the ใบแจ้งหนี้ form
    const scan = new File([new Uint8Array([1, 2, 3])], 'bill.pdf', { type: 'application/pdf' });
    const bill = await recordVendorBill(db, f.users.finance, po.id, { billNo: 'INV-001', billDate: '2026-12-14', amount: '1,605.00', files: [scan] });
    expect(bill.status).toBe('WITH_ADMIN');
    const files = await db.select().from(attachments).where(eq(attachments.entityId, po.id));
    expect(files.map((a) => a.folder)).toContain('ใบแจ้งหนี้ / วางบิล');
    await expect(closePoDocFollow(db, docAdmin, [po.id])).rejects.toThrow('ยังมีบิล');
    await expect(sendVendorBill(db, docAdmin, bill.id)).rejects.toMatchObject({ status: 403 });
    await sendVendorBill(db, f.users.finance, bill.id);
    const financeGroup = (await getInbox(db, f.users.finance)).find((g) => g.key === 'VENDOR_BILLS_TO_ACCEPT');
    expect(financeGroup?.items[0]).toMatchObject({ id: bill.id, number: po.number });
    await expect(acceptVendorBill(db, docAdmin, bill.id)).rejects.toMatchObject({ status: 403 });
    const accepted = await acceptVendorBill(db, f.users.finance, bill.id);
    expect(accepted).toEqual({ poId: po.id, recordInvoiceNext: true });
    expect(await getBillPrefill(db, f.users.finance, bill.id, po.id)).toEqual({ billNo: 'INV-001', billDate: '2026-12-14', amount: '1605.00', dueDate: null });
    expect(await getBillPrefill(db, f.users.finance, bill.id, f.projectA)).toBeNull();
    expect(await getBillPrefill(db, f.users.foreman, bill.id, po.id)).toBeNull();

    board = await getVendorDocsBoard(db, docAdmin);
    expect(board.billsSent).toHaveLength(0);

    await closePoDocFollow(db, docAdmin, [po.id]);
    board = await getVendorDocsBoard(db, docAdmin);
    expect(board.pos.map((p) => p.id)).not.toContain(po.id);
  });

  it('once the admin takes the papers in, the PO waits on accounting to record the ใบแจ้งหนี้ by itself', async () => {
    const po = await approvedPo();
    const toInvoice = async (u: SessionUser) =>
      (await getInbox(db, u)).find((g) => g.key === 'VENDOR_DOCS_TO_INVOICE')?.items.map((i) => ({ id: i.id, href: i.href })) ?? [];
    expect(await toInvoice(f.users.finance)).toEqual([]);

    await markPoDocsCollected(db, docAdmin, po.id);
    // Handed on: in accounting's inbox, a link straight to the ใบแจ้งหนี้ form; not in the admin's
    expect(await toInvoice(f.users.finance)).toEqual([{ id: po.id, href: `/invoices/new?poId=${po.id}` }]);
    expect(await toInvoice(docAdmin)).toEqual([]);
    expect((await getVendorDocsBoard(db, f.users.finance)).toInvoice.map((p) => p.id)).toEqual([po.id]);

    // Accounting records the supplier's bill for the whole PO: it leaves the queue
    const gross = (await getVendorDocsBoard(db, f.users.finance)).toInvoice[0].gross;
    await db.insert(invoices).values({
      poId: po.id,
      vendorId: f.vendorCo,
      invoiceNo: 'INV-77',
      invoiceDate: '2026-12-14',
      beforeVat: gross,
      vat: '0.00',
      gross,
      createdBy: f.users.finance.id,
    });
    expect(await toInvoice(f.users.finance)).toEqual([]);
    expect((await getVendorDocsBoard(db, f.users.finance)).toInvoice).toHaveLength(0);
  });

  it('a paid PV waits until the admin sends the supplier the proof', async () => {
    const [pv] = await db
      .insert(pvs)
      .values({ number: 'PV-6912-0099', vendorId: f.vendorCo, status: 'PAID', createdBy: f.users.finance.id, paidAt: '2026-12-14', payMethod: 'TRANSFER', net: '1500.00', gross: '1500.00' })
      .returning();
    expect((await getVendorDocsBoard(db, docAdmin)).proofs.map((p) => p.number)).toEqual(['PV-6912-0099']);
    // Accounting attaches the pay-in slip on the PV: the admin sees it here to forward, no re-upload
    const payin = new File([new Uint8Array([7])], 'payin.jpg', { type: 'image/jpeg' });
    await addAttachment(db, f.users.finance, { entityType: 'PV', entityId: pv.id, file: payin });
    expect((await getVendorDocsBoard(db, docAdmin)).proofs[0].pvFiles.map((x) => x.name)).toEqual(['payin.jpg']);
    expect((await getInbox(db, docAdmin)).find((g) => g.key === 'PROOF_TO_SEND')?.count).toBe(1);

    const slip = new File([new Uint8Array([9])], 'slip.jpg', { type: 'image/jpeg' });
    await markPaymentProofSent(db, docAdmin, pv.id, { channel: 'LINE', files: [slip] });
    expect((await getVendorDocsBoard(db, docAdmin)).proofs).toHaveLength(0);
    await expect(markPaymentProofSent(db, docAdmin, pv.id, {})).rejects.toThrow('ส่งหลักฐานไปแล้ว');
    const files = await db.select().from(attachments).where(eq(attachments.entityId, pv.id));
    expect(files.map((x) => x.folder)).toContain('หลักฐานการชำระเงิน');
  });
});
