import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { D } from '@/domain/money';
import { payables, poInstallments } from '@/db/schema';
import { approvePo, createPo, reviewPo, submitPo } from '@/server/services/po';
import { createPv } from '@/server/services/pv';
import {
  createPrv,
  deletePrv,
  getPrvById,
  getPrvPoPrefill,
  listClaimableInstallments,
  listPrvsForPo,
  transitionPrv,
  type CreatePrvInput,
} from '@/server/services/prv';
import { decideApproval, listPendingApprovals } from '@/server/services/approvals';
import { seedBasics, type SeededBasics } from '../helpers/fixtures';
import { createTestDb } from '../helpers/test-db';
import type { Db } from '@/db/client';

describe('paying a PO through a PRV (PO → PRV → PV)', () => {
  let db: Db;
  let f: SeededBasics;

  beforeEach(async () => {
    db = await createTestDb();
    f = await seedBasics(db);
  });

  async function approvedPo(input: Partial<Parameters<typeof createPo>[2]> = {}) {
    const po = await createPo(db, f.users.buyer, {
      projectId: f.projectA,
      vendorId: f.vendorPerson,
      paymentType: 'CREDIT',
      creditDays: 0,
      vatMode: 'EXCLUSIVE',
      billDiscount: D(0),
      shipping: D(0),
      lines: [{ description: 'งานติดตั้ง', qty: D(1), unitName: 'งาน', unitPrice: D(100000), discount: D(0) }],
      ...input,
    });
    await submitPo(db, f.users.buyer, po.id);
    await reviewPo(db, f.users.buyerHead, po.id);
    await approvePo(db, f.users.owner, po.id);
    return po.id;
  }

  const fromPrefill = (p: NonNullable<Awaited<ReturnType<typeof getPrvPoPrefill>>>, over: Partial<CreatePrvInput> = {}): CreatePrvInput => ({
    poId: p.poId,
    projectId: p.projectId,
    vendorId: p.vendorId,
    category: 'CONTRACTOR_PROGRESS',
    installmentNo: p.installmentNo ?? 1,
    retentionPercent: 0,
    whtRate: 3,
    vatRate: p.vatRate,
    items: p.items,
    ...over,
  });

  it('a claim opened from an approved PO is checked by the PM, approved by the owner, then paid on a PV', async () => {
    const poId = await approvedPo();
    const prefill = await getPrvPoPrefill(db, f.users.foreman, poId);
    expect(prefill).toMatchObject({ projectId: f.projectA, vendorId: f.vendorPerson, vatRate: 7, gross: '107000.00', remaining: '107000.00' });
    expect(prefill!.items).toEqual([expect.objectContaining({ description: 'งานติดตั้ง', quantity: 1, unitPrice: 100000 })]);

    // First progress claim: 40% of the work
    const prv = await createPrv(db, f.users.foreman, fromPrefill(prefill!, { items: [{ ...prefill!.items[0]!, progressPercent: 40 }] }));
    expect(prv).toMatchObject({ poId, totalAmount: '40000.00', vatAmount: '2800.00' });
    await transitionPrv(db, f.users.foreman, prv.id, 'submit');
    await transitionPrv(db, f.users.pm, prv.id, 'verify');
    // A claim on a PO goes to purchasing after the PM; the owner cannot skip that check
    expect((await getPrvById(db, f.users.owner, prv.id))?.allowed).toMatchObject({ review: true, approve: false });
    await expect(transitionPrv(db, f.users.owner, prv.id, 'approve')).rejects.toMatchObject({ code: 'INVALID_STATE' });
    await expect(transitionPrv(db, f.users.foreman, prv.id, 'review')).rejects.toMatchObject({ code: 'SELF_APPROVAL' });
    const waiting = await listPendingApprovals(db, f.users.buyer);
    expect(waiting.find((a) => a.id === prv.id)?.type).toBe('PRV_REVIEW');
    await decideApproval(db, f.users.buyer, { type: 'PRV_REVIEW', id: prv.id, approve: true });
    expect((await getPrvById(db, f.users.owner, prv.id))?.status).toBe('PURCHASING_REVIEWED');
    await transitionPrv(db, f.users.owner, prv.id, 'approve');

    const [debt] = await db.select().from(payables).where(eq(payables.prvId, prv.id));
    expect(debt).toMatchObject({ poId, sourceType: 'CONTRACTOR_CLAIM', gross: '42800.00', status: 'OPEN' });
    expect((await getPrvById(db, f.users.finance, prv.id))?.allowed.pay).toBe(true);

    const pv = await createPv(db, f.users.finance, { vendorId: f.vendorPerson, payableIds: [debt!.id] });
    const detail = await getPrvById(db, f.users.finance, prv.id);
    expect(detail?.payment).toMatchObject({ payableStatus: 'IN_PV', pvId: pv.id, pvNumber: pv.number });
    expect(detail?.allowed.pay).toBe(false);
    expect((await listPrvsForPo(db, poId)).map((r) => [r.prvNumber, r.payableStatus])).toEqual([[prv.prvNumber, 'IN_PV']]);

    // What is left to claim counts this claim
    const next = await getPrvPoPrefill(db, f.users.foreman, poId);
    expect(next).toMatchObject({ claimed: '42800.00', remaining: '64200.00' });
    expect(next!.items).toEqual([expect.objectContaining({ unitPrice: 60000 })]);
  });

  it('claims cannot add up to more than the PO, and must keep the PO project and payee', async () => {
    const poId = await approvedPo();
    const prefill = (await getPrvPoPrefill(db, f.users.foreman, poId))!;
    await createPrv(db, f.users.foreman, fromPrefill(prefill, { items: [{ ...prefill.items[0]!, progressPercent: 70 }] }));
    await expect(
      createPrv(db, f.users.foreman, fromPrefill(prefill, { items: [{ ...prefill.items[0]!, progressPercent: 40 }] })),
    ).rejects.toMatchObject({ code: 'PO_CLAIM_EXCEEDED' });
    await expect(createPrv(db, f.users.foreman, fromPrefill(prefill, { vendorId: f.vendorCo, items: [{ ...prefill.items[0]!, progressPercent: 10 }] }))).rejects.toMatchObject({
      code: 'INVALID_PRV',
    });
  });

  it('an installment claimed through a PRV marks the installment once approved, and frees it if the claim is removed', async () => {
    const poId = await approvedPo({
      paymentType: 'INSTALLMENT',
      installments: [
        { name: 'มัดจำ 30%', condition: 'BEFORE_PRODUCTION', percent: D(30), amount: D(32100) },
        { name: 'งวดสุดท้าย 70%', condition: 'AFTER_DELIVERY', percent: D(70), amount: D(74900) },
      ],
    });
    // Both installments wait in the PRV menu for the site; staff of another project do not see them
    expect((await listClaimableInstallments(db, f.users.foreman)).map((i) => [i.poId, i.seq])).toEqual([[poId, 1], [poId, 2]]);
    expect(await listClaimableInstallments(db, f.users.otherForeman)).toEqual([]);
    const prefill = (await getPrvPoPrefill(db, f.users.foreman, poId, 1))!;
    expect(prefill.installmentNo).toBe(1);
    expect(prefill.items).toEqual([expect.objectContaining({ description: 'งวดที่ 1: มัดจำ 30%', unitPrice: 30000 })]);

    const prv = await createPrv(db, f.users.foreman, fromPrefill(prefill, { whtRate: 0 }));
    // Once claimed it leaves the waiting list
    expect((await listClaimableInstallments(db, f.users.foreman)).map((i) => i.seq)).toEqual([2]);
    await transitionPrv(db, f.users.foreman, prv.id, 'submit');
    await transitionPrv(db, f.users.pm, prv.id, 'verify');
    await transitionPrv(db, f.users.buyer, prv.id, 'review');
    await transitionPrv(db, f.users.owner, prv.id, 'approve');
    const [debt] = await db.select().from(payables).where(eq(payables.prvId, prv.id));
    expect(debt).toMatchObject({ sourceType: 'INSTALLMENT', gross: '32100.00' });
    const [inst] = await db.select().from(poInstallments).where(eq(poInstallments.id, debt!.installmentId!));
    expect(inst!.status).toBe('REQUESTED');

    await deletePrv(db, f.users.admin, prv.id);
    const [freed] = await db.select().from(poInstallments).where(eq(poInstallments.id, inst!.id));
    expect(freed!.status).toBe('PENDING');
    expect((await listClaimableInstallments(db, f.users.foreman)).map((i) => i.seq)).toEqual([1, 2]);
    const [cancelled] = await db.select().from(payables).where(eq(payables.id, debt!.id));
    expect(cancelled).toMatchObject({ status: 'CANCELLED', prvId: null });
  });

  it('a prepaid PO claim is booked as a deposit against the vendor', async () => {
    const poId = await approvedPo({ paymentType: 'PREPAID' });
    const prefill = (await getPrvPoPrefill(db, f.users.foreman, poId))!;
    expect(prefill.items).toEqual([expect.objectContaining({ unitPrice: 100000 })]);
    const prv = await createPrv(db, f.users.foreman, fromPrefill(prefill, { category: 'EXPENSE', whtRate: 0 }));
    await transitionPrv(db, f.users.foreman, prv.id, 'submit');
    await transitionPrv(db, f.users.pm, prv.id, 'verify');
    await transitionPrv(db, f.users.buyer, prv.id, 'review');
    await transitionPrv(db, f.users.owner, prv.id, 'approve');
    const [debt] = await db.select().from(payables).where(eq(payables.prvId, prv.id));
    expect(debt).toMatchObject({ sourceType: 'PREPAID_REQUEST', gross: '107000.00', poId });
  });
});
