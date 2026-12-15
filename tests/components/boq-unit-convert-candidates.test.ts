import { describe, expect, it } from 'vitest';
import { convertCandidates } from '@/components/boq-unit-convert-dialog';
import { itemNameKey } from '@/domain/unit-match';
import type { BoqRow } from '@/components/boq-line-grid';

let n = 0;
const row = (description: string, qty: number, unit: string): BoqRow => ({
  id: `r${++n}`,
  no: '',
  description,
  qty,
  unit,
  matRate: 100,
  labRate: 50,
  note: '',
});

describe('แปลงหน่วย fills in a rate for every row it finds', () => {
  it('rebar written SR 24 Ø 6 / SD 40 Ø 12 is converted to เส้น', () => {
    const plans = convertCandidates(
      [row('- งานเหล็ก SR 24 Ø 6 มม.', 1931, 'กก.'), row('- งานเหล็ก SD 40 Ø 12 มม.', 3879.5, 'กก.'), row('- เหล็ก SD 40 Ø 16 มม.', 8456, 'กก.')],
      null,
    );
    expect(plans.map((p) => [p.toUnit, p.on, Number(p.ratio).toFixed(2)])).toEqual([
      ['เส้น', true, '2.22'],
      ['เส้น', true, '8.89'],
      ['เส้น', true, '15.80'],
    ]);
  });

  it('cement rows by area and by length, slabs and ridge caps', () => {
    const plans = convertCandidates(
      [
        row('- ผนังปูนสลัด', 11, 'M2'),
        row('- บัวปูนปั้น ขนาด 0.15 x 0.10 ม.', 20, 'ม.'),
        row('- บัวปูนปั้น ขนาด 0.10 x 0.10 ม.', 9.6, 'ม.'),
        row('- แผ่นซีเมนต์ทางเท้า ขนาด 40 x 40 x 3.5 CM.', 471, 'ตร.ม.'),
        row('- ราง คสล. ผิวซีเมนต์ขัดมัน', 480, 'ม.'),
        row('- ครอบสันหลังคา', 22, 'ม.'),
        row('- งานปูนอื่น ๆ', 10, 'ตร.ม.'),
      ],
      null,
    );
    const got = plans.map((p) => [p.toUnit, p.ratio, p.on]);
    expect(got).toEqual([
      ['ถุง', '2.78', true],
      ['ถุง', '1.85', true],
      ['ถุง', '2.78', true],
      ['แผ่น', '6.25', true],
      ['ถุง', '3.09', true],
      ['แผ่น', '3', true],
      // Kind of work unknown: filled in as a general guess, left for the person to tick
      ['ถุง', '1.85', false],
    ]);
    for (const p of plans) expect(p.basis).not.toBe('');
  });

  it('rows already converted to bags or pieces get the rate back to the register unit', () => {
    const rows = [row('- ผนังฉาบปูนเรียบ', 603.892, 'ถุง'), row('- ครอบสันหลังคา', 22, 'แผ่น')];
    const ref = { units: ['ตร.ม.', 'เมตร', 'ถุง', 'แผ่น'], itemUnits: { [itemNameKey('- ผนังฉาบปูนเรียบ')]: 'ตร.ม.', [itemNameKey('- ครอบสันหลังคา')]: 'เมตร' } };
    const plans = convertCandidates(rows, ref);
    expect(plans.map((p) => [p.toUnit, Number(p.ratio).toFixed(4), p.on])).toEqual([
      ['ตร.ม.', '0.5405', false],
      ['เมตร', '3.0000', false],
    ]);
  });
});
