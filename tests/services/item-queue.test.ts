import { describe, expect, test } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/test-db';
import { seedBasics } from '../helpers/fixtures';
import { items, prs } from '@/db/schema';
import { confidentGroup } from '@/domain/item-classify';
import { getInbox } from '@/server/services/inbox';
import { fileQueuedItem, listAutoFiledItems, listItemQueue, moveAutoFiledItem, skipQueuedItem } from '@/server/services/item-queue';
import { createPr, getPr, submitPr, updatePr } from '@/server/services/pr';

const other = (description: string, itemGroup: string | null = 'อื่นๆ', category = 'อื่น') => ({ description, unitName: 'อัน', qty: 2, category, itemGroup });

async function setup() {
  const db = await createTestDb();
  const f = await seedBasics(db);
  const send = async (...lines: ReturnType<typeof other>[]) => {
    const pr = await createPr(db, f.users.foreman, { projectId: f.projectA, lines });
    await submitPr(db, f.users.foreman, pr.id);
    return pr;
  };
  const named = async (name: string) => db.select().from(items).where(eq(items.name, name));
  return { db, f, send, named };
}

describe('confidentGroup', () => {
  test('reads what the name starts with and does not guess otherwise', () => {
    expect(confidentGroup('ดอกสว่านเจาะคอนกรีต 12 มม.')?.code).toBe('90-07');
    expect(confidentGroup('สายไฟ THW 2.5')?.code).toBe('40-01');
    expect(confidentGroup('ประตูน้ำ 2 นิ้ว')?.code).toBe('30-04');
    expect(confidentGroup('น้ำยาล้างแอร์')).toBeNull();
    expect(confidentGroup('ไม้กวาดทางมะพร้าว')).toBeNull();
    expect(confidentGroup('landscape')).toBeNull();
  });
  test('a register item the name starts with decides, unless the words disagree', () => {
    expect(confidentGroup('ไม้กวาดทางมะพร้าว', [{ code: '90-02-001', name: 'ไม้กวาด' }])?.code).toBe('90-02');
    expect(confidentGroup('สายไฟ THW', [{ code: '90-02-001', name: 'สายไฟ' }])).toBeNull();
    expect(confidentGroup('ไม้กวาดทางมะพร้าว', [{ code: '90-08-001', name: 'ไม้กวาด' }])).toBeNull();
  });
});

