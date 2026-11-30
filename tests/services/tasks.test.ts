import { describe, expect, test } from 'vitest';
import { createTestDb } from '../helpers/test-db';
import { seedBasics } from '../helpers/fixtures';
import { createTask, deleteTask, listProjectTasks, updateTask } from '@/server/services/tasks';
import { createProject } from '@/server/services/master';
import { saveProjectMainBoq } from '@/server/services/boq';

describe('task service', () => {
  test('PM builds a two-level WBS listed parent-first', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const prep = await createTask(db, f.users.pm, f.projectA, { title: 'งานเตรียมการ' });
    const found = await createTask(db, f.users.pm, f.projectA, { title: 'งานฐานราก' });
    await createTask(db, f.users.pm, f.projectA, { title: 'สำรวจพื้นที่', parentId: prep.id, value: 50_000 });
    await createTask(db, f.users.pm, f.projectA, { title: 'ขุดดิน', parentId: found.id });
    await createTask(db, f.users.pm, f.projectA, { title: 'ผังบริเวณ', parentId: prep.id });

    const list = await listProjectTasks(db, f.users.pm, f.projectA);
    expect(list.tasks.map((t) => `${t.wbs} ${t.title}`)).toEqual([
      '1 งานเตรียมการ',
      '1.1 สำรวจพื้นที่',
      '1.2 ผังบริเวณ',
      '2 งานฐานราก',
      '2.1 ขุดดิน',
    ]);
    expect(list.tasks[0].hasChildren).toBe(true);
    expect(list.tasks[1].value).toBe(50_000);
    expect(list.canManage).toBe(true);

    await expect(
      createTask(db, f.users.pm, f.projectA, { title: 'ระดับ 3', parentId: list.tasks[1].id }),
    ).rejects.toMatchObject({ status: 400 });
  });

  test('DONE forces 100 %, dates must be ordered, deleting a parent removes children', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const parent = await createTask(db, f.users.pm, f.projectA, { title: 'หลัก' });
    const child = await createTask(db, f.users.pm, f.projectA, { title: 'ย่อย', parentId: parent.id });

    await updateTask(db, f.users.pm, child.id, { status: 'DONE', progress: 10 });
    let list = await listProjectTasks(db, f.users.pm, f.projectA);
    expect(list.tasks.find((t) => t.id === child.id)).toMatchObject({ status: 'DONE', progress: 100 });

    await updateTask(db, f.users.pm, child.id, { startDate: '2026-12-01' });
    await expect(updateTask(db, f.users.pm, child.id, { dueDate: '2026-11-30' })).rejects.toMatchObject({
      status: 400,
    });

    await deleteTask(db, f.users.pm, parent.id);
    list = await listProjectTasks(db, f.users.pm, f.projectA);
    expect(list.tasks).toHaveLength(0);
  });

  test('foreman adds tasks on own project and edits/deletes only the ones they added', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const t = await createTask(db, f.users.pm, f.projectA, { title: 'เทคอนกรีต' });

    await updateTask(db, f.users.foreman, t.id, { progress: 40, status: 'IN_PROGRESS' });
    await expect(updateTask(db, f.users.foreman, t.id, { title: 'เปลี่ยนชื่อ' })).rejects.toMatchObject({
      status: 403,
    });
    await expect(deleteTask(db, f.users.foreman, t.id)).rejects.toMatchObject({ status: 403 });

    const own = await createTask(db, f.users.foreman, f.projectA, { title: 'ผูกเหล็กเสา' });
    await updateTask(db, f.users.foreman, own.id, { title: 'ผูกเหล็กเสาชั้น 1' });
    await expect(createTask(db, f.users.otherForeman, f.projectA, { title: 'x' })).rejects.toMatchObject({ status: 403 });
    await expect(updateTask(db, f.users.otherForeman, own.id, { title: 'y' })).rejects.toMatchObject({ status: 403 });
    await expect(updateTask(db, f.users.otherForeman, t.id, { progress: 90 })).rejects.toMatchObject({
      status: 403,
    });

    const view = await listProjectTasks(db, f.users.foreman, f.projectA);
    expect(view.canManage).toBe(false);
    expect(view.canCreate).toBe(true);
    expect(view.canUpdateProgress).toBe(true);
    expect(view.tasks.find((x) => x.id === t.id)).toMatchObject({ progress: 40, canEdit: false });
    expect(view.tasks.find((x) => x.id === own.id)).toMatchObject({ title: 'ผูกเหล็กเสาชั้น 1', canEdit: true });

    await deleteTask(db, f.users.foreman, own.id);
    expect((await listProjectTasks(db, f.users.foreman, f.projectA)).tasks).toHaveLength(1);
  });
});

