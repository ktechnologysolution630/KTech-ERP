import { describe, expect, test } from 'vitest';
import { eq } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { notifications, projectMembers, projects, userRoles, users, type SessionUser } from '@/db/schema';
import { D } from '@/domain/money';
import { listPendingApprovals } from '@/server/services/approvals';
import { addAttachment } from '@/server/services/attachments';
import { renderDocPdf } from '@/server/services/pdf';
import { createPo, reviewPo, approvePo, submitPo } from '@/server/services/po';
import { approvePr, createPr, getPr, submitPr, updatePr } from '@/server/services/pr';
import { bumpLive, liveVersion } from '@/server/live';
import { createTestDb } from '../helpers/test-db';
import { seedBasics } from '../helpers/fixtures';

type Db = Awaited<ReturnType<typeof createTestDb>>;

/** A second PM on project A's team, and project A's site PM named on the project */
async function withSitePm(db: Db, projectId: string): Promise<SessionUser> {
  const [u] = await db.insert(users).values({ email: 'sitepm@ktec.local', name: 'สมศักดิ์ PM ไซต์', passwordHash: 'x' }).returning();
  await db.insert(userRoles).values({ userId: u!.id, role: 'PM' });
  await db.insert(projectMembers).values({ projectId, userId: u!.id });
  await db.update(projects).set({ pmUserId: u!.id }).where(eq(projects.id, projectId));
  return { id: u!.id, email: u!.email, name: u!.name, roles: ['PM'], projectIds: [projectId], hiddenMenus: [] };
}

const goods = (description: string, qty: number) => ({ description, unitName: 'ถุง', qty: D(qty), estUnitPrice: D(100), neededDate: '2026-12-30', note: '' });

describe('PM แยกไซต์: each site has its own PM', () => {
  test('a PR waits on the site PM named on the project, not on other PMs of its team', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const sitePm = await withSitePm(db, f.projectA);

    const pr = await createPr(db, f.users.foreman, { projectId: f.projectA, lines: [goods('ปูน', 5)] });
    await submitPr(db, f.users.foreman, pr.id);

    // Only the site PM is told and sees it in the approval list
    const told = await db.select().from(notifications).where(eq(notifications.href, `/pr/${pr.id}`));
    expect(told.map((n) => n.userId)).toEqual([sitePm.id]);
    expect((await listPendingApprovals(db, sitePm)).map((i) => i.id)).toEqual([pr.id]);
    expect(await listPendingApprovals(db, f.users.pm)).toEqual([]);

    // The other PM on the team cannot approve it; the site PM can
    await expect(approvePr(db, f.users.pm, pr.id)).rejects.toMatchObject({ status: 403 });
    await approvePr(db, sitePm, pr.id);
    expect((await getPr(db, f.users.foreman, pr.id)).status).toBe('APPROVED');
  });

  test('without a site PM the PMs on the project decide, as before', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const pr = await createPr(db, f.users.foreman, { projectId: f.projectA, lines: [goods('ปูน', 5)] });
    await submitPr(db, f.users.foreman, pr.id);
    await approvePr(db, f.users.pm, pr.id);
    expect((await getPr(db, f.users.foreman, pr.id)).status).toBe('APPROVED');
  });
});

