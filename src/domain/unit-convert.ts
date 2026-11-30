/**
 * Converting a BOQ row to another unit (กก. → เส้น) while keeping its money the same:
 * quantity is divided by how many old units make one new unit, unit rates are multiplied by it.
 */
import { D, Decimal, round2 } from '@/domain/money';

/** Density of steel, kg per m per mm² of section */
const STEEL_KG_PER_M_PER_MM2 = 0.00785;
/** Thai stock lengths: sections and rebar */
const SECTION_BAR_M = 6;
const REBAR_BAR_M = 10;
/** 4 ft × 8 ft plate, m² */
const PLATE_SHEET_M2 = 1.2192 * 2.4384;

export interface WeightEstimate {
  /** Unit one piece is counted in */
  unit: string;
  /** kg in one piece */
  kgPerUnit: number;
  /** How it was worked out, for the person to check */
  basis: string;
}

const num = (s: string) => Number(s.replace(',', '.'));
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Standard weight of one piece of the steel a BOQ row names, or null when the row is not a known shape.
 * Box/pipe a×b×t, H/I/wide-flange a×b×t1×t2 and rebar per 6 m / 10 m bar; plate t mm per 4×8 ft sheet.
 */
export function estimateSteelWeight(description: string): WeightEstimate | null {
  const d = description.toLowerCase().replace(/\s+/g, ' ');
  const dims = (re: RegExp) => d.match(re)?.slice(1).map(num);
  const x = '\\s*[x×*]\\s*';
  const n = '(\\d+(?:[.,]\\d+)?)';

  if (/กล่อง|box|แป๊บ|rhs|shs/.test(d)) {
    const m = dims(new RegExp(`${n}${x}${n}${x}${n}`));
    if (m) {
      const [a, b, t] = m;
      const area = 2 * t * (a + b) - 4 * t * t;
      const kg = r3(area * STEEL_KG_PER_M_PER_MM2 * SECTION_BAR_M);
      return { unit: 'เส้น', kgPerUnit: kg, basis: `กล่อง ${a}×${b}×${t} มม. ยาว ${SECTION_BAR_M} ม.` };
    }
  }
  if (/(^|[^a-z])(h|i|wf)[ -]?(beam)?\s*\d|ไวด์แฟลนจ์|เหล็ก\s*h|เหล็ก\s*i/.test(d)) {
    const m = dims(new RegExp(`${n}${x}${n}${x}${n}${x}${n}`));
    if (m) {
      const [a, b, t1, t2] = m;
      // Rolled sections have root fillets (r ≈ 1.1 × flange): adds about 3% to the plain-plate area
      const r = 1.1 * t2;
      const area = 2 * b * t2 + (a - 2 * t2) * t1 + (4 - Math.PI) * r * r;
      const kg = r3(area * STEEL_KG_PER_M_PER_MM2 * SECTION_BAR_M);
      return { unit: 'เส้น', kgPerUnit: kg, basis: `H ${a}×${b}×${t1}×${t2} มม. ยาว ${SECTION_BAR_M} ม.` };
    }
  }
  if (/plate|เพลท|แผ่นเหล็ก|เหล็กแผ่น/.test(d)) {
    const m = dims(new RegExp(`${n}\\s*(?:มม|mm)`));
    if (m) {
      const [t] = m;
      const kg = r3(t * 7.85 * PLATE_SHEET_M2);
      return { unit: 'แผ่น', kgPerUnit: kg, basis: `หนา ${t} มม. แผ่น 4×8 ฟุต` };
    }
  }
  const bar = d.match(/(?:db|rb|sd\s*\d*|sr\s*\d*|dia\.?|ø|⌀)\s*(\d+(?:\.\d+)?)/);
  if (bar && /db|rb|sd|sr|dia|ø|⌀|เหล็กเส้น|ข้ออ้อย|เส้นกลม/.test(d)) {
    const dia = num(bar[1]);
    // SD/SR 40 is a grade: take the size after "dia" when both are written
    const size = d.match(/dia\.?\s*(\d+(?:\.\d+)?)/) ? num(d.match(/dia\.?\s*(\d+(?:\.\d+)?)/)![1]) : dia;
    if (size >= 6 && size <= 40) {
      const kg = r3(((size * size) / 162) * REBAR_BAR_M);
      return { unit: 'เส้น', kgPerUnit: kg, basis: `เหล็กเส้น ⌀${size} มม. ยาว ${REBAR_BAR_M} ม.` };
    }
  }
  return null;
}

