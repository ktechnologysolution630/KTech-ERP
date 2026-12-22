import { computeBoqLine, type BoqRowInput } from './boq';
import type { ImportedBoqLine } from './boq-import';
import { D } from './money';
import { convertRowExact } from './unit-convert';
import { itemNameKey, sameUnit, unitKey } from './unit-match';

/** A row of the BOQ sheet being edited; `id` is what purchase requisitions and orders point at. */
export interface ReconcilableRow {
  id: string;
  isCategory?: boolean;
  isBold?: boolean;
  no: string;
  description: string;
  qty: number | '';
  unit: string;
  matRate: number | '';
  labRate: number | '';
  note: string;
}

export interface RowChange<R> {
  before: R;
  after: R;
}

export interface BoqReconcileResult<R> {
  /** The sheet after the update, in the order of the file */
  rows: R[];
  /** Rows whose money changed */
  repriced: RowChange<R>[];
  added: R[];
  removed: R[];
  /** Rows the file does not have, kept because a requisition, an order or a stock document uses them */
  keptInUse: R[];
}

type AmountOf = (r: AnyRow) => number;
type AnyRow = Pick<ReconcilableRow, 'isCategory' | 'qty' | 'matRate' | 'labRate'>;
const asInput = (r: AnyRow): BoqRowInput => ({ isCategory: !!r.isCategory, qty: r.qty, materialRate: r.matRate, laborRate: r.labRate });
export const rowAmount = (r: AnyRow): number => computeBoqLine(asInput(r)).total.toNumber();
const sameMoney = (a: AnyRow, b: AnyRow) => {
  const [x, y] = [computeBoqLine(asInput(a)), computeBoqLine(asInput(b))];
  return x.material.eq(y.material) && x.labor.eq(y.labor);
};

/** The import names a row without a name by its place in the file; the sheet may still hold it blank */
const nameKey = (description: string) => (/^\(ไม่มีชื่อรายการ/.test(description.trim()) ? '' : itemNameKey(description));

const SAME_NAME = 4;

/** How alike two rows of the same name are. The same name appears many times in a BOQ, so quantity and money tell them apart. */
function likeness(a: ReconcilableRow, b: ImportedBoqLine, amountOf: AmountOf): number {
  let score = SAME_NAME;
  if (!!a.isCategory === b.isCategory) score += 1;
  if (a.no.trim() === b.no.trim()) score += 1;
  if (a.qty !== '' && a.qty === b.qty && sameUnit(a.unit, b.unit)) score += 3;
  if (a.qty !== '' && b.qty !== '' && Math.abs(amountOf(a) - amountOf(b)) <= 1) score += 2;
  return score;
}

/**
 * Pairs rows in order, as the best common sequence of the two sheets. Result: for each row of the file, the index
 * of the sheet row it is, or -1.
 */
function alignInOrder(current: ReconcilableRow[], file: ImportedBoqLine[], amountOf: AmountOf): Int32Array {
  const n = current.length;
  const m = file.length;
  const currentKeys = current.map((r) => nameKey(r.description));
  const fileKeys = file.map((r) => nameKey(r.description));
  const width = m + 1;
  const best = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      let score = Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!);
      if (currentKeys[i] === fileKeys[j]) score = Math.max(score, best[(i + 1) * width + j + 1]! + likeness(current[i]!, file[j]!, amountOf));
      best[i * width + j] = score;
    }
  }
  const pairs = new Int32Array(m).fill(-1);
  for (let i = 0, j = 0; i < n && j < m; ) {
    const here = best[i * width + j]!;
    if (currentKeys[i] === fileKeys[j] && here === best[(i + 1) * width + j + 1]! + likeness(current[i]!, file[j]!, amountOf)) {
      pairs[j] = i;
      i++;
      j++;
    } else if (here === best[(i + 1) * width + j]!) i++;
    else j++;
  }
  return pairs;
}

/** Rows that moved to another place in the file: same name, taken in order from what is left. */
function pairMovedRows(pairs: Int32Array, current: ReconcilableRow[], file: ImportedBoqLine[], amountOf: AmountOf): void {
  const taken = new Set(pairs);
  const left = new Map<string, number[]>();
  current.forEach((r, i) => {
    const key = nameKey(r.description);
    if (taken.has(i) || !key) return;
    left.set(key, [...(left.get(key) ?? []), i]);
  });
  file.forEach((line, j) => {
    if (pairs[j] !== -1) return;
    const candidates = left.get(nameKey(line.description));
    if (!candidates?.length) return;
    const pick = candidates.reduce((a, b) => (likeness(current[b]!, line, amountOf) > likeness(current[a]!, line, amountOf) ? b : a));
    candidates.splice(candidates.indexOf(pick), 1);
    pairs[j] = pick;
  });
}

