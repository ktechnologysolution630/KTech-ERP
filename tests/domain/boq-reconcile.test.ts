import { describe, expect, test } from 'vitest';
import type { ImportedBoqLine } from '@/domain/boq-import';
import { reconcileBoq, rowAmount, type ReconcilableRow } from '@/domain/boq-reconcile';

const line = (description: string, qty: number | '', unit = '', matRate: number | '' = '', labRate: number | '' = '', extra: Partial<ImportedBoqLine> = {}): ImportedBoqLine => ({
  isCategory: false, isBold: false, no: '', description, qty, unit, matRate, labRate, note: '', ...extra,
});
const row = (id: string, ...args: Parameters<typeof line>): ReconcilableRow => ({ ...line(...args), id });
const run = (current: ReconcilableRow[], file: ImportedBoqLine[], inUse: string[] = []) => {
  let n = 0;
  return reconcileBoq(current, file, new Set(inUse), (l): ReconcilableRow => ({ ...l, id: `new${++n}` }));
};
const total = (rows: ReconcilableRow[]) => rows.reduce((sum, r) => sum + rowAmount(r), 0);

describe('bringing a saved BOQ to what the file says', () => {
  test('a matching row keeps its id and takes the price of the file', () => {
    const r = run([row('a', '- Accessories', 1, 'lot')], [line('- Accessories', 1, 'lot', 145869)]);
    expect(r.rows).toMatchObject([{ id: 'a', matRate: 145869 }]);
    expect(r.repriced).toHaveLength(1);
    expect([r.added, r.removed, r.keptInUse]).toEqual([[], [], []]);
  });

  test('rows not in the file go, unless a document uses them; those stay where they were', () => {
    const current = [row('a', 'งานลิฟต์', 1, 'งาน', 10), row('b', 'ท่อเก่า', 1, 'ม.', 5), row('c', 'ปั๊มเก่า', 1, 'ชุด', 7), row('d', 'งานไฟ', 1, 'งาน', 20)];
    const r = run(current, [line('งานลิฟต์', 1, 'งาน', 10), line('งานไฟ', 1, 'งาน', 20), line('งานใหม่', 1, 'งาน', 3)], ['c']);
    expect(r.rows.map((x) => x.id)).toEqual(['a', 'c', 'd', 'new1']);
    expect(r.removed.map((x) => x.id)).toEqual(['b']);
    expect(r.keptInUse.map((x) => x.id)).toEqual(['c']);
  });

  test('the same name many times is told apart by quantity', () => {
    const current = [row('old', 'Dia. 2"', 9, 'ม.', 100), row('real', 'Dia. 2"', 4, 'ม.', 100)];
    const r = run(current, [line('Dia. 2"', 4, 'ม.', 100)]);
    expect(r.rows.map((x) => x.id)).toEqual(['real']);
  });

  test('a row that moved in the file keeps its id', () => {
    const r = run([row('a', 'ก', 1, 'งาน', 1), row('b', 'ข', 1, 'งาน', 2)], [line('ข', 1, 'งาน', 2), line('ก', 1, 'งาน', 1)]);
    expect(r.rows.map((x) => x.id)).toEqual(['b', 'a']);
  });

  test('a row converted to another unit stays converted, at the money of the file', () => {
    const r = run([row('a', 'เหล็ก DB12', 93.75, 'เส้น', 300.12, 60)], [line('เหล็ก DB12', 1000, 'กก.', 28.123, 6)]);
    expect(r.rows[0]).toMatchObject({ id: 'a', unit: 'เส้น' });
    expect(r.rows[0]!.qty).toBeCloseTo(93.75, 0);
    expect(rowAmount(r.rows[0]!)).toBe(34123);
  });

  test('a converted row in a section that is now multiplied gets the whole quantity in its own unit, once', () => {
    // 1 กก. = 1/2.664 เส้น; saved when the section was still priced per 1 ม.
    const file = [line('เหล็ก RB6', 525.8, 'กก.', 20.78, 4.23, { qtyPerUnit: 1.1 })];
    const once = run([row('a', 'เหล็ก RB6', 0.413, 'เส้น', 55.35792, 11.26872)], file);
    expect(once.rows[0]).toMatchObject({ unit: 'เส้น' });
    expect(once.rows[0]!.qty).toBeCloseTo(525.8 / 2.664, 0);
    expect(rowAmount(once.rows[0]!)).toBeCloseTo(525.8 * 20.78 + 525.8 * 4.23, 1);
    expect(run(once.rows, file).rows).toEqual(once.rows);
  });

  test('keeps the spelling of the unit and a note typed in the system', () => {
    const r = run([row('a', 'ปูพื้น', 5, 'ตารางเมตร', 10, '', { note: 'รอแบบ' })], [line('ปูพื้น', 6, 'ตร.ม.', 10, '', { note: 'ไฟล์' })]);
    expect(r.rows[0]).toMatchObject({ qty: 6, unit: 'ตารางเมตร', note: 'รอแบบ' });
  });

  test('a second update changes nothing', () => {
    const file = [line('หมวด 1', '', '', '', '', { isCategory: true }), line('ก', 2, 'ม.', 1.234567), line('ข', 1, 'งาน', 5)];
    const once = run([row('a', 'ข', 1, 'งาน', 4)], file);
    const twice = run(once.rows, file);
    expect(twice.rows).toEqual(once.rows);
    expect(twice.repriced).toEqual([]);
    expect(total(twice.rows)).toBeCloseTo(7.47, 2);
  });
});
