import { computeBoqTotals } from '@/domain/boq';
import { describe, expect, test } from 'vitest';
import { parseBoqWorkbook, type BoqSheetCell, type BoqSheetGrid } from '@/domain/boq-import';

type Raw = string | number | { v: number; w: string } | null;
const cell = (raw: Raw): BoqSheetCell | null => {
  if (raw === null || raw === '') return null;
  return typeof raw === 'object' ? raw : { v: raw, w: String(raw) };
};
const sheet = (name: string, rows: Raw[][]): BoqSheetGrid => ({ name, rows: rows.map((r) => r.map(cell)) });

// The two-row heading of the government form, whose description column has no heading
const FORM_HEADING: Raw[][] = [
  ['ลำดับที่', '', 'จำนวน', 'หน่วย', 'ราคาวัสดุ', '', 'ค่าแรงงาน', '', 'รวมค่าวัสดุ', 'หมายเหตุ'],
  ['', '', '', '', 'ราคาต่อหน่วย', 'จำนวนเงิน', 'ราคาหน่วยละ', 'จำนวนเงิน', 'และค่าแรงงาน', ''],
];
const form = (name: string, rows: Raw[][]) =>
  sheet(name, [
    ['', 'รายการประมาณราคา โครงการ', 'อาคารตัวอย่าง', '', '', '', '', '', '', 'แบบ ปร.4'],
    ['', 'เจ้าของ', 'เทศบาลตัวอย่าง'],
    ['', 'สถานที่ก่อสร้าง', 'ตำบลตัวอย่าง จังหวัดตัวอย่าง'],
    ['', 'คำนวณราคากลางราคาเมื่อวันที่', 'วันที่   18    เดือน ธันวาคม  พ.ศ.2568', '', '', '', '', 'แบบเลขที่', 'ตย.1/2568'],
    ...FORM_HEADING,
    ...rows,
  ]);

describe('picking the BOQ tables out of a workbook', () => {
  const quantities = form('ปร.4 อาคาร', [[1, 'งานโครงสร้าง'], [1.1, 'เจาะสำรวจ', 2, 'จุด', 100, 200, 50, 100, 300]]);
  const summary = sheet('ปร.5', [['ลำดับ', 'รายการ', '', '', 'ค่าวัสดุและค่าแรง', 'Factor F'], [1, 'งานอาคาร', '', '', 500000, 1.07]]);
  const priceList = sheet('ราคาวัสดุ', [['ลำดับที่', 'รายการ', '', 'จำนวน', 'หน่วย', 'ราคา/หน่วย', 'ราคารวม'], [1, 'ปูนซีเมนต์', '', 260, 'กก.', 2.76, 717.6]]);

  test('uses the quantity sheets and leaves summaries and price lists out', () => {
    const r = parseBoqWorkbook([summary, quantities, priceList, sheet('ว่าง', [])]);
    expect(r.usedSheets).toEqual([{ name: 'ปร.4 อาคาร', categories: 1, items: 1 }]);
    expect(r.skippedSheets).toEqual(['ปร.5', 'ราคาวัสดุ', 'ว่าง']);
    expect(r.lines.map((l) => l.description)).toEqual(['งานโครงสร้าง', 'เจาะสำรวจ']);
  });

  test('a plain priced table is used only when the file has nothing better', () => {
    const r = parseBoqWorkbook([priceList]);
    expect(r.lines).toMatchObject([{ description: 'ปูนซีเมนต์', qty: 260, unit: 'กก.', matRate: 2.76, labRate: '' }]);
  });

  test('a file with no table at all gives nothing', () => {
    const r = parseBoqWorkbook([summary, sheet('บันทึก', [['สวัสดี']])]);
    expect(r.lines).toEqual([]);
    expect(r.usedSheets).toEqual([]);
  });
});