describe('purchasing corrects a PR; lines with a PO are locked', () => {
  async function approvedPrWithPo() {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const pr = await createPr(db, f.users.foreman, { projectId: f.projectA, lines: [goods('ปูน', 10), goods('ทราย', 4)] });
    await submitPr(db, f.users.foreman, pr.id);
    await approvePr(db, f.users.pm, pr.id);
    const doc = await getPr(db, f.users.buyer, pr.id);
    const cement = doc.lines.find((l) => l.description === 'ปูน')!;
    const sand = doc.lines.find((l) => l.description === 'ทราย')!;
    // A PO is opened from the cement line only
    await createPo(db, f.users.buyer, {
      projectId: f.projectA,
      vendorId: f.vendorCo,
      paymentType: 'CREDIT',
      vatMode: 'NONE',
      billDiscount: D(0),
      shipping: D(0),
      lines: [{ prLineId: cement.id, description: 'ปูน', unitName: 'ถุง', qty: D(10), unitPrice: D(120), discount: D(0) }],
    });
    const asInput = (l: typeof cement, patch: Partial<{ qty: Decimal; description: string }> = {}) => ({
      id: l.id,
      description: patch.description ?? l.description,
      unitName: l.unitName,
      qty: patch.qty ?? D(l.qty),
      estUnitPrice: l.estUnitPrice,
      neededDate: l.neededDate,
      note: l.note,
    });
    return { db, f, pr, cement, sand, asInput };
  }
  type Decimal = ReturnType<typeof D>;

  test('purchasing changes an approved PR, which stays approved; the PO line keeps its PR line', async () => {
    const { db, f, pr, cement, sand, asInput } = await approvedPrWithPo();
    await updatePr(db, f.users.buyer, pr.id, {
      lines: [asInput(cement), asInput(sand, { qty: D(6) }), { description: 'หิน', unitName: 'คิว', qty: D(2), estUnitPrice: null, neededDate: '2026-12-30', note: '' }],
    });
    const after = await getPr(db, f.users.buyer, pr.id);
    expect(after.status).toBe('APPROVED');
    expect(after.lines.map((l) => [l.description, Number(l.qty)])).toEqual(
      expect.arrayContaining([
        ['ปูน', 10],
        ['ทราย', 6],
        ['หิน', 2],
      ]),
    );
    // Same line ids: the PO still points at the cement line, which shows as ordered
    expect(after.lines.find((l) => l.id === cement.id)!.orderedQty.toNumber()).toBe(10);
    expect(after.lines.find((l) => l.id === sand.id)).toBeTruthy();
    // The requester and the approving PM are told
    const told = (await db.select().from(notifications).where(eq(notifications.href, `/pr/${pr.id}`))).map((n) => [n.userId, n.title]);
    expect(told).toContainEqual([f.users.foreman.id, `จัดซื้อแก้ไขใบขอซื้อ ${pr.number}`]);
  });

  test('a line a PO was opened from cannot be changed or removed', async () => {
    const { db, f, pr, cement, sand, asInput } = await approvedPrWithPo();
    // Changing it is ignored: the saved line stays as it was
    await updatePr(db, f.users.buyer, pr.id, { lines: [asInput(cement, { qty: D(99), description: 'ปูนแก้' }), asInput(sand)] });
    const kept = (await getPr(db, f.users.buyer, pr.id)).lines.find((l) => l.id === cement.id)!;
    expect([kept.description, Number(kept.qty)]).toEqual(['ปูน', 10]);
    // Removing it is refused
    await expect(updatePr(db, f.users.buyer, pr.id, { lines: [asInput(sand)] })).rejects.toMatchObject({ code: 'PR_LINE_LOCKED' });
  });

  test('only purchasing (or the owner/admin) edits a PR once sent, not the requester', async () => {
    const { db, f, pr, cement, sand, asInput } = await approvedPrWithPo();
    await expect(updatePr(db, f.users.foreman, pr.id, { lines: [asInput(cement), asInput(sand)] })).rejects.toMatchObject({ status: 409 });
    await expect(updatePr(db, f.users.finance, pr.id, { lines: [asInput(cement), asInput(sand)] })).rejects.toMatchObject({ status: 409 });
    await updatePr(db, f.users.buyerHead, pr.id, { lines: [asInput(cement), asInput(sand, { qty: D(3) })] });
    expect(Number((await getPr(db, f.users.buyer, pr.id)).lines.find((l) => l.id === sand.id)!.qty)).toBe(3);
  });
});

describe('printing a PR or PO puts its attachments in the same PDF', () => {
  // A 1×1 PNG
  const png = Uint8Array.from(
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
  );
  async function onePagePdf() {
    const d = await PDFDocument.create();
    d.addPage([300, 300]);
    d.addPage([300, 300]);
    return d.save();
  }

  test('the PO PDF carries its own photo and PDF, then the files of its PR', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const pr = await createPr(db, f.users.foreman, { projectId: f.projectA, lines: [goods('ปูน', 10)] });
    await addAttachment(db, f.users.foreman, { entityType: 'PR', entityId: pr.id, file: new File([png], 'site.png', { type: 'image/png' }) });
    await submitPr(db, f.users.foreman, pr.id);
    await approvePr(db, f.users.pm, pr.id);
    const line = (await getPr(db, f.users.buyer, pr.id)).lines[0]!;

    const prOnly = await PDFDocument.load(await renderDocPdf(db, f.users.buyer, 'pr', pr.id));
    const po = await createPo(db, f.users.buyer, {
      projectId: f.projectA,
      vendorId: f.vendorCo,
      paymentType: 'CREDIT',
      vatMode: 'NONE',
      billDiscount: D(0),
      shipping: D(0),
      lines: [{ prLineId: line.id, description: 'ปูน', unitName: 'ถุง', qty: D(10), unitPrice: D(120), discount: D(0) }],
    });
    await addAttachment(db, f.users.buyer, { entityType: 'PO', entityId: po.id, file: new File([png], 'quote.png', { type: 'image/png' }) });
    await addAttachment(db, f.users.buyer, { entityType: 'PO', entityId: po.id, file: new File([(await onePagePdf()) as BlobPart], 'quotation.pdf', { type: 'application/pdf' }) });
    await submitPo(db, f.users.buyer, po.id);
    await reviewPo(db, f.users.buyerHead, po.id);
    await approvePo(db, f.users.owner, po.id);

    const poPdf = await PDFDocument.load(await renderDocPdf(db, f.users.buyer, 'po', po.id));
    // The document itself is one page here; then 1 photo + 2 PDF pages + the PR's photo
    expect(poPdf.getPageCount()).toBe(1 + 1 + 2 + 1);
    // The PR's own PDF has its page plus its photo
    expect(prOnly.getPageCount()).toBe(2);
  });
});

describe('live updates', () => {
  test('the change counter moves when something is saved', () => {
    const before = liveVersion();
    bumpLive();
    expect(liveVersion()).not.toBe(before);
  });
});