export interface ConvertibleRow {
  qty: number | '';
  unit: string;
  matRate: number | '';
  labRate: number | '';
}

/** Rates keep 6 decimals (boq_lines.material_rate), quantities 3 */
const RATE_PLACES = 6;
/**
 * How far the new quantity may move from the exact conversion to land the money on the satang, in
 * thousandths: 1 new unit, or 5 on a row of more than 10,000 (a few ก้อน in a hundred thousand).
 */
const qtyNudgeLimit = (qty: Decimal) => (qty.gt(10_000) ? 5000 : 1000);

const amountOf = (qty: Decimal, rate: number | '') => round2(qty.times(rate === '' ? 0 : rate));

/**
 * A rate (6 decimals) that makes `qty × rate` round to `amount`, or null when none does.
 * Each 0.000001 of rate moves the amount by qty × 0.000001, so below 10,000 units one always exists.
 */
function rateFor(qty: Decimal, amount: Decimal): Decimal | null {
  const step = D(10).pow(-RATE_PLACES);
  const near = amount.div(qty).toDecimalPlaces(RATE_PLACES);
  for (const r of [near, near.minus(step), near.plus(step)]) {
    if (r.gte(0) && round2(qty.times(r)).eq(amount)) return r;
  }
  return null;
}

/**
 * The row counted in `toUnit`, where one old unit makes `newPerOld` new units (1 ตร.ม. = 8.33 ก้อน;
 * 1 กก. = 1/32 เส้น). Quantity × newPerOld, rates ÷ newPerOld, and each of the material and labour
 * amounts stays exactly as it was: when the plain conversion would move them by a satang, the
 * quantity is nudged by thousandths (at most one new unit, five on rows over 10,000) until both land. Null when no quantity
 * that close keeps the money exact; the row is then left as it is.
 */
export function convertRowExact<R extends ConvertibleRow>(row: R, toUnit: string, newPerOld: Decimal.Value): R | null {
  const factor = D(newPerOld);
  if (!(factor.gt(0) && factor.isFinite())) return null;
  const scaled = (v: number | '') => (v === '' ? '' : D(v).div(factor).toDecimalPlaces(RATE_PLACES).toNumber());
  if (row.qty === '' || D(row.qty).lte(0)) {
    // No quantity, no money to keep: just move the rates to the new unit
    return { ...row, unit: toUnit, matRate: scaled(row.matRate), labRate: scaled(row.labRate) };
  }
  const oldQty = D(row.qty);
  const material = amountOf(oldQty, row.matRate);
  const labor = amountOf(oldQty, row.labRate);
  const target = oldQty.times(factor).toDecimalPlaces(3);
  const fit = (rate: number | '', amount: Decimal, qty: Decimal): number | '' | null => {
    if (rate === '') return amount.isZero() ? '' : null;
    if (amount.isZero()) {
      const r = scaled(rate);
      return amountOf(qty, r).isZero() ? r : null;
    }
    return rateFor(qty, amount)?.toNumber() ?? null;
  };
  const limit = qtyNudgeLimit(target);
  for (let k = 0; k <= limit; k++) {
    for (const s of k === 0 ? [0] : [k, -k]) {
      const qty = target.plus(D(s).div(1000));
      if (qty.lte(0)) continue;
      const matRate = fit(row.matRate, material, qty);
      if (matRate === null) continue;
      const labRate = fit(row.labRate, labor, qty);
      if (labRate === null) continue;
      return { ...row, qty: qty.toNumber(), unit: toUnit, matRate, labRate };
    }
  }
  return null;
}

/**
 * The row counted in `toUnit`, where one `toUnit` holds `perUnit` of the old unit (1 เส้น = 32 กก.).
 * The money of the row stays exactly the same; the row is returned unchanged when that is not possible.
 */
export function convertRow<R extends ConvertibleRow>(row: R, toUnit: string, perUnit: number): R {
  if (!(perUnit > 0)) return row;
  return convertRowExact(row, toUnit, D(1).div(perUnit)) ?? row;
}

