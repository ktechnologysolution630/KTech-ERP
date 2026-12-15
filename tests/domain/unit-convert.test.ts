import { describe, expect, it } from 'vitest';
import { computeBoqLine } from '@/domain/boq';
import { convertRow, convertRowExact, estimateBricksPerM2, estimateCementBags, estimateSteelWeight } from '@/domain/unit-convert';
import { D } from '@/domain/money';
import { itemNameKey } from '@/domain/unit-match';

describe('unit conversion', () => {
  it('estimates standard steel weights', () => {
    // 100×50×2.3 box ≈ 5.25 kg/m
    expect(estimateSteelWeight('- เหล็กกล่อง 100x50x2.3 มม.')?.kgPerUnit).toBeCloseTo(31.5, 0);
    // H 150×150×7×10: table 31.5 kg/m
    expect(estimateSteelWeight('- เหล็ก H 150x150x7x10 มม.')?.kgPerUnit).toBeCloseTo(189, -1);
    expect(estimateSteelWeight('- PLATE 9 มม. Thk.')).toMatchObject({ unit: 'แผ่น' });
    expect(estimateSteelWeight('- SD 40 Dia 12 มม.')?.kgPerUnit).toBeCloseTo(8.89, 1);
    expect(estimateSteelWeight('ทาสีกันสนิม')).toBeNull();
  });

  it('keeps the money of a converted row', () => {
    const row = { qty: 1600, unit: 'กก.', matRate: 25.52, labRate: 14 };
    const out = convertRow(row, 'เส้น', 32);
    expect(out).toEqual({ qty: 50, unit: 'เส้น', matRate: 816.64, labRate: 448 });
    expect(out.qty * out.matRate).toBeCloseTo(1600 * 25.52, 2);
  });

  it('ignores list markers when matching item names', () => {
    expect(itemNameKey('- เหล็กกล่อง 100x50x2.3 มม.')).toBe(itemNameKey('เหล็กกล่อง 100x50x2.3 มม.'));
  });

  const amounts = (r: { qty: number | ''; matRate: number | ''; labRate: number | '' }) => {
    const a = computeBoqLine({ isCategory: false, qty: r.qty, materialRate: r.matRate, laborRate: r.labRate });
    return [a.material.toFixed(2), a.labor.toFixed(2)];
  };

  it('estimates bricks per ตร.ม. and cement bags', () => {
    expect(estimateBricksPerM2('ผนังก่ออิฐมวลเบา หนา 7.5 ซม. ฉาบปูนเรียบ')?.newPerOld).toBe(8.33);
    expect(estimateBricksPerM2('ผนังก่ออิฐมอญครึ่งแผ่น')?.newPerOld).toBe(138);
    expect(estimateBricksPerM2('ก่อคอนกรีตบล็อก 7x19x39 ซม.')?.newPerOld).toBe(12.5);
    expect(estimateBricksPerM2('งานทาสีภายใน')).toBeNull();
    expect(estimateCementBags('ปูนซีเมนต์ปอร์ตแลนด์', 'กก.', true, false)?.newPerOld).toBe(0.02);
    expect(estimateCementBags('งานฉาบปูนเรียบ', 'ตร.ม.', false, false)).toMatchObject({ unit: 'ถุง', newPerOld: null, askPerNew: true });
  });

  it('fills in ตร.ม. per bag for cement work by area, and leaves out boards and paint', () => {
    // Plaster 1.5 cm ≈ 27 kg/ตร.ม. → 50 kg bag ≈ 1.85 ตร.ม.
    expect(estimateCementBags('- ผนังฉาบปูนเรียบ', 'ตร.ม.', false, false)?.perNew).toBe(1.85);
    expect(estimateCementBags('- ฉาบปูนโครงสร้าง', 'ตร.ม.', false, false)?.perNew).toBe(1.85);
    expect(estimateCementBags('ฉาบปูนผนังอิฐมวลเบา', 'ตร.ม', false, false)?.perNew).toBe(2.78);
    // Floor topping 2.5 cm ≈ 45 kg/ตร.ม.
    expect(estimateCementBags('- พื้น ค.ส.ล. ผิวซีเมนต์ขัดมันเรียบ', 'ตร.ม.', false, false)?.perNew).toBe(1.11);
    // A written thickness wins: 2 cm ≈ 36 kg
    expect(estimateCementBags('ฉาบปูน หนา 20 มม.', 'ตร.ม.', false, false)?.perNew).toBe(1.39);
    expect(estimateBricksPerM2('ฉาบปูนผนังอิฐมวลเบา')).toBeNull();
    // Unknown work by area: the person fills it in
    expect(estimateCementBags('งานปูนอื่น ๆ', 'ตร.ม.', false, false)?.perNew).toBeUndefined();
    expect(estimateCementBags('- กรุไม้สังเคราะห์ไฟเบอร์ซีเมนต์ ขนาด 8" หนา 8 มม.', 'ตร.ม.', false, false)).toBeNull();
    expect(estimateCementBags('- ทาสีซิดดิ้งไม้ไฟเบอร์ซีเมนต์ ภายนอก', 'ตร.ม.', false, false)).toBeNull();
  });

  it('converts the screenshot rows ตร.ม. → ถุง without moving a satang', () => {
    const cases = [
      { qty: 2892.19, unit: 'ตร.ม.', matRate: 98, labRate: 70, perBag: 1.85 },
      { qty: 3245.25, unit: 'ตร.ม.', matRate: 101, labRate: 80, perBag: 1.85 },
      { qty: 3294.21, unit: 'ตร.ม.', matRate: 106, labRate: 70, perBag: 1.11 },
    ];
    for (const { perBag, ...row } of cases) {
      const out = convertRowExact(row, 'ถุง', D(1).div(perBag));
      expect(out).not.toBeNull();
      const before = D(row.qty).mul(row.matRate).toDecimalPlaces(2).plus(D(row.qty).mul(row.labRate).toDecimalPlaces(2));
      const after = D(out!.qty).mul(out!.matRate).toDecimalPlaces(2).plus(D(out!.qty).mul(out!.labRate).toDecimalPlaces(2));
      expect(after.toFixed(2)).toBe(before.toFixed(2));
    }
  });

  it('converts bricks ตร.ม. → ก้อน and cement กก. → ถุง without moving a satang', () => {
    const cases = [
      { qty: 245.5, unit: 'ตร.ม.', matRate: 285.5, labRate: 120, factor: 8.33 },
      { qty: 1234.75, unit: 'ตร.ม.', matRate: 410.25, labRate: 175.5, factor: 138 },
      { qty: 87.3, unit: 'ตร.ม.', matRate: 199, labRate: '' as const, factor: 12.5 },
      { qty: 3150, unit: 'กก.', matRate: 3.37, labRate: '' as const, factor: 0.02 },
    ];
    for (const { factor, ...row } of cases) {
      const out = convertRowExact(row, 'ก้อน', factor);
      expect(out).not.toBeNull();
      expect(amounts(out!)).toEqual(amounts(row));
      expect(Math.abs(Number(out!.qty) - Number(row.qty) * factor)).toBeLessThanOrEqual(1);
      expect(out!.unit).toBe('ก้อน');
    }
  });

  it('never changes money on random rows', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 300; i++) {
      const row = {
        qty: Math.round(rnd() * 300000) / 100,
        unit: 'ตร.ม.',
        matRate: Math.round(rnd() * 90000) / 100,
        labRate: rnd() < 0.5 ? ('' as const) : Math.round(rnd() * 30000) / 100,
      };
      const factor = [8.33, 12.5, 138, 0.02][i % 4];
      const out = convertRowExact(row, 'ก้อน', factor);
      if (out) expect(amounts(out)).toEqual(amounts(row));
    }
  });
});