describe('reading the rows', () => {
  const read = (rows: Raw[][]) => parseBoqWorkbook([form('ปร.4', rows)]);

  test('takes quantity, unit and both prices from the right columns', () => {
    const { lines } = read([[1.1, 'คอนกรีต', 10, 'ลบ.ม.', 2200, 22000, 350, 3500, 25500, 'รวมค่าส่ง']]);
    expect(lines).toEqual([{ isCategory: false, isBold: false, no: '1.1', description: 'คอนกรีต', qty: 10, unit: 'ลบ.ม.', matRate: 2200, labRate: 350, note: 'รวมค่าส่ง' }]);
  });

  test('totals the file adds itself are not counted again', () => {
    const { lines } = read([
      [1, 'งานโครงสร้าง', '', 'รวม', '', '', '', '', 500],
      ['', 'สรุปงานอาคาร', '', '', '', '', '', '', 500],
      [1, 'งานโครงสร้าง'],
      [1.1, 'เจาะสำรวจ', 2, 'จุด', 100, 200, 50, 100, 300],
      ['', 'รวมงานโครงสร้าง', '', '', '', '', '', '', 300],
    ]);
    expect(lines.map((l) => l.description)).toEqual(['งานโครงสร้าง', 'เจาะสำรวจ']);
  });

  test('an item whose name merely starts with the word for total stays, because it has a quantity', () => {
    expect(read([['', 'รวมค่าติดตั้งระบบ', 1, 'งาน', 500]]).lines).toMatchObject([{ description: 'รวมค่าติดตั้งระบบ', qty: 1, matRate: 500 }]);
  });

  test('numbering is kept as Excel shows it, so 1.10 does not become 1.1', () => {
    const { lines } = read([[{ v: 1.1, w: '1.10' }, 'เหล็กเสริม', 5, 'กก.']]);
    expect(lines[0]!.no).toBe('1.10');
  });

  test('whole-numbered headings become categories; sub-headings and run-over lines stay as text in place', () => {
    const { lines } = read([
      ['', 'อาคารตัวอย่าง'],
      [1, 'งานโครงสร้าง'],
      [1.7, 'คอนกรีต'],
      ['', ' - คอนกรีตหยาบ', 14, 'ลบ.ม.'],
      ['', ' - กล้องวงจรปิดแบบมุมมองคงที่', 28, 'ชุด'],
      ['', 'ภายในอาคาร สำหรับใช้งานทั่วไป'],
      ['', 'LP3'],
    ]);
    expect(lines.map((l) => [l.isCategory, l.qty === '' ? 'text' : 'item', l.description])).toEqual([
      [false, 'text', 'อาคารตัวอย่าง'],
      [true, 'text', 'งานโครงสร้าง'],
      [false, 'text', 'คอนกรีต'],
      [false, 'item', '- คอนกรีตหยาบ'],
      [false, 'item', '- กล้องวงจรปิดแบบมุมมองคงที่'],
      [false, 'text', 'ภายในอาคาร สำหรับใช้งานทั่วไป'],
      [false, 'text', 'LP3'],
    ]);
    expect(lines[2]).toMatchObject({ isBold: true, no: '1.7' });
  });

  test('without numbered sections, plain headings become the categories', () => {
    const { lines } = read([['', 'ค่าใช้จ่ายพิเศษ'], ['', ' - รายละเอียดย่อย'], [1, 'ค่าเครน', 1, 'งาน', 170000]]);
    expect(lines.map((l) => l.isCategory)).toEqual([true, false, false]);
  });

  test('a form with one lump-sum column gives a rate per unit', () => {
    const r = parseBoqWorkbook([
      sheet('ปร.4 พิเศษ', [
        ['ลำดับที่', '', 'จำนวน', 'หน่วย', 'ค่าใช้จ่ายรวม', '', 'หมายเหตุ'],
        ['', '', '', '', '(ค่าก่อสร้าง)'],
        ['', 'ค่าใช้จ่ายพิเศษตามข้อกำหนด'],
        [1, 'ค่าเครน', 2, 'งาน', 170000],
        ['', 'รวม', '', '', 170000],
      ]),
    ]);
    expect(r.lines).toMatchObject([{ isCategory: true, description: 'ค่าใช้จ่ายพิเศษตามข้อกำหนด' }, { qty: 2, matRate: 85000, labRate: '' }]);
    expect(r.unpricedItems).toBe(0);
  });

  test('a remark written one column past the heading is kept, but helper figures are not', () => {
    const { lines } = read([
      ['', 'ขนย้ายดิน', 925, 'ลบ.ม.', '', '', '', '', 0, '', 'คิดค่าขนส่ง 15 กม.'],
      ['', 'เบรกเกอร์', 3, 'Set', '', '', '', '', 0, '', 0, '', 0],
    ]);
    expect(lines.map((l) => l.note)).toEqual(['คิดค่าขนส่ง 15 กม.', '']);
  });

  test('empty price cells stay empty rather than becoming a price of zero, and are counted', () => {
    const r = read([['', 'เจาะสำรวจ', 2, 'จุด'], ['', 'คอนกรีต', 1, 'ลบ.ม.', 100]]);
    expect(r.lines[0]).toMatchObject({ matRate: '', labRate: '' });
    expect(r.unpricedItems).toBe(1);
  });

  test('values round the way the save stores them', () => {
    const { lines } = read([['', 'ตะปู', 1728.2256, 'กก.', 12.345, '', 6.784]]);
    expect(lines[0]).toMatchObject({ qty: 1728.226, matRate: 12.345, labRate: 6.784 });
  });

  test('flags a row whose amount in the file differs from quantity × rate, allowing for rounding', () => {
    const r = read([
      ['', 'ถูก', 2, 'จุด', 100, 200, 50, 100, 300],
      ['', 'ปัดเศษ', 3, 'จุด', 33.33, 100, 0, 0, 100],
      ['', 'ผิด', 2, 'จุด', 100, 999, 50, 100, 1099],
    ]);
    expect(r.amountMismatches).toEqual(['ปร.4 แถว 9']);
  });

  test('a formula amount that has not been worked out (zero) is not a mismatch', () => {
    expect(read([['', 'ยังไม่คำนวณ', 2, 'จุด', 100, 0, 50, 0, 0]]).amountMismatches).toEqual([]);
  });

  test('reports a quantity it cannot read, by sheet and row, instead of guessing', () => {
    const r = read([['', 'ติดลบ', -5, 'จุด', 10], ['', 'คำ', 'เหมา', 'งาน', 10]]);
    expect(r.unreadable).toEqual(['ปร.4 แถว 7: จำนวนติดลบ', 'ปร.4 แถว 8: จำนวน "เหมา" ไม่ใช่ตัวเลข']);
    expect(r.lines.map((l) => l.qty)).toEqual(['', '']);
  });

  test('skips repeated page headings, signatures and rows with no description', () => {
    const { lines } = read([
      ['ลำดับที่', '', 'จำนวน', 'หน่วย'],
      ['', '', '', '', '', '', '', '', 0],
      ['', '(ลงชื่อ)  ผู้ประมาณราคา'],
      ['', 'ของจริง', 1, 'งาน'],
    ]);
    expect(lines.map((l) => l.description)).toEqual(['ของจริง']);
  });

  test('clips text to what the save accepts', () => {
    const { lines } = read([['1.2.3.4.5.6.7.8.9.10.11.12', 'ก'.repeat(1200), 1, 'ห'.repeat(60)]]);
    expect(lines[0]!.no).toHaveLength(20);
    expect(lines[0]!.description).toHaveLength(1000);
    expect(lines[0]!.unit).toHaveLength(50);
  });
});

