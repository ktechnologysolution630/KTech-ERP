import { describe, expect, test } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/test-db';
import { seedBasics } from '../helpers/fixtures';
import { glAccounts, journalEntries, journalLines } from '@/db/schema';
import { pettyCashBalance } from '@/domain/petty-cash';
import { listPendingApprovals, decideApproval } from '@/server/services/approvals';
import {
  addPettyCashVoucher,
  cancelPettyCashClaim,
  closePettyCashFund,
  decidePettyCashClaim,
  getPettyCashFund,
  listPettyCashFunds,
  openPettyCashFund,
  payPettyCashClaim,
  removePettyCashVoucher,
  requestPettyCashClaim,
} from '@/server/services/petty-cash';
import { type Db } from '@/db/client';

async function postedLines(db: Db, sourceType: string, sourceId: string) {
  const [entry] = await db
    .select()
    .from(journalEntries)
    .where(and(eq(journalEntries.sourceType, sourceType as never), eq(journalEntries.sourceId, sourceId), eq(journalEntries.status, 'POSTED')));
  if (!entry) return null;
  const lines = await db
    .select({ code: glAccounts.code, debit: journalLines.debit, credit: journalLines.credit })
    .from(journalLines)
    .innerJoin(glAccounts, eq(glAccounts.id, journalLines.accountId))
    .where(eq(journalLines.entryId, entry.id));
  return lines.map((l) => `${l.code} ${Number(l.debit) ? `Dr ${Number(l.debit)}` : `Cr ${Number(l.credit)}`}`).sort();
}

describe('petty cash maths', () => {
  test('cash on hand is the float less what is not yet paid back', () => {
    const b = pettyCashBalance(5_000, [1_200, 300.5]);
    expect(b.unreimbursed.toNumber()).toBe(1_500.5);
    expect(b.onHand.toNumber()).toBe(3_499.5);
  });
});

describe('petty cash service', () => {
  test('open → spend → claim → approve → pay back → close, with the books', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    await expect(openPettyCashFund(db, f.users.foreman, { name: 'หน้างาน A', custodianId: f.users.foreman.id, amount: 5_000 })).rejects.toMatchObject({ status: 403 });

    const fund = await openPettyCashFund(db, f.users.finance, {
      name: 'เงินสดย่อยหน้างาน A',
      custodianId: f.users.foreman.id,
      projectId: f.projectA,
      amount: 5_000,
      openedOn: '2026-11-02',
      openMethod: 'TRANSFER',
    });
    expect(fund.number).toMatch(/^PCF-\d{4}-0001$/);
    expect(await postedLines(db, 'PETTY_CASH_OPEN', fund.id)).toEqual(['1115 Dr 5000', '1120 Cr 5000']);

    await addPettyCashVoucher(db, f.users.foreman, fund.id, { description: 'ค่าน้ำดื่มคนงาน', paidTo: 'ร้านสมใจ', amount: 1_070, vat: 70, spentOn: '2026-11-03' });
    await addPettyCashVoucher(db, f.users.foreman, fund.id, { description: 'ค่าตะปู', amount: 430, evidence: 'NONE' });
    await expect(addPettyCashVoucher(db, f.users.foreman, fund.id, { description: 'เกินวงเงิน', amount: 3_600 })).rejects.toMatchObject({ code: 'OVER_FLOAT' });
    await expect(addPettyCashVoucher(db, f.users.otherForeman, fund.id, { description: 'คนอื่น', amount: 10 })).rejects.toMatchObject({ status: 403 });

    let view = await getPettyCashFund(db, f.users.foreman, fund.id);
    expect(view).toMatchObject({ onHand: 3_500, unreimbursed: 1_500, canRecord: true, canClose: false });
    expect(view.vouchers[0].projectName).toBe('โครงการก่อสร้างคลังสินค้า A');
    // Someone without the fund does not see it
    expect((await listPettyCashFunds(db, f.users.otherForeman)).rows).toHaveLength(0);

    const claim = await requestPettyCashClaim(db, f.users.foreman, fund.id);
    await expect(requestPettyCashClaim(db, f.users.foreman, fund.id)).rejects.toMatchObject({ code: 'NOTHING_TO_CLAIM' });
    // On a claim, an expense can no longer be removed
    view = await getPettyCashFund(db, f.users.foreman, fund.id);
    await expect(removePettyCashVoucher(db, f.users.foreman, view.vouchers[0].id)).rejects.toMatchObject({ status: 409 });

    await expect(decidePettyCashClaim(db, f.users.foreman, claim.id, true)).rejects.toMatchObject({ status: 403 });
    await expect(payPettyCashClaim(db, f.users.finance, claim.id, {})).rejects.toMatchObject({ status: 409 });
    // The approval centre lists it for the owner and decides it there
    const pending = await listPendingApprovals(db, f.users.owner);
    expect(pending.find((p) => p.id === claim.id)).toMatchObject({ type: 'PETTY_CASH_CLAIM', amount: 1_500 });
    await decideApproval(db, f.users.owner, { type: 'PETTY_CASH_CLAIM', id: claim.id, approve: true });

    await payPettyCashClaim(db, f.users.finance, claim.id, { paidOn: '2026-11-10', method: 'CASH' });
    expect(await postedLines(db, 'PETTY_CASH_CLAIM', claim.id)).toEqual(['1110 Cr 1500', '1140 Dr 70', '5300 Dr 1430']);
    view = await getPettyCashFund(db, f.users.foreman, fund.id);
    expect(view).toMatchObject({ onHand: 5_000, unreimbursed: 0 });
    expect(view.claims[0]).toMatchObject({ status: 'PAID', total: 1_500, vat: 70 });

    await closePettyCashFund(db, f.users.finance, fund.id, { closedOn: '2026-11-30', method: 'CASH' });
    expect(await postedLines(db, 'PETTY_CASH_CLOSE', fund.id)).toEqual(['1110 Dr 5000', '1115 Cr 5000']);
    await expect(addPettyCashVoucher(db, f.users.foreman, fund.id, { description: 'หลังปิด', amount: 10 })).rejects.toMatchObject({ status: 409 });
  });

  test('a refused or cancelled claim lets its expenses be claimed again; open expenses block closing', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const fund = await openPettyCashFund(db, f.users.finance, { name: 'สำนักงาน', custodianId: f.users.foreman.id, amount: 2_000 });
    await addPettyCashVoucher(db, f.users.foreman, fund.id, { description: 'ค่าส่งเอกสาร', amount: 150 });

    const first = await requestPettyCashClaim(db, f.users.foreman, fund.id);
    await expect(decidePettyCashClaim(db, f.users.owner, first.id, false, '')).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    await decidePettyCashClaim(db, f.users.owner, first.id, false, 'ขาดใบเสร็จ');
    const second = await requestPettyCashClaim(db, f.users.foreman, fund.id);
    await cancelPettyCashClaim(db, f.users.foreman, second.id);
    expect((await getPettyCashFund(db, f.users.foreman, fund.id)).vouchers[0].claimNumber).toBeNull();

    await expect(closePettyCashFund(db, f.users.finance, fund.id, {})).rejects.toMatchObject({ status: 409 });
    const v = (await getPettyCashFund(db, f.users.foreman, fund.id)).vouchers[0];
    await removePettyCashVoucher(db, f.users.foreman, v.id);
    await closePettyCashFund(db, f.users.finance, fund.id, {});
    expect((await listPettyCashFunds(db, f.users.finance)).rows[0].status).toBe('CLOSED');
  });
});
