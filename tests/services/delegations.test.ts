import { describe, expect, test } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { activityLogs, notifications } from '@/db/schema';
import { D } from '@/domain/money';
import { bangkokDateString } from '@/domain/thai';
import { loadSessionUserById } from '@/server/auth/session';
import { can } from '@/server/policy';
import { decideApproval, isApprover, listPendingApprovals } from '@/server/services/approvals';
import { cancelDelegation, createDelegation, listDelegations } from '@/server/services/delegations';
import { createPo, getPo, submitPo } from '@/server/services/po';
import { createPr, submitPr } from '@/server/services/pr';
import { createTestDb } from '../helpers/test-db';
import { seedBasics } from '../helpers/fixtures';

const today = bangkokDateString();
const addDays = (n: number) => bangkokDateString(new Date(Date.now() + n * 86_400_000));

async function setup() {
  const db = await createTestDb();
  const f = await seedBasics(db);
  const po = await createPo(db, f.users.buyer, {
    projectId: f.projectA,
    vendorId: f.vendorCo,
    paymentType: 'CREDIT',
    vatMode: 'EXCLUSIVE',
    billDiscount: D(0),
    shipping: D(0),
    lines: [{ description: 'ปูน', unitName: 'ถุง', qty: D(10), unitPrice: D(100), discount: D(0) }],
  });
  return { db, f, po };
}

describe('ผู้อนุมัติแทน', () => {
  test('while the purchasing head is away the stand-in checks the PO, recorded as อนุมัติแทน, and the owner still approves it', async () => {
    const { db, f, po } = await setup();
    await createDelegation(db, f.users.buyerHead, { delegatorId: f.users.buyerHead.id, delegateId: f.users.finance.id, startDate: today, endDate: addDays(3), reason: 'ลาพักร้อน' });
    await submitPo(db, f.users.buyer, po.id);

    // The stand-in is notified of the PO like the head
    const notes = await db.select().from(notifications).where(eq(notifications.userId, f.users.finance.id));
    expect(notes.some((n) => n.href.includes(po.id))).toBe(true);

    const standIn = (await loadSessionUserById(db, f.users.finance.id))!;
    expect(standIn.actingFor).toMatchObject([{ userId: f.users.buyerHead.id, roles: ['PURCHASING_HEAD'] }]);
    expect(standIn.roles).toEqual(['FINANCE']);
    expect(isApprover(standIn)).toBe(true);

    const [item] = await listPendingApprovals(db, standIn);
    expect(item).toMatchObject({ type: 'PO_REVIEW', id: po.id, onBehalfOf: [f.users.buyerHead.name] });
    await decideApproval(db, standIn, { type: 'PO_REVIEW', id: po.id, approve: true });

    // The head's stand-in only checks: the final approval stays with the owner
    const again = (await loadSessionUserById(db, f.users.finance.id))!;
    await expect(decideApproval(db, again, { type: 'PO', id: po.id, approve: true })).rejects.toMatchObject({ status: 403 });
    expect((await getPo(db, f.users.buyer, po.id)).status).toBe('PENDING_APPROVAL');
    await decideApproval(db, f.users.owner, { type: 'PO', id: po.id, approve: true });
    expect((await getPo(db, f.users.buyer, po.id)).status).toBe('APPROVED');

    const logs = await db.select().from(activityLogs).where(and(eq(activityLogs.entityId, po.id), eq(activityLogs.userId, f.users.finance.id)));
    expect(logs.length).toBeGreaterThanOrEqual(1);
    expect(logs.every((l) => l.note?.includes(`อนุมัติแทน ${f.users.buyerHead.name}`))).toBe(true);
  });

  test('only approval steps are handed over, not the other powers of the role', async () => {
    const { db, f } = await setup();
    await createDelegation(db, f.users.owner, { delegatorId: f.users.owner.id, delegateId: f.users.foreman.id, startDate: today, endDate: today });
    const standIn = (await loadSessionUserById(db, f.users.foreman.id))!;
    expect(can(standIn, 'pv.approve')).toBe(true);
    expect(can(standIn, 'po.delete')).toBe(false);
    expect(can(standIn, 'pv.pay')).toBe(false);
    expect(can(standIn, 'settings.manage')).toBe(false);
    expect(can(standIn, 'data.delete')).toBe(false);
  });

  test('a stand-in for the PM decides the PM’s PRs, outside the window nothing is handed over', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const pr = await createPr(db, f.users.foreman, { projectId: f.projectA, lines: [{ description: 'ปูน', unitName: 'ถุง', qty: D(5), estUnitPrice: D(100), neededDate: '2026-12-30', note: '' }] });
    await submitPr(db, f.users.foreman, pr.id);

    const later = await createDelegation(db, f.users.pm, { delegatorId: f.users.pm.id, delegateId: f.users.otherForeman.id, startDate: addDays(2), endDate: addDays(4) });
    const notYet = (await loadSessionUserById(db, f.users.otherForeman.id))!;
    expect(notYet.actingFor).toBeUndefined();
    expect(await listPendingApprovals(db, notYet)).toEqual([]);
    await cancelDelegation(db, f.users.pm, later);

    await createDelegation(db, f.users.admin, { delegatorId: f.users.pm.id, delegateId: f.users.otherForeman.id, startDate: today, endDate: addDays(1) });
    const standIn = (await loadSessionUserById(db, f.users.otherForeman.id))!;
    expect((await listPendingApprovals(db, standIn)).map((i) => i.number)).toEqual([pr.number]);
    await decideApproval(db, standIn, { type: 'PR', id: pr.id, approve: true });

    const rows = await listDelegations(db, f.users.pm);
    expect(rows.map((r) => r.state).sort()).toEqual(['ACTIVE', 'CANCELLED']);
    expect(rows.find((r) => r.state === 'ACTIVE')).toMatchObject({ createdByName: f.users.admin.name, canCancel: true });
  });

  test('rules: only your own unless owner/admin, someone else, no overlap, the role must approve something', async () => {
    const { db, f } = await setup();
    const base = { delegateId: f.users.buyer.id, startDate: today, endDate: addDays(2) };
    await expect(createDelegation(db, f.users.pm, { ...base, delegatorId: f.users.buyerHead.id })).rejects.toMatchObject({ status: 403 });
    await expect(createDelegation(db, f.users.buyerHead, { ...base, delegatorId: f.users.buyerHead.id, delegateId: f.users.buyerHead.id })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(createDelegation(db, f.users.owner, { ...base, delegatorId: f.users.foreman.id })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(createDelegation(db, f.users.buyerHead, { ...base, delegatorId: f.users.buyerHead.id, endDate: addDays(-1), startDate: addDays(-3) })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await createDelegation(db, f.users.buyerHead, { ...base, delegatorId: f.users.buyerHead.id });
    await expect(createDelegation(db, f.users.buyerHead, { ...base, delegatorId: f.users.buyerHead.id, startDate: addDays(1), endDate: addDays(5) })).rejects.toMatchObject({ code: 'OVERLAP' });
    // Any role that approves can hand it over, finance too
    await createDelegation(db, f.users.finance, { ...base, delegatorId: f.users.finance.id });
  });
});