describe('new materials from a PR', () => {
  test('are registered in their group when sent; the PR line keeps its category', async () => {
    const { db, f, send, named } = await setup();
    const draft = await createPr(db, f.users.foreman, { projectId: f.projectA, lines: [other('สายไฟ VCT 2x1.5')] });
    expect(await named('สายไฟ VCT 2x1.5')).toHaveLength(0);
    await submitPr(db, f.users.foreman, draft.id);

    const [item] = await named('สายไฟ VCT 2x1.5');
    expect(item).toMatchObject({ category: 'งานระบบไฟฟ้าและสื่อสาร', autoFiledFrom: draft.number });
    expect(item!.code).toMatch(/^40-0?0?1-/);
    expect((await getPr(db, f.users.pm, draft.id)).lines[0]).toMatchObject({ itemId: item!.id, category: 'อื่น', itemGroup: 'อื่นๆ', outsideBoq: false });
    expect(await listItemQueue(db)).toEqual([]);

    // Asked for again: the same item, not a second one
    const again = await send(other('สายไฟ  vct 2×1.5'));
    expect((await getPr(db, f.users.pm, again.id)).lines[0]).toMatchObject({ itemId: item!.id });
    expect(await listAutoFiledItems(db)).toHaveLength(1);
  });

  test('take following codes within one PR', async () => {
    const { send, named } = await setup();
    await send(other('เกรียงสามเหลี่ยม', null), other('จอบด้ามไม้'));
    const codes = [(await named('เกรียงสามเหลี่ยม'))[0]!.code, (await named('จอบด้ามไม้'))[0]!.code];
    expect(codes.every((c) => c.startsWith('90-07-'))).toBe(true);
    expect(new Set(codes).size).toBe(2);
  });

  test('of another category or group are left alone', async () => {
    const { db, send, named } = await setup();
    await send(other('สายไฟ A', 'สายไฟฟ้า', 'งานระบบไฟฟ้าและสื่อสาร'), other('ค้อน B', 'อุปกรณ์ช่าง'));
    expect([...(await named('สายไฟ A')), ...(await named('ค้อน B'))]).toEqual([]);
    expect(await listItemQueue(db)).toEqual([]);
  });

  test('under อื่นๆ of a work category are filed within it, else wait with that category shown', async () => {
    const { db, f, send, named } = await setup();
    const pr = await send(
      other('พุกเหล็ก M12', 'อื่นๆ', 'งานโครงสร้าง'),
      other('สายไฟ C', 'อื่นๆ', 'งานโครงสร้าง'),
      other('ของแปลก D', 'อื่นๆ', 'งานสุขาภิบาล'),
      other('ของแปลก E', null, 'งานสุขาภิบาล'),
    );
    expect((await named('พุกเหล็ก M12'))[0]!.code).toMatch(/^10-08-/);
    expect((await getPr(db, f.users.pm, pr.id)).lines.find((l) => l.description === 'พุกเหล็ก M12')).toMatchObject({ category: 'งานโครงสร้าง', itemGroup: 'อื่นๆ' });
    expect(await named('สายไฟ C')).toEqual([]);
    const queue = await listItemQueue(db);
    expect(queue.map((q) => [q.name, q.category]).sort()).toEqual([
      ['ของแปลก D', 'งานสุขาภิบาล'],
      ['สายไฟ C', 'งานโครงสร้าง'],
    ]);
    const waiting = queue.find((q) => q.name === 'ของแปลก D')!;
    expect((await fileQueuedItem(db, f.users.buyer, waiting.lineId, { name: waiting.name, unitName: 'อัน', groupCode: '30-99' })).code).toBe('30-99-001');
  });

  test('that cannot be placed wait once per name in purchasing’s inbox until filed', async () => {
    const { db, f, send } = await setup();
    const a = await send(other('ของแปลก XZ'));
    const b = await send(other('ของแปลก xz'));
    const queue = await listItemQueue(db);
    expect(queue).toHaveLength(1);
    expect(queue[0]!.prNumbers).toEqual([a.number, b.number]);
    expect((await getInbox(db, f.users.buyer)).find((g) => g.key === 'ITEMS_TO_FILE')?.count).toBe(1);
    expect((await getInbox(db, f.users.foreman)).find((g) => g.key === 'ITEMS_TO_FILE')).toBeUndefined();

    const input = { name: 'ของแปลก XZ', unitName: 'อัน', groupCode: '90-02' };
    await expect(fileQueuedItem(db, f.users.foreman, queue[0]!.lineId, input)).rejects.toMatchObject({ status: 403 });
    await expect(fileQueuedItem(db, f.users.buyer, queue[0]!.lineId, { ...input, groupCode: '' })).rejects.toMatchObject({ code: 'INVALID_ITEM' });
    const { code } = await fileQueuedItem(db, f.users.buyer, queue[0]!.lineId, input);
    expect(code).toMatch(/^90-02-/);
    expect(await listItemQueue(db)).toEqual([]);
    const [la, lb] = [(await getPr(db, f.users.pm, a.id)).lines[0]!, (await getPr(db, f.users.pm, b.id)).lines[0]!];
    expect(la.itemId).toBeTruthy();
    expect(lb.itemId).toBe(la.itemId);
    await expect(fileQueuedItem(db, f.users.buyer, queue[0]!.lineId, input)).rejects.toMatchObject({ code: 'INVALID_STATE' });
  });

  test('filed under the name of an existing item point at that item', async () => {
    const { db, f, send, named } = await setup();
    await send(other('ค้อนหงอน'));
    await send(other('ฆ้อนหงอนใหญ่'));
    const [line] = await listItemQueue(db);
    const [hammer] = await named('ค้อนหงอน');
    expect(await fileQueuedItem(db, f.users.buyer, line!.lineId, { name: 'ค้อนหงอน', unitName: 'อัน', groupCode: '90-07' })).toEqual({ code: hammer!.code, existing: true });
    expect(await named('ค้อนหงอน')).toHaveLength(1);
  });

  test('skipped, cancelled or recategorised ones leave the queue', async () => {
    const { db, f, send } = await setup();
    const a = await send(other('ของแปลก 1'), other('ของแปลก 2'), other('ของแปลก 3'));
    const queue = await listItemQueue(db);
    await skipQueuedItem(db, f.users.buyer, queue.find((q) => q.name === 'ของแปลก 1')!.lineId);
    expect((await listItemQueue(db)).map((q) => q.name).sort()).toEqual(['ของแปลก 2', 'ของแปลก 3']);

    // Purchasing corrects the PR: line 2 gets a real group, a new line is added
    const saved = (await getPr(db, f.users.buyer, a.id)).lines;
    await updatePr(db, f.users.buyer, a.id, {
      lines: [
        ...saved.map((l) => ({ id: l.id, ...other(l.description, l.description === 'ของแปลก 2' ? 'อุปกรณ์ช่าง' : 'อื่นๆ') })),
        other('ของแปลก 4'),
      ],
    });
    expect((await listItemQueue(db)).map((q) => q.name).sort()).toEqual(['ของแปลก 3', 'ของแปลก 4']);

    await db.update(prs).set({ status: 'CANCELLED' }).where(eq(prs.id, a.id));
    expect(await listItemQueue(db)).toEqual([]);
  });

  test('filed in the wrong group can be moved, with a new code', async () => {
    const { db, f, send } = await setup();
    await send(other('กุญแจเลื่อน 12 นิ้ว'));
    const [item] = await listAutoFiledItems(db);
    expect(item!.code).toMatch(/^20-06-/);
    const { code } = await moveAutoFiledItem(db, f.users.buyer, item!.id, '90-07');
    expect(code).toMatch(/^90-07-/);
    expect((await listAutoFiledItems(db))[0]).toMatchObject({ id: item!.id, code });
  });
});