describe('matching the total of the file', () => {
  const total = (lines: { qty: number | ''; matRate: number | ''; labRate: number | '' }[]) => lines.reduce((sum, l) => sum + (l.qty || 0) * ((l.matRate || 0) + (l.labRate || 0)), 0);

  const read = (rows: Raw[][]) => parseBoqWorkbook([form('ปร.4', rows)]);
  const satang = (lines: { qty: number | ''; matRate: number | ''; labRate: number | '' }[]) =>
    computeBoqTotals({ rows: lines.map((l) => ({ isCategory: false, qty: l.qty, materialRate: l.matRate, laborRate: l.labRate })), overheadPercent: 0, discountAmount: 0, vatPercent: 0 }).directCost.toFixed(2);

  test('unrounded amounts add up to the same satang as in Excel, and clean rates stay as typed', () => {
    const rows: Raw[][] = Array.from({ length: 30 }, (_, i) => ['', `งาน ${i}`, 1.3333, 'ม.', 10.01, 1.3333 * 10.01, 0, 0, 1.3333 * 10.01]);
    const { lines } = read([['', 'ราคาลงตัว', 3, 'จุด', 100, 300, 50, 150, 450], ...rows]);
    expect(satang(lines)).toBe((450 + 30 * 1.3333 * 10.01).toFixed(2));
    expect(lines[0]).toMatchObject({ matRate: 100, labRate: 50 });
  });

  test('where the amount is not quantity × rate, the amount of the file is used', () => {
    const { lines, amountMismatches } = read([['', 'ทดสอบท่อ', 2, 'งาน', 100, 200, 50, 110, 310]]);
    expect(lines[0]).toMatchObject({ matRate: 100, labRate: 55 });
    expect(amountMismatches).toHaveLength(1);
  });

  test('a total that disagrees with the two amounts beside it wins, as it does in the sum of the file', () => {
    expect(satang(read([['', 'ฝาท่อ', 1, 'ชุด', 100, 100, 50, 50, 160]]).lines)).toBe('160.00');
  });

  test('reads amounts under the heading เป็นเงิน', () => {
    const r = parseBoqWorkbook([
      sheet('ปร.4', [
        ['ลำดับ', 'รายการ', 'จำนวน', 'หน่วย', 'ค่าวัสดุ', '', 'ค่าแรงงาน', '', 'รวมเป็นเงิน'],
        ['', '', '', '', 'หน่วยละ', 'เป็นเงิน', 'หน่วยละ', 'เป็นเงิน'],
        ['', 'ทดสอบท่อ', 1, 'งาน', 1805.16, 1805.16, 540.96, 552, 2357.16],
      ]),
    ]);
    expect(r.lines[0]).toMatchObject({ matRate: 1805.16, labRate: 552 });
  });

  test('a file without amounts keeps its rates', () => {
    expect(read([['', 'ตะปู', 1728.2256, 'กก.', 12.345, '', 6.784]]).lines[0]).toMatchObject({ matRate: 12.345, labRate: 6.784 });
  });

  describe('sections the summary sheet multiplies', () => {
    const road = form('ถนน', [
      [4, 'ถนน คสล.'],
      ['', '***คิดราคาต่อพื้นที่ 1 ตารางเมตร'],
      ['', 'ทราย', 0.1, 'ลบ.ม.', 489.07, 48.907, 100, 10, 58.907],
      ['', 'คอนกรีต', 0.2, 'ลบ.ม.', 2377, 475.4, 300, 60, 535.4],
    ]);
    const furniture = form('อาคาร', [
      [1, 'งานโครงสร้าง'],
      ['', 'เสาเข็ม', 10, 'ต้น', 1000, 10000, '', '', 10000],
      [6, 'งานครุภัณฑ์'],
      [6.1, 'งานครุภัณฑ์ทั่วไป'],
      ['', 'ตู้', 4, 'ชุด', 500, 2000, '', '', 2000],
    ]);
    const perM2 = 594.3;
    const summaryOf = (total: number, factor = 0.93) =>
      sheet('สรุปราคา', [
        [4, 'ถนน คสล.', 'ราคา', perM2, 'บาท/ตร.ม.'],
        ['', '', 'รวม', 2571, 'ตร.ม.', perM2 * 2571],
        [6, 'งานครุภัณฑ์', 2000, factor, 2000 * factor],
        ['', 'รวมทั้งสิ้น', '', '', '', total],
      ]);
    const total = perM2 * 2571 + 10000 + 1860;

    test('quantities of a section priced per unit, and prices of a reduced one, follow the summary', () => {
      const r = parseBoqWorkbook([summaryOf(total), road, furniture]);
      expect(satang(r.lines)).toBe(total.toFixed(2));
      const line = (name: string) => r.lines.find((l) => l.description === name)!;
      expect(line('คอนกรีต')).toMatchObject({ qty: 514.2, qtyPerUnit: 0.2 });
      expect(line('ตู้')).toMatchObject({ qty: 4, matRate: 465 });
      expect(line('เสาเข็ม')).toMatchObject({ qty: 10, matRate: 1000 });
      expect(line('***คิดราคาต่อพื้นที่ 1 ตารางเมตร').note).toContain('× 2,571');
      expect(line('งานครุภัณฑ์').note).toContain('× 0.93');
      expect(r.sheets.flatMap((s) => s.scaledSections)).toHaveLength(2);
    });

    test('nothing is multiplied unless the whole import then matches the total of the file', () => {
      const r = parseBoqWorkbook([summaryOf(total + 5000), road, furniture]);
      expect(r.lines.find((l) => l.description === 'คอนกรีต')).toMatchObject({ qty: 0.2 });
      expect(r.sheets.flatMap((s) => s.scaledSections)).toEqual([]);
    });

    test('a markup such as Factor F is not taken for cost', () => {
      const r = parseBoqWorkbook([summaryOf(perM2 * 2571 + 10000 + 2400, 1.2), road, furniture]);
      expect(r.lines.find((l) => l.description === 'ตู้')).toMatchObject({ matRate: 500 });
    });
  });

  describe('work that is only on the summary sheet', () => {
    const building = form('อาคาร', [['', 'คอนกรีต', 2, 'ลบ.ม.', 100, 200, 50, 100, 300]]);
    const road = form('ถนน', [['', 'ผิวถนน', 1, 'ตร.ม.', 70, 70, 30, 30, 100]]);
    const summaryOf = (rows: Raw[][]) => sheet('งบประมาณรวม', [['ลำดับ', 'รายละเอียด', 'งบประมาณ', 'ค่าของ', 'ค่าแรง'], ...rows]);

    test('comes in as a lump sum under its own heading, so the total matches', () => {
      const r = parseBoqWorkbook([summaryOf([[1, 'อาคาร', 300, 200, 100], [2, 'ถนน คสล', 100, 70, 30], [3, 'ครุภัณฑ์', 60, 50, 10], ['', '', 460, 320, 140]]), building, road]);
      expect(satang(r.lines)).toBe('460.00');
      expect(r.lines.slice(-2)).toMatchObject([
        { isCategory: true, description: 'ครุภัณฑ์' },
        { isCategory: false, description: 'ครุภัณฑ์', qty: 1, unit: 'งาน', matRate: 50, labRate: 10 },
      ]);
      expect(r.sheets.map((s) => s.name)).toEqual(['อาคาร', 'ถนน', 'งบประมาณรวม (มีแต่ยอดในหน้าสรุป)']);
    });

    test('is not guessed at when a table simply differs from its summary row', () => {
      // ถนน is 100 in its table and 130 here: adding the row would count the road twice
      const r = parseBoqWorkbook([summaryOf([[1, 'อาคาร', 300], [2, 'ถนน คสล', 130], ['', '', 430]]), building, road]);
      expect(r.sheets).toHaveLength(2);
    });

    test('is not guessed at when the summary does not add up to its total', () => {
      const r = parseBoqWorkbook([summaryOf([[1, 'อาคาร', 300], [2, 'ถนน คสล', 100], [3, 'ครุภัณฑ์', 60], ['', 'รวม', 500]]), building, road]);
      expect(r.sheets).toHaveLength(2);
    });
  });

  test('rows hidden in Excel are left out and counted', () => {
    const hidden = { ...form('ปร.4', [[1.1, 'งานเก่า', 1, 'งาน', 900, 900], [1.2, 'งานจริง', 2, 'จุด', 100, 200]]), hiddenRows: [6] };
    const r = parseBoqWorkbook([hidden]);
    expect(r.lines.map((l) => l.description)).toEqual(['งานจริง']);
    expect(r.sheets[0]).toMatchObject({ hiddenItems: 1, fileAmount: 200 });
  });

  test('an amount with no rate per unit gets its rate from the amount, in its own column', () => {
    const r = parseBoqWorkbook([
      form('ปร.4', [
        ['', 'ตู้ไฟฟ้า', 1, 'ชุด', 1000, 1000, 100, 100, 1100],
        ['', '- Accessories', 2, 'lot', 0, 500, 0, 50, 550],
        ['', 'กรง', 384, 'ชุด', 2300, 883200, '', 77943.6, 961143.6],
        ['', 'ค่ารื้อถอน', 1, 'งาน', '', '', '', '', 5000],
        ['', 'รวมงานไฟฟ้า', '', '', '', '', '', '', 967793.6],
      ]),
    ]);
    expect(r.lines.slice(1)).toMatchObject([
      { matRate: 250, labRate: 25 },
      { matRate: 2300, labRate: 202.978125 },
      { labRate: 5000 },
    ]);
    expect(total(r.lines)).toBeCloseTo(967793.6, 2);
    expect(r.amountMismatches).toEqual([]);
    expect(r.sheets[0]!.lumpSumRows).toEqual(['ปร.4 แถว 8', 'ปร.4 แถว 9', 'ปร.4 แถว 10']);
  });

  test('a summary line that repeats the total of a section below is not counted as money', () => {
    const r = parseBoqWorkbook([
      form('ปร.4', [
        ['', 'สรุปงานทั้งหมด', 1, 'งาน', '', '', '', '', 800],
        [1.1, 'งานพื้น', 1, 'งาน', 0, 300, 0, 0, 300],
        [1.2, 'งานผนัง', 1, 'งาน', 0, 500, 0, 0, 500],
        ['', 'รวมงานปรับปรุง', '', '', '', '', '', '', 800],
        [1.1, 'งานพื้น'],
        ['', 'กระเบื้อง', 3, 'ตร.ม.', 100, 300, 0, 0, 300],
        ['', 'รวมงานพื้น', '', '', '', '', '', '', 300],
        [1.2, 'งานผนัง'],
        ['', 'ก่ออิฐ', 5, 'ตร.ม.', 100, 500, 0, 0, 500],
        ['', 'รวมงานผนัง', '', '', '', '', '', '', 500],
      ]),
    ]);
    expect(total(r.lines)).toBe(800);
    expect(r.unpricedItems).toBe(0);
    expect(r.amountMismatches).toEqual([]);
  });

  test('the only lump sum of a section is an item, though it equals the total right below it', () => {
    const r = parseBoqWorkbook([form('ปร.4', [[1, 'งานรื้อถอน'], ['', 'ค่ารื้อถอน', 1, 'งาน', '', '', '', '', 5000], ['', 'รวมงานรื้อถอน', '', '', '', '', '', '', 5000]])]);
    expect(total(r.lines)).toBe(5000);
  });

  test('a section priced per unit is multiplied by the quantity of its total row', () => {
    const r = parseBoqWorkbook([
      form('ปร.4', [
        ['', 'ทราย', 0.5, 'ลบ.ม.', 100, 50, 0, 0, 50],
        ['', 'เหล็ก', 2, 'กก.', 20, 40, 5, 10, 50],
        ['', 'รวมงานรางระบายน้ำ', 13, 'เมตร', 0, 1170, 0, 130, 1300],
      ]),
    ]);
    expect(r.lines.map((l) => l.qty)).toEqual([6.5, 26]);
    expect(total(r.lines)).toBe(1300);
    expect(r.amountMismatches).toEqual([]);
  });

  test('a priced row with no name still counts', () => {
    expect(parseBoqWorkbook([form('ปร.4', [['', ' ', 8, 'ชุด', 0, 0, 147, 1176, 1176]])]).lines).toMatchObject([{ description: '(ไม่มีชื่อรายการ แถว 7)', qty: 8, labRate: 147 }]);
  });

  test('a copy of another sheet is offered but not used, and buildings with their own amounts are kept', () => {
    const rows = (qty: number): Raw[][] => ['ก', 'ข', 'ค', 'ง', 'จ'].map((n) => ['', n, qty, 'ชุด', 10, qty * 10, 0, 0, qty * 10]);
    const r = parseBoqWorkbook([form('อาคาร A', rows(2)), form('อาคาร B', rows(3)), form('ซื้อของ', rows(2))]);
    expect(r.sheets.map((s) => [s.name, s.repeats])).toEqual([['อาคาร A', null], ['อาคาร B', null], ['ซื้อของ', 'อาคาร A']]);
    expect(r.usedSheets.map((s) => s.name)).toEqual(['อาคาร A', 'อาคาร B']);
    expect(total(r.lines)).toBe(250);
  });

  test('finds the grand total on the summary sheet, labelled or not', () => {
    const items = form('ปร.4', [['', 'ก', 1, 'งาน', 100, 100, 0, 0, 100]]);
    expect(parseBoqWorkbook([sheet('ปร.6', [['ลำดับ', 'รายการ'], [1, 'อาคาร', 100], ['', 'รวมค่าก่อสร้าง', 900]]), items]).statedTotal).toEqual({ amount: 900, where: 'ปร.6 แถว 3' });
    expect(parseBoqWorkbook([sheet('สรุป', [[1, 'อาคาร', 100], ['', '', 700, 600]]), items]).statedTotal).toEqual({ amount: 700, where: 'สรุป แถว 2' });
    expect(parseBoqWorkbook([items]).statedTotal).toBeNull();
  });
});