/**
 * How many of the row's own unit one unit of the file makes (1 กก. = 0.045 เส้น). A row saved before its section was
 * multiplied still has the quantity of one unit, so there the rates tell: they do not change with the quantity.
 */
function unitRatio(row: ReconcilableRow, line: ImportedBoqLine): number {
  if (line.qtyPerUnit) {
    const [mine, file] = (row.matRate || 0) >= (row.labRate || 0) ? [row.matRate, line.matRate] : [row.labRate, line.labRate];
    if (mine && file) return D(file).div(mine).toNumber();
    return D(row.qty || 0).div(line.qtyPerUnit).toNumber();
  }
  return D(row.qty || 0).div(line.qty || 1).toNumber();
}

/** The sheet row with the file's money. A unit the row was converted to (กก. → เส้น) stays. */
function updateRow<R extends ReconcilableRow>(row: R, line: ImportedBoqLine): R {
  const base = { ...row, isCategory: line.isCategory, isBold: line.isBold, no: line.no, note: row.note.trim() ? row.note : line.note };
  if (!row.description.trim()) base.description = line.description;
  if (line.isCategory || line.qty === '') return { ...base, qty: line.qty, unit: line.unit, matRate: line.matRate, labRate: line.labRate };
  const converted = unitKey(row.unit) !== '' && !sameUnit(row.unit, line.unit) && row.qty !== '' && row.qty > 0 && line.qty > 0;
  if (converted) {
    if (sameMoney(row, line)) return base;
    const kept = convertRowExact({ qty: line.qty, unit: line.unit, matRate: line.matRate, labRate: line.labRate }, row.unit, unitRatio(row, line));
    if (kept) return { ...base, ...kept };
    // Within a satang or so: the row's documents are counted in its own unit, so the unit is not given up for it
    const qty = D(line.qty).times(unitRatio(row, line)).toDecimalPlaces(3).toNumber();
    const perUnit = (rate: number | '') => (rate === '' ? '' : D(rate).times(line.qty || 0).div(qty || 1).toDecimalPlaces(6).toNumber());
    return { ...base, qty, matRate: perUnit(line.matRate), labRate: perUnit(line.labRate) };
  }
  return { ...base, qty: line.qty, unit: sameUnit(row.unit, line.unit) ? row.unit : line.unit, matRate: line.matRate, labRate: line.labRate };
}

/**
 * Brings a sheet to what the file says without replacing it: rows keep their ids, so the requisitions and orders that
 * point at them stay connected.
 */
export function reconcileBoq<R extends ReconcilableRow>(current: R[], file: ImportedBoqLine[], inUse: ReadonlySet<string>, makeRow: (line: ImportedBoqLine) => R): BoqReconcileResult<R> {
  const amounts = new Map<AnyRow, number>([...current, ...file].map((r) => [r, rowAmount(r)]));
  const amountOf: AmountOf = (r) => amounts.get(r) ?? 0;
  const pairs = alignInOrder(current, file, amountOf);
  pairMovedRows(pairs, current, file, amountOf);
  const matched = new Set(pairs);
  const result: BoqReconcileResult<R> = { rows: [], repriced: [], added: [], removed: [], keptInUse: [] };

  // A row that has to stay goes right after the row it followed
  const keptAfter = new Map<number, R[]>();
  let lastMatched = -1;
  current.forEach((row, i) => {
    if (matched.has(i)) lastMatched = i;
    else if (inUse.has(row.id)) {
      result.keptInUse.push(row);
      keptAfter.set(lastMatched, [...(keptAfter.get(lastMatched) ?? []), row]);
    } else result.removed.push(row);
  });

  result.rows.push(...(keptAfter.get(-1) ?? []));
  file.forEach((line, j) => {
    const at = pairs[j]!;
    if (at === -1) {
      const row = makeRow(line);
      result.added.push(row);
      result.rows.push(row);
      return;
    }
    const before = current[at]!;
    const after = updateRow(before, line);
    if (!sameMoney(before, after)) result.repriced.push({ before, after });
    result.rows.push(after, ...(keptAfter.get(at) ?? []));
  });
  return result;
}
