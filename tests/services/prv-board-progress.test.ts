import { beforeEach, describe, expect, it } from 'vitest';
import { createPrv, getPrvById, listTaskClaimProgress, transitionPrv, updatePrv, type CreatePrvInput } from '@/server/services/prv';
import { createTask } from '@/server/services/tasks';
import { createTestDb } from '../helpers/test-db';
import { seedBasics } from '../helpers/fixtures';

describe('claim % taken from the project board', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let f: Awaited<ReturnType<typeof seedBasics>>;

  beforeEach(async () => {
    db = await createTestDb();
    f = await seedBasics(db);
  });

  const claim = (taskId: string | null, progressPercent: number, projectId = f.projectA): CreatePrvInput => ({
    projectId,
    vendorId: f.vendorPerson,
    category: 'EXPENSE',
    installmentNo: 1,
    items: [{ description: 'งานฐานราก', quantity: 1, unit: 'งาน', unitPrice: 100000, progressPercent, taskId }],
  });

  it('lists board tasks with progress and what other claims already asked for; a sent-back claim does not count', async () => {
    const task = await createTask(db, f.users.admin, f.projectA, { title: 'งานฐานราก', progress: 60 });
    expect(await listTaskClaimProgress(db, f.users.foreman, f.projectA)).toEqual([
      { id: task.id, title: 'งานฐานราก', progress: 60, claimedPercent: 0 },
    ]);

    const first = await createPrv(db, f.users.foreman, claim(task.id, 40));
    expect((await listTaskClaimProgress(db, f.users.foreman, f.projectA))[0].claimedPercent).toBe(40);
    // The claim being edited is left out of its own count
    expect((await listTaskClaimProgress(db, f.users.foreman, f.projectA, first.id))[0].claimedPercent).toBe(0);

    await transitionPrv(db, f.users.foreman, first.id, 'submit');
    await transitionPrv(db, f.users.pm, first.id, 'reject', 'ผลงานยังไม่ถึง');
    expect((await listTaskClaimProgress(db, f.users.foreman, f.projectA))[0].claimedPercent).toBe(0);
  });

  it('the PM sees the board task on the claim, with the other claims counted', async () => {
    const task = await createTask(db, f.users.admin, f.projectA, { title: 'งานฐานราก', progress: 60 });
    await createPrv(db, f.users.foreman, claim(task.id, 30));
    const second = await createPrv(db, f.users.foreman, claim(task.id, 40));
    const detail = await getPrvById(db, f.users.pm, second.id);
    expect(detail?.items[0].taskId).toBe(task.id);
    expect(detail?.boardTasks).toEqual([{ id: task.id, title: 'งานฐานราก', progress: 60, claimedPercent: 30 }]);
  });

  it('refuses a board task from another project', async () => {
    const other = await createTask(db, f.users.admin, f.projectB, { title: 'งานหลังคา', progress: 50 });
    await expect(createPrv(db, f.users.admin, claim(other.id, 50))).rejects.toMatchObject({ code: 'INVALID_PRV' });
  });
});

describe('contractor installments need a PO', () => {
  it('a contractor claim without a PO is refused, on open and on edit; an expense claim is not', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const base = {
      projectId: f.projectA,
      vendorId: f.vendorPerson,
      items: [{ description: 'ค่าแรงช่าง', quantity: 1, unit: 'งาน', unitPrice: 10000, progressPercent: 100 }],
    };
    await expect(createPrv(db, f.users.foreman, { ...base, category: 'CONTRACTOR_PROGRESS', installmentNo: 1 })).rejects.toMatchObject({ code: 'PO_REQUIRED' });
    const expense = await createPrv(db, f.users.foreman, { ...base, category: 'EXPENSE' });
    await expect(updatePrv(db, f.users.foreman, expense.id, { ...base, category: 'CONTRACTOR_PROGRESS', installmentNo: 1 })).rejects.toMatchObject({ code: 'PO_REQUIRED' });
  });
});