describe('the details above the table', () => {
  test('reads the project, owner, site and date, with the Buddhist year', () => {
    expect(parseBoqWorkbook([form('ปร.4', [])]).meta).toEqual({
      projectName: 'อาคารตัวอย่าง',
      owner: 'เทศบาลตัวอย่าง',
      location: 'ตำบลตัวอย่าง จังหวัดตัวอย่าง',
      estimateDate: '2025-12-18',
    });
  });

  test('the first sheet that says wins', () => {
    const later = sheet('ปร.4 อื่น', [['', 'เจ้าของ', 'เจ้าของอื่น'], ...FORM_HEADING]);
    expect(parseBoqWorkbook([form('ปร.4', []), later]).meta.owner).toBe('เทศบาลตัวอย่าง');
  });
});

describe('a price summary form', () => {
  // Made-up figures in the layout of the form: small tables first, unit before quantity, one price per line
  const summaryForm = (rows: Raw[][]) =>
    sheet('แบบสรุป', [
      ['แบบสรุปราคากลาง'],
      ['โครงการก่อสร้างอาคารตัวอย่าง'],
      ['ตาราง : สรุปราคากลาง'],
      ['ลำดับ', 'รายการ', 'หน่วย', 'ค่างานต้นทุน (บาท)', 'Factor F / Vat', 'ราคากลาง (บาท)'],
      [1, 'อาคารตัวอย่าง', 'บาท', 1000, 1.2, 1200],
      ['ลำดับ', 'รายการ', 'หน่วย', 'ราคาที่เสนอ'],
      [1, 'ราคาตามคำเสนอ', 'บาท', 1100],
      ...Array.from({ length: 12 }, (): Raw[] => []),
      ['ลำดับ', 'รายการ', 'หน่วย', 'ปริมาณ', 'ราคากลางงานก่อสร้าง (บาท)', '', '', 'ราคาที่ปรับลดตามคำเสนอ (บาท)'],
      ['', '', '', '', 'ค่างานต้นทุน', 'Factor F / Vat', 'ราคากลาง', 'ราคาที่ปรับลด', 'ราคาต่อหน่วย'],
      ...rows,
    ]);

  test('finds the item table below the smaller ones and takes the columns by their headings', () => {
    const r = parseBoqWorkbook([summaryForm([[1, 'งานโครงสร้าง'], [1.1, 'เจาะสำรวจ', 'จุด', 2, 100, 1.2, 240, 220, 110]])]);
    expect(r.usedSheets).toEqual([{ name: 'แบบสรุป', categories: 1, items: 1 }]);
    expect(r.lines[1]).toMatchObject({ no: '1.1', description: 'เจาะสำรวจ', qty: 2, unit: 'จุด', matRate: 100, labRate: '' });
  });

  test('works the cost per unit back from the price, because the cost column may hold the whole amount', () => {
    const r = parseBoqWorkbook([summaryForm([['', 'เบรกเกอร์', 'ชุด', 5, 24500, 1.2, 29400, 27000, 5400]])]);
    expect(r.lines[0]).toMatchObject({ qty: 5, matRate: 4900 });
    expect(r.amountMismatches).toEqual([]);
  });

  test('offers the same lines at the winning price', () => {
    const r = parseBoqWorkbook([summaryForm([[1, 'งานโครงสร้าง'], ['', 'เจาะสำรวจ', 'จุด', 2, 100, 1.2, 240, 220, 110.256]])]);
    expect(r.offerLines?.map((l) => [l.description, l.matRate])).toEqual([['งานโครงสร้าง', ''], ['เจาะสำรวจ', 110.256]]);
    expect(r.lines[1]).toMatchObject({ matRate: 100 });
  });

  test('a line named as labour goes in the labour column, at either price', () => {
    const r = parseBoqWorkbook([summaryForm([['', '- ค่าแรงแบบหล่อ', 'ตร.ม.', 10, 100, 1.2, 1200, 1100, 110]])]);
    expect(r.lines[0]).toMatchObject({ matRate: '', labRate: 100 });
    expect(r.offerLines![0]).toMatchObject({ matRate: '', labRate: 110 });
  });

  test('headings become categories, sub-headings stay as text, and the grand total is not a line', () => {
    const r = parseBoqWorkbook([
      summaryForm([
        [1, 'งานโครงสร้าง'],
        [1.7, 'คอนกรีต', '', '', 0, '', 0, 0],
        ['', 'LP1', '', '', '', '', 0],
        ['', 'งานครุภัณฑ์', '', '', '', '', 0],
        ['', 'ค่าใช้จ่ายพิเศษ', '', '', '', '', 0],
        [1, 'ค่าเครน', 'งาน', 1, 100, 1, 100, 100, 100],
        ['', '', '', '', 'วงเงินรวม', 0, 300, 300],
      ]),
    ]);
    expect(r.lines.map((l) => [l.isCategory, l.description])).toEqual([
      [true, 'งานโครงสร้าง'],
      [false, 'คอนกรีต'],
      [false, 'LP1'],
      [true, 'งานครุภัณฑ์'],
      [true, 'ค่าใช้จ่ายพิเศษ'],
      [false, 'ค่าเครน'],
    ]);
  });

  test('a price of zero in the file is counted as unpriced', () => {
    expect(parseBoqWorkbook([summaryForm([['', 'มิเตอร์', 'ชุด', 1, 0, 1.2, 0, 0, 0]])]).unpricedItems).toBe(1);
  });

  test('the project is read from its own line above the table', () => {
    expect(parseBoqWorkbook([summaryForm([])]).meta.projectName).toBe('โครงการก่อสร้างอาคารตัวอย่าง');
  });

  test('a form with material and labour wins over a summary of the same work', () => {
    const quantities = form('ปร.4', [[1.1, 'เจาะสำรวจ', 2, 'จุด', 100, 200, 50, 100, 300]]);
    const r = parseBoqWorkbook([summaryForm([['', 'เจาะสำรวจ', 'จุด', 2, 100, 1.2, 240, 220, 110]]), quantities]);
    expect(r.usedSheets.map((s) => s.name)).toEqual(['ปร.4']);
    expect(r.skippedSheets).toEqual(['แบบสรุป']);
    expect(r.offerLines).toBeNull();
  });

  test('other forms offer no second price', () => {
    expect(parseBoqWorkbook([form('ปร.4', [[1.1, 'เจาะสำรวจ', 2, 'จุด', 100, 200, 50, 100, 300]])]).offerLines).toBeNull();
  });
});