export interface CountEstimate {
  /** Unit the material is bought in */
  unit: string;
  /** New units in one old unit (ก้อน per ตร.ม.), or null when the person has to fill it in */
  newPerOld: number | null;
  /** When newPerOld is null: the person is asked for old units per new unit (ตร.ม. one ถุง covers) */
  askPerNew?: boolean;
  /** How it was worked out, for the person to check */
  basis: string;
}

const BRICK = /อิฐ|บล็อ[กค]|บล๊อ[กค]|block|มวลเบา|aac/i;
const CEMENT = /ปูน|ซีเมนต์|cement|mortar/i;
/** Thai cement and ready-mixed mortar come in 50 kg bags */
const CEMENT_BAG_KG = 50;

/** Face of a block in cm from "20x60", "7.5x20x60 ซม." or "75x200x600 มม.": the two largest sizes */
function blockFaceCm(d: string): [number, number] | null {
  const m = d.match(/(\d+(?:[.,]\d+)?)\s*[x×*]\s*(\d+(?:[.,]\d+)?)(?:\s*[x×*]\s*(\d+(?:[.,]\d+)?))?/);
  if (!m) return null;
  const sizes = m.slice(1).filter(Boolean).map(num);
  const mm = /มม|mm/.test(d) || Math.max(...sizes) > 100;
  const cm = sizes.map((v) => (mm ? v / 10 : v)).sort((a, b) => b - a);
  return cm[1] > 0 ? [cm[0], cm[1]] : null;
}

/**
 * Blocks in one ตร.ม. of wall for a BOQ row about bricks, or null when the row is not about bricks.
 * AAC (มวลเบา) uses its face size with thin joints; concrete blocks add a 1 cm joint (19×39 → 12.5);
 * clay bricks (อิฐมอญ) use the usual 138 per ตร.ม. for a half-brick wall, twice that for a full one.
 */
export function estimateBricksPerM2(description: string): CountEstimate | null {
  const d = description.toLowerCase().replace(/\s+/g, ' ');
  if (!BRICK.test(d)) return null;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const face = blockFaceCm(d);
  if (/มวลเบา|aac|q-?con|superblock|ซุปเปอร์บล็อก/.test(d)) {
    const [a, b] = face ?? [60, 20];
    return { unit: 'ก้อน', newPerOld: r2(10000 / (a * b)), basis: `อิฐมวลเบา ${b}×${a} ซม.` };
  }
  if (/มอญ|อิฐแดง|อิฐโปร่ง|clay/.test(d) || !/บล็อ|บล๊อ|block/.test(d)) {
    const full = /เต็มแผ่น/.test(d);
    return { unit: 'ก้อน', newPerOld: full ? 276 : 138, basis: `อิฐมอญ ก่อ${full ? 'เต็ม' : 'ครึ่ง'}แผ่น ${full ? 276 : 138} ก้อน/ตร.ม.` };
  }
  const [a, b] = face ?? [39, 19];
  return { unit: 'ก้อน', newPerOld: r2(10000 / ((a + 1) * (b + 1))), basis: `คอนกรีตบล็อก ${b}×${a} ซม. รวมแนวปูน 1 ซม.` };
}

/**
 * Bags for a BOQ row about cement or mortar: 50 kg a bag for rows counted by weight; for rows counted
 * by area or volume the coverage of a bag depends on the work, so the person fills it in.
 */
export function estimateCementBags(description: string, unit: string, isKg: boolean, isTon: boolean): CountEstimate | null {
  if (!CEMENT.test(description) || BRICK.test(description)) return null;
  if (isKg) return { unit: 'ถุง', newPerOld: 1 / CEMENT_BAG_KG, basis: `1 ถุง = ${CEMENT_BAG_KG} กก.` };
  if (isTon) return { unit: 'ถุง', newPerOld: 1000 / CEMENT_BAG_KG, basis: `1 ตัน = ${1000 / CEMENT_BAG_KG} ถุง (ถุงละ ${CEMENT_BAG_KG} กก.)` };
  return unit.trim() ? { unit: 'ถุง', newPerOld: null, askPerNew: true, basis: `ใส่ว่า 1 ถุง ใช้ได้กี่ ${unit.trim()}` } : null;
}