describe('createProject', () => {
  test('blank code gets a running number; duplicate codes are rejected, not overwritten', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const auto = await createProject(db, f.users.admin, { name: 'อาคารใหม่' });
    expect(auto.code).toMatch(/^PJ-\d{4}-0001$/);
    expect(auto.status).toBe('PLANNING');

    await expect(createProject(db, f.users.admin, { code: 'PJ-001', name: 'ทับของเดิม' })).rejects.toMatchObject({
      status: 409,
    });
    await expect(createProject(db, f.users.foreman, { name: 'ไม่มีสิทธิ์' })).rejects.toMatchObject({
      status: 403,
    });
  });

  test('cover must be a raster image within the size cap', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    const svg = new File(['<svg/>'], 'x.svg', { type: 'image/svg+xml' });
    await expect(createProject(db, f.users.admin, { name: 'ก' }, svg)).rejects.toMatchObject({ status: 400 });
    const huge = new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' });
    await expect(createProject(db, f.users.admin, { name: 'ข' }, huge)).rejects.toMatchObject({ status: 400 });
  });

  test('picking a standard group creates it once, then reuses it', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    await createTask(db, f.users.pm, f.projectA, { title: 'ระบบไฟฟ้า', parentGroup: 'งานโครงสร้าง' });
    await createTask(db, f.users.pm, f.projectA, { title: 'เทฐานราก', parentGroup: 'งานโครงสร้าง' });
    await createTask(db, f.users.pm, f.projectA, { title: 'ปรับพื้นที่', parentGroup: 'งานเตรียมการ' });

    const list = await listProjectTasks(db, f.users.pm, f.projectA);
    expect(list.tasks.map((t) => `${t.wbs} ${t.title}`)).toEqual([
      '1 งานโครงสร้าง',
      '1.1 ระบบไฟฟ้า',
      '1.2 เทฐานราก',
      '2 งานเตรียมการ',
      '2.1 ปรับพื้นที่',
    ]);

    await expect(
      createTask(db, f.users.pm, f.projectA, { title: 'x', parentGroup: 'กลุ่มแปลก' as never }),
    ).rejects.toMatchObject({ status: 400 });
  });

  test('groups come from the project BOQ categories when it has a BOQ', async () => {
    const db = await createTestDb();
    const f = await seedBasics(db);
    let list = await listProjectTasks(db, f.users.pm, f.projectA);
    expect(list.groupSource).toBe('STANDARD');

    await saveProjectMainBoq(db, f.users.pm, f.projectA, {
      baseUpdatedAt: null,
      revision: 0,
      estimateDate: null,
      projectTitle: '',
      location: '',
      owner: '',
      workDetail: '',
      estimator: '',
      overheadPercent: 0,
      discountAmount: 0,
      vatPercent: 7,
      remarks: '',
      lines: [
        { isCategory: true, isBold: true, no: '1', description: 'งานฐานราก', qty: '', unit: '', materialRate: '', laborRate: '', note: '' },
        { isCategory: false, isBold: false, no: '1.1', description: 'เสาเข็ม', qty: 10, unit: 'ต้น', materialRate: 100, laborRate: 10, note: '' },
        { isCategory: true, isBold: true, no: '1.11', description: 'งานโครงหลังคา', qty: '', unit: '', materialRate: '', laborRate: '', note: '' },
      ],
    });
    list = await listProjectTasks(db, f.users.pm, f.projectA);
    expect(list.groupSource).toBe('BOQ');
    expect(list.groupOptions).toEqual([
      { label: '1 งานฐานราก', title: 'งานฐานราก', categories: [] },
      { label: '1.11 งานโครงหลังคา', title: 'งานโครงหลังคา', categories: [] },
    ]);

    await createTask(db, f.users.pm, f.projectA, { title: 'มุงหลังคา', parentGroup: 'งานโครงหลังคา' });
    await createTask(db, f.users.pm, f.projectA, { title: 'ติดเชิงชาย', parentGroup: 'งานโครงหลังคา' });
    list = await listProjectTasks(db, f.users.pm, f.projectA);
    expect(list.tasks.map((t) => `${t.wbs} ${t.title}`)).toEqual(['1 งานโครงหลังคา', '1.1 มุงหลังคา', '1.2 ติดเชิงชาย']);

    // Standard names are not offered once the project has a BOQ
    await expect(
      createTask(db, f.users.pm, f.projectA, { title: 'x', parentGroup: 'งานเตรียมการ' }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