describe('the template the system itself gives out', () => {
  test('still imports', () => {
    const r = parseBoqWorkbook([
      sheet('Sheet1', [
        ['ลำดับ', 'รายการ', 'จำนวน', 'หน่วย', 'ราคาต่อหน่วยวัสดุ', 'ราคาต่อหน่วยค่าแรง', 'หมายเหตุ'],
        ['1', 'หมวดงานที่ 1 งานโครงสร้าง'],
        ['1.1', 'คอนกรีตผสมเสร็จ 240 ksc', 10, 'ลบ.ม.', 2200, 350],
        ['1.2', 'เหล็กเสริม DB12', '1,500', 'กก.', 28, 6, 'รวมค่าดัด'],
      ]),
    ]);
    expect(r.lines).toEqual([
      { isCategory: true, isBold: true, no: '1', description: 'หมวดงานที่ 1 งานโครงสร้าง', qty: '', unit: '', matRate: '', labRate: '', note: '' },
      { isCategory: false, isBold: false, no: '1.1', description: 'คอนกรีตผสมเสร็จ 240 ksc', qty: 10, unit: 'ลบ.ม.', matRate: 2200, labRate: 350, note: '' },
      { isCategory: false, isBold: false, no: '1.2', description: 'เหล็กเสริม DB12', qty: 1500, unit: 'กก.', matRate: 28, labRate: 6, note: 'รวมค่าดัด' },
    ]);
  });
});
