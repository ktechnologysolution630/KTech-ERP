import { D, Decimal, parseDecimalInput, round2, sum } from './money';
import { findDates } from './project-pdf';
import { rateFor } from './unit-convert';

/** One spreadsheet cell: its stored value, and the text Excel shows, which keeps numbering like 1.10 intact. */
/** Column headings of a BOQ workbook: the template and export write them, the import reads them */
export const BOQ_SHEET_COLUMNS = ['ลำดับ', 'รายการ', 'จำนวน', 'หน่วย', 'ราคาต่อหน่วยวัสดุ', 'ราคาต่อหน่วยค่าแรง', 'หมายเหตุ'] as const;

export interface BoqSheetCell {
  v: string | number;
  w: string;
}

export interface BoqSheetGrid {
  name: string;
  rows: (BoqSheetCell | null)[][];
  /** Rows hidden in Excel, counted from 0 */
  hiddenRows?: number[];
}

export interface ImportedBoqLine {
  isCategory: boolean;
  isBold: boolean;
  no: string;
  description: string;
  qty: number | '';
  unit: string;
  matRate: number | '';
  labRate: number | '';
  note: string;
  /** The quantity for one unit of the section, where the summary sheet multiplied it */
  qtyPerUnit?: number;
}

/** One BOQ table of the file, so the person importing can leave a sheet out. */
export interface ImportedBoqSheet {
  name: string;
  categories: number;
  items: number;
  lines: ImportedBoqLine[];
  offerLines: ImportedBoqLine[] | null;
  /** The earlier sheet most of these rows already appear on, e.g. a purchasing copy of the same BOQ */
  repeats: string | null;
  /** What the file's own amount columns add up to, for the rows that were read as items */
  fileAmount: number;
  /** Hidden rows with a quantity, which are left out: they are often a leftover from another job */
  hiddenItems: number;
  /** Rows with an amount but no rate per unit, whose rate was worked back from the amount */
  lumpSumRows: string[];
  /** Sections the summary sheets multiply, with the multiplier: a road priced per ตร.ม., furniture at 93% */
  scaledSections: string[];
  unpricedItems: number;
  amountMismatches: string[];
  unreadable: string[];
}

export interface BoqImportResult {
  /** Every table found. The fields below cover only the sheets that are not a repeat of another */
  sheets: ImportedBoqSheet[];
  /** The grand total on the file's own summary sheet, to check the import against. Null when there is none */
  statedTotal: { amount: number; where: string } | null;
  lines: ImportedBoqLine[];
  /**
   * The same lines at the price the contract was won at, for a price summary form. It carries both prices:
   * `lines` holds the direct cost, like every other form, and this includes Factor F and VAT. Null for other forms.
   */
  offerLines: ImportedBoqLine[] | null;
  usedSheets: { name: string; categories: number; items: number }[];
  skippedSheets: string[];
  meta: { projectName: string; owner: string; location: string; estimateDate: string };
  /** Items with a quantity but no price; government estimate forms often come with quantities only */
  unpricedItems: number;
  /** Rows the file adds up differently from quantity × rate, by sheet and row number */
  amountMismatches: string[];
  /** Rows that could not be read as they stand, by sheet and row number */
  unreadable: string[];
}

/** Same limits the save applies, so what is shown here is what gets stored. */
const MAX_DESCRIPTION = 1000;
const MAX_NO = 20;
const MAX_UNIT = 50;
const MAX_NOTE = 500;
/** A price summary form opens with smaller tables, so its item table starts further down */
const HEADER_SEARCH_ROWS = 40;
/** A difference of up to this is rounding in the file, not a mistake */
const AMOUNT_TOLERANCE = 1;
/** Rates are stored with this many decimals, enough for quantity × rate to give the file's amount back */
const RATE_DECIMALS = 6;
const roundRate = (value: Parameters<typeof D>[0]): number => D(value).toDecimalPlaces(RATE_DECIMALS).toNumber();

const textOf = (cell: BoqSheetCell | null | undefined): string => (cell ? String(cell.v).replace(/\s+/g, ' ').trim() : '');
/** Numbering as Excel shows it: 1.10 is stored as the number 1.1, which would read as the wrong item */
const shownOf = (cell: BoqSheetCell | null | undefined): string => (cell ? (cell.w || String(cell.v)).trim() : '');

function numberOf(cell: BoqSheetCell | null | undefined): number | null {
  if (!cell) return null;
  if (typeof cell.v === 'number') return Number.isFinite(cell.v) ? cell.v : null;
  return parseDecimalInput(cell.v)?.toNumber() ?? null;
}

interface TableColumns {
  headerRow: number;
  no: number;
  description: number;
  qty: number;
  unit: number;
  material: number;
  labor: number | null;
  /** The price column holds the whole amount rather than a rate per unit */
  priceIsTotal: boolean;
  amountMaterial: number | null;
  amountLabor: number | null;
  amountTotal: number | null;
  note: number | null;
  /** Price summary form: the price column includes this factor, and the cost column is not always per unit */
  factor: number | null;
  offerUnitPrice: number | null;
  /** Only the richest kind of table in a file is used, because the others repeat the same work */
  kind: TableKind;
}

/** Higher is better: a BOQ with material and labour, then a price summary, then a plain price list. */
const TABLE_KIND = { PRICE_LIST: 0, PRICE_SUMMARY: 1, FULL: 2 } as const;
type TableKind = (typeof TABLE_KIND)[keyof typeof TABLE_KIND];

/** Heading of the column that holds quantity × rate */
const AMOUNT_HEADING = /จำนวนเงิน|เป็นเงิน/;

/** Finds the table on a sheet by its headings, which may span two rows; the description column often has no heading at all. */
function findTable(rows: BoqSheetGrid['rows']): TableColumns | null {
  for (let r = 0; r < Math.min(rows.length, HEADER_SEARCH_ROWS); r++) {
    const top = (rows[r] ?? []).map(textOf);
    const noColumn = top.findIndex((t) => /^ลำดับ/.test(t));
    const qty = top.findIndex((t) => /^(จำนวน|ปริมาณ)$/.test(t));
    const unit = top.findIndex((t) => /^หน่วย/.test(t));
    if (noColumn < 0 || qty < 0 || unit < 0) continue;

    const sub = (rows[r + 1] ?? []).map(textOf);
    const named = top.findIndex((t) => /^(รายการ|รายละเอียด|ชื่อรายการ)/.test(t));
    const description = named >= 0 ? named : noColumn + 1;
    if (description >= qty) continue;

    const headingAt = (c: number) => `${top[c] ?? ''} ${sub[c] ?? ''}`;
    const columnsFrom = (start: number) => {
      // Under a merged heading: the rate comes first, then its amount
      const rate = [start, start + 1].find((c) => /ราคา|หน่วย/.test(headingAt(c)) && !AMOUNT_HEADING.test(headingAt(c))) ?? start;
      const amount = [rate + 1].find((c) => AMOUNT_HEADING.test(sub[c] ?? ''));
      return { rate, amount: amount ?? null };
    };
    const materialStart = top.findIndex((t, c) => c > unit && /วัสดุ/.test(t) && !/แรง/.test(t));
    const laborStart = top.findIndex((t, c) => c > unit && /แรง/.test(t) && !/วัสดุ/.test(t));
    const totalColumn = top.findIndex((t, c) => c > unit && (/รวม/.test(t) || /รวม/.test(sub[c] ?? '')) && (/วัสดุ|แรง|เงิน/.test(t) || /วัสดุ|แรง|เงิน/.test(sub[c] ?? '')));
    const noteColumn = top.findIndex((t) => /^หมายเหตุ/.test(t));
    const shared = {
      headerRow: top.some((t) => t) && sub.some((t) => /ราคา/.test(t) || AMOUNT_HEADING.test(t)) ? r + 1 : r,
      no: noColumn,
      description,
      qty,
      unit,
      note: noteColumn >= 0 ? noteColumn : null,
      factor: null,
      offerUnitPrice: null,
    };

    if (materialStart >= 0 && laborStart >= 0) {
      const material = columnsFrom(materialStart);
      const labor = columnsFrom(laborStart);
      return { ...shared, material: material.rate, labor: labor.rate, priceIsTotal: false, amountMaterial: material.amount, amountLabor: labor.amount, amountTotal: totalColumn >= 0 ? totalColumn : null, kind: TABLE_KIND.FULL };
    }
    const lumpSum = top.findIndex((t, c) => c > unit && /ค่าใช้จ่ายรวม/.test(t));
    if (lumpSum >= 0) {
      return { ...shared, material: lumpSum, labor: null, priceIsTotal: true, amountMaterial: null, amountLabor: null, amountTotal: null, kind: TABLE_KIND.FULL };
    }
    const afterQuantities = Math.max(unit, qty);
    const subAfter = (pattern: RegExp) => sub.findIndex((t, c) => c > afterQuantities && pattern.test(t));
    const factor = subAfter(/factor/i);
    const middlePrice = subAfter(/^ราคากลาง/);
    if (factor >= 0 && middlePrice >= 0) {
      const offer = subAfter(/ราคาต่อหน่วย/);
      return { ...shared, material: middlePrice, labor: null, priceIsTotal: true, amountMaterial: null, amountLabor: null, amountTotal: null, factor, offerUnitPrice: offer >= 0 ? offer : null, kind: TABLE_KIND.PRICE_SUMMARY };
    }
    const price = top.findIndex((t, c) => c > unit && /ราคา/.test(t));
    if (price >= 0) {
      const single = columnsFrom(price);
      return { ...shared, material: single.rate, labor: null, priceIsTotal: false, amountMaterial: single.amount, amountLabor: null, amountTotal: null, kind: TABLE_KIND.PRICE_LIST };
    }
  }
  return null;
}

/** Totals the file adds itself: counting them as well would double the BOQ. */
const isRollup = (description: string, unit: string, qty: number | null) => unit === 'รวม' || (qty === null && /^(รวม|สรุป)/.test(description));
/** A page heading repeated partway down, or the signature block at the end */
const isNotALine = (description: string, no: string) => /^ลำดับ/.test(no) || /^(รายการ|ลงชื่อ|\(ลงชื่อ\)|ผู้ประมาณ|คณะกรรมการ)/.test(description);
const isWholeNumber = (no: string) => /^\d+\.?$/.test(no);
const clip = (text: string, max: number) => text.slice(0, max);

/** A price summary has one price per line, but a line named as labour is still labour. */
const isLaborLine = (description: string) => /^-?\s*ค่าแรง/.test(description);

interface ParsedRow {
  row: (BoqSheetCell | null)[];
  rowNumber: number;
}

interface Rollup {
  index: number;
  amount: number;
  qty: number | null;
}

const near = (a: number, b: number) => Math.abs(a - b) <= AMOUNT_TOLERANCE;

/** The amounts a row states, under the material, labour and total headings. */
function statedAmounts(row: ParsedRow['row'], table: TableColumns) {
  const at = (column: number | null) => (column === null ? null : numberOf(row[column]));
  const material = at(table.amountMaterial);
  const labor = at(table.amountLabor);
  const total = at(table.amountTotal);
  return { material, labor, total, whole: total || (material ?? 0) + (labor ?? 0) };
}

const hasRate = (row: ParsedRow['row'], table: TableColumns) => Boolean(numberOf(row[table.material]) || (table.labor !== null && numberOf(row[table.labor])));

/** A total may carry a quantity of its own, when the rows above it are the cost of one unit: "รวมงานรางระบายน้ำ 13 เมตร". */
function isTotalRow(row: ParsedRow['row'], table: TableColumns): boolean {
  const description = textOf(row[table.description]);
  if (isRollup(description, textOf(row[table.unit]), numberOf(row[table.qty]))) return true;
  if (!description) return /^รวม/.test(textOf(row[table.no]));
  return /^รวม/.test(description) && !hasRate(row, table) && statedAmounts(row, table).whole > 0;
}

function findRollups(parsed: ParsedRow[], table: TableColumns): Rollup[] {
  return parsed.flatMap(({ row }, index) => (isTotalRow(row, table) ? [{ index, amount: statedAmounts(row, table).whole, qty: numberOf(row[table.qty]) }] : []));
}

/**
 * Tells a summary line, which repeats the total of a section further down, from a real item priced as a lump sum.
 * Both have an amount and no rate. A total that closes the row's own section says nothing, since a section may hold one item.
 */
function isSummaryLine(parsed: ParsedRow[], index: number, table: TableColumns, rollups: Rollup[]): boolean {
  const { row } = parsed[index]!;
  if (/^สรุป/.test(textOf(row[table.description]))) return true;
  const { whole } = statedAmounts(row, table);
  const later = rollups.filter((r) => r.index > index);
  const isNumberedHeading = (r: ParsedRow['row']) => numberOf(r[table.qty]) === null && shownOf(r[table.no]) !== '' && textOf(r[table.description]) !== '';
  const closing = later[0] && !parsed.slice(index + 1, later[0].index).some((p) => isNumberedHeading(p.row)) ? later[0] : null;
  return later.some((r) => r !== closing && near(r.amount, whole));
}

/**
 * How many units each row is counted for. Usually one, but a section priced per unit and then multiplied
 * in its total row needs its quantities multiplied too. Applied only when the file's own figures confirm it.
 */
function unitMultipliers(parsed: ParsedRow[], table: TableColumns, rollups: Rollup[]): Map<number, number> {
  const multipliers = new Map<number, number>();
  rollups.forEach(({ index, amount, qty }, i) => {
    if (qty === null || qty <= 1) return;
    const start = (rollups[i - 1]?.index ?? -1) + 1;
    const section = parsed.slice(start, index).flatMap(({ row }, offset) => (numberOf(row[table.qty]) !== null && hasRate(row, table) ? [{ at: start + offset, amount: statedAmounts(row, table).whole }] : []));
    const perUnit = section.reduce((sum, r) => sum + r.amount, 0);
    if (perUnit > 0 && near(perUnit * qty, amount)) section.forEach((r) => multipliers.set(r.at, qty));
  });
  return multipliers;
}

/** What a line costs in the file, before any rounding */
interface FileAmounts {
  line: ImportedBoqLine;
  material: Decimal;
  labor: Decimal;
}

const SATANG = D('0.01');

/**
 * Makes quantity × rate give the file's own amounts, so the BOQ adds up to what the file says. A rate that already
 * does is left as typed; the others move by a fraction of a satang per unit, or more where the file's amount is not
 * quantity × rate. Excel adds unrounded amounts and the BOQ adds satang, so the few satang between the two sums go
 * to the rows that lost or gained the most when they were rounded.
 */
function settleToFile(amounts: FileAmounts[], total = round2(sum(amounts.flatMap((a) => [a.material, a.labor])))): void {
  const cells = amounts
    .flatMap(({ line, material, labor }) => [
      { line, field: 'matRate' as const, exact: material },
      { line, field: 'labRate' as const, exact: labor },
    ])
    .filter(({ line, exact }) => line.qty !== '' && line.qty > 0 && exact.gt(0))
    .map(({ line, field, exact }) => {
      const qty = D(line.qty || 0);
      const amount = round2(exact);
      const typed = D(line[field] || 0);
      const rate = round2(qty.times(typed)).eq(amount) ? typed : (rateFor(qty, amount) ?? D(roundRate(exact.div(qty))));
      return { line, field, exact, qty, rate, amount: round2(qty.times(rate)) };
    });

  let short = total.minus(sum(cells.map((c) => c.amount)));
  const step = short.isNegative() ? SATANG.neg() : SATANG;
  const lost = (c: (typeof cells)[number]) => c.exact.minus(c.amount).times(step);
  for (const cell of [...cells].sort((a, b) => lost(b).cmp(lost(a)))) {
    if (short.isZero()) break;
    // Above 10,000 units six decimals cannot reach every satang, so another row takes it
    const rate = rateFor(cell.qty, cell.amount.plus(step));
    if (!rate) continue;
    cell.rate = rate;
    short = short.minus(step);
  }
  for (const { line, field, rate } of cells) line[field] = rate.toNumber();
}

/** Work that is only labour, when a lump sum does not say which column it belongs to. */
const isLaborOnly = (description: string) => isLaborLine(description) || /รื้อ/.test(description);

interface ReadSheet {
  sheet: ImportedBoqSheet;
  rowKeys: string[];
  fileAmounts: FileAmounts[];
}

function readTable(sheet: BoqSheetGrid, table: TableColumns): ReadSheet {
  const lines: ImportedBoqLine[] = [];
  const offerLines: ImportedBoqLine[] = [];
  const result = { hiddenItems: 0, fileAmount: 0, unpricedItems: 0, lumpSumRows: [] as string[], amountMismatches: [] as string[], unreadable: [] as string[] };
  const rowKeys: string[] = [];
  const fileAmounts: FileAmounts[] = [];
  const hidden = new Set(sheet.hiddenRows ?? []);
  const all = sheet.rows.slice(table.headerRow + 1).map((row, offset) => ({ row: row ?? [], rowNumber: table.headerRow + offset + 2 }));
  const parsed = all.filter(({ row, rowNumber }) => {
    if (!hidden.has(rowNumber - 1)) return true;
    if (textOf(row[table.description]) && numberOf(row[table.qty]) !== null) result.hiddenItems += 1;
    return false;
  });
  const headings = parsed.filter(({ row }) => numberOf(row[table.qty]) === null && !isRollup(textOf(row[table.description]), textOf(row[table.unit]), null));
  const numberedSections = headings.some(({ row }) => textOf(row[table.description]) && isWholeNumber(shownOf(row[table.no])));
  const rollups = findRollups(parsed, table);
  const multipliers = unitMultipliers(parsed, table, rollups);

  for (const [index, { row, rowNumber }] of parsed.entries()) {
    // A priced row whose name was left blank still costs money
    const nameless = numberOf(row[table.qty]) !== null && hasRate(row, table) ? `(ไม่มีชื่อรายการ แถว ${rowNumber})` : '';
    const description = textOf(row[table.description]) || nameless;
    const no = shownOf(row[table.no]);
    if (!description || isNotALine(description, no)) continue;
    const unit = textOf(row[table.unit]);
    const qtyCell = row[table.qty];
    let qty = numberOf(qtyCell);
    if (isTotalRow(row, table)) continue;

    const where = `${sheet.name.trim()} แถว ${rowNumber}`;
    if (qty !== null && qty < 0) {
      result.unreadable.push(`${where}: จำนวนติดลบ`);
      qty = null;
    } else if (qty === null && textOf(qtyCell)) {
      result.unreadable.push(`${where}: จำนวน "${textOf(qtyCell)}" ไม่ใช่ตัวเลข`);
    }

    const noteCells = table.note === null ? [] : [row[table.note], row[table.note + 1], row[table.note + 2]];
    // Some forms write a remark one column past the heading, beside helper figures
    const note = noteCells.find((c) => c && typeof c.v === 'string' && c.v.trim() && numberOf(c) === null);
    const statedPrice = numberOf(row[table.material]);
    const factor = table.factor === null ? null : numberOf(row[table.factor]);
    // The cost column holds a rate on some rows and an amount on others, so it is worked back from the priced amount
    let rawMaterial = statedPrice !== null && factor ? D(statedPrice).div(factor).toNumber() : statedPrice;
    let rawLabor = table.labor === null ? null : numberOf(row[table.labor]);

    if (qty === null && !rawMaterial && !rawLabor) {
      // Sections become categories. Sub-headings and lines that ran over from the row above stay as text, in place, so nothing is lost
      const unnumberedSection = table.factor !== null && /^(งาน|ค่าใช้จ่าย)/.test(description);
      const section = numberedSections ? isWholeNumber(no) || unnumberedSection : !/^\s*-/.test(description);
      const heading = { isCategory: section, isBold: section || no !== '', no: clip(no, MAX_NO), description: clip(description, MAX_DESCRIPTION), qty: '' as const, unit: '', matRate: '' as const, labRate: '' as const, note: clip(textOf(note), MAX_NOTE) };
      lines.push(heading);
      offerLines.push(heading);
      continue;
    }

    const amounts = statedAmounts(row, table);
    const summary = !rawMaterial && !rawLabor && amounts.whole > 0 && isSummaryLine(parsed, index, table, rollups);
    if (qty && !summary && !table.priceIsTotal) {
      // An amount without a rate, such as "Accessories 1 lot", would otherwise come in as nothing
      const before = [rawMaterial, rawLabor];
      if (!rawMaterial && amounts.material) rawMaterial = D(amounts.material).div(qty).toNumber();
      if (!rawLabor && amounts.labor && table.labor !== null) rawLabor = D(amounts.labor).div(qty).toNumber();
      if (!rawMaterial && !rawLabor && amounts.total) {
        const rate = D(amounts.total).div(qty).toNumber();
        if (table.labor !== null && isLaborOnly(description)) rawLabor = rate;
        else rawMaterial = rate;
      }
      if (rawMaterial !== before[0] || rawLabor !== before[1]) result.lumpSumRows.push(where);
    }

    const units = multipliers.get(index) ?? 1;
    const roundedQty = qty === null ? '' : D(qty).times(units).toDecimalPlaces(3).toNumber();
    const perUnit = (amount: number | null) => {
      if (amount === null) return '' as const;
      return roundRate(table.priceIsTotal && qty ? D(amount).div(qty) : amount);
    };
    const asLabor = table.factor !== null && isLaborLine(description);
    const matRate = asLabor ? '' : perUnit(rawMaterial);
    const labRate = asLabor ? perUnit(rawMaterial) : perUnit(rawLabor);
    if (!matRate && !labRate && !summary) result.unpricedItems += 1;

    if (!summary) {
      const quantity = roundedQty === '' ? 0 : roundedQty;
      const material = D(quantity).times(matRate || 0);
      const labor = D(quantity).times(labRate || 0);
      const expected = [
        [amounts.material, material],
        [amounts.labor, labor],
        [amounts.total, material.plus(labor)],
      ] as const;
      if (expected.some(([stated, computed]) => stated !== null && stated !== 0 && computed.minus(stated * units).abs().gt(AMOUNT_TOLERANCE))) result.amountMismatches.push(where);
      const rowAmount = amounts.whole ? amounts.whole * units : material.plus(labor).toNumber();
      result.fileAmount += rowAmount;
      if (rowAmount > 0) rowKeys.push(`${description}|${rowAmount.toFixed(2)}`);
    }

    const line: ImportedBoqLine = { isCategory: false, isBold: false, no: clip(no, MAX_NO), description: clip(description, MAX_DESCRIPTION), qty: roundedQty, unit: clip(unit, MAX_UNIT), matRate, labRate, note: clip(textOf(note), MAX_NOTE) };
    lines.push(line);
    // Without amounts in the file there is nothing to match, and the typed rates stay
    if (!summary && qty && (table.priceIsTotal || amounts.whole > 0)) {
      const priced = (rate: number | null) => D(rate ?? 0).times(table.priceIsTotal ? 1 : D(qty).times(units));
      const stated = (amount: number | null) => (amount ? D(amount).times(units) : null);
      const material = asLabor ? D(0) : (stated(amounts.material) ?? priced(rawMaterial));
      const labor = asLabor ? priced(rawMaterial) : (stated(amounts.labor) ?? priced(rawLabor));
      // The file adds up its total column, so where that disagrees with the two amounts beside it, the total holds
      const off = (stated(amounts.total) ?? material.plus(labor)).minus(material).minus(labor);
      const onLabor = material.isZero() || (amounts.labor === null && amounts.material !== null && labor.gt(0));
      if (onLabor && table.labor !== null) fileAmounts.push({ line, material, labor: Decimal.max(0, labor.plus(off)) });
      else fileAmounts.push({ line, material: Decimal.max(0, material.plus(off)), labor });
    }
    const offer = table.offerUnitPrice === null ? null : numberOf(row[table.offerUnitPrice]);
    const offerRate = offer === null ? ('' as const) : roundRate(offer);
    offerLines.push({ ...line, matRate: asLabor ? '' : offerRate, labRate: asLabor ? offerRate : '' });
  }
  settleToFile(fileAmounts);
  return {
    sheet: {
      name: sheet.name.trim(),
      categories: lines.filter((l) => l.isCategory).length,
      items: lines.filter((l) => l.qty !== '').length,
      lines,
      offerLines: table.offerUnitPrice === null ? null : offerLines,
      repeats: null,
      scaledSections: [],
      ...result,
    },
    rowKeys,
    fileAmounts,
  };
}

/** Sheets with fewer rows than this are too small to call a copy of another */
const MIN_ROWS_TO_COMPARE = 5;

/** A sheet repeats another when at least half of its priced rows have the same name and amount there. */
function findRepeated(rowKeys: string[], earlier: ReadSheet[]): string | null {
  if (rowKeys.length < MIN_ROWS_TO_COMPARE) return null;
  const match = earlier.find((other) => {
    const known = new Set(other.rowKeys);
    return rowKeys.filter((key) => known.has(key)).length * 2 >= rowKeys.length;
  });
  return match?.sheet.name ?? null;
}

/** The largest total on the sheets that were left out, which is where a file keeps its grand total. */
function findStatedTotal(sheets: BoqSheetGrid[]): BoqImportResult['statedTotal'] {
  let best: BoqImportResult['statedTotal'] = null;
  for (const sheet of sheets) {
    sheet.rows.forEach((row, r) => {
      if (sheet.hiddenRows?.includes(r)) return;
      const label = row.map(textOf).find(Boolean) ?? '';
      const amount = row.map((c) => (typeof c?.v === 'number' ? c.v : null)).find((v) => v !== null && v > 0) ?? null;
      // Some summaries end in a row of figures with no label at all
      const isTotal = /^รวม/.test(label) || numberOf(row.find((c) => textOf(c)) ?? null) === amount;
      if (amount !== null && isTotal && amount > (best?.amount ?? 0)) best = { amount, where: `${sheet.name.trim()} แถว ${r + 1}` };
    });
  }
  return best;
}

interface SummaryProduct {
  /** What a section adds up to on its own sheet */
  amount: number;
  multiplier: number;
  product: number;
  where: string;
}

/** At least this many units is a count (2,571 ตร.ม.), and multiplies quantities. Between 1 and this is a markup such as Factor F, not cost */
const MIN_COUNT = 2;

/** Every "amount × multiplier = product" the summary sheets show, on one row or on two rows one after the other. */
function summaryProducts(summaries: BoqSheetGrid[]): SummaryProduct[] {
  return summaries.flatMap((sheet) =>
    sheet.rows.flatMap((_, r) => {
      if (sheet.hiddenRows?.includes(r)) return [];
      const numbers = [r, r + 1].flatMap((at) => (sheet.rows[at] ?? []).flatMap((c) => (typeof c?.v === 'number' && c.v > 0 ? [c.v] : [])));
      return numbers.flatMap((amount) =>
        numbers.flatMap((multiplier) => {
          if (amount === multiplier || (multiplier >= 1 && multiplier < MIN_COUNT)) return [];
          const product = numbers.find((n) => Math.abs(n - amount * multiplier) <= 0.02);
          return product === undefined || product === amount ? [] : [{ amount, multiplier, product, where: `${sheet.name.trim()} แถว ${r + 1}` }];
        }),
      );
    }),
  );
}

/** The lines from one heading up to another that add up to `amount`. */
function findSection({ sheet, fileAmounts }: ReadSheet, amount: number, asCount: boolean): { from: number; to: number } | null {
  const amounts = new Map(fileAmounts.map((a) => [a.line, a.material.plus(a.labor).toNumber()]));
  const isHeading = (l: ImportedBoqLine) => l.qty === '' && !l.matRate && !l.labRate;
  let found: { from: number; to: number } | null = null;
  for (let from = 0; from < sheet.lines.length; from++) {
    if (!isHeading(sheet.lines[from]!)) continue;
    let total = 0;
    let to = from + 1;
    for (; to < sheet.lines.length && total <= amount + 0.02; to++) {
      if (total > 0 && isHeading(sheet.lines[to]!) && Math.abs(total - amount) <= 0.02) break;
      total += amounts.get(sheet.lines[to]!) ?? 0;
    }
    if (Math.abs(total - amount) > 0.02) continue;
    // Headings on top of each other share the same rows: a count belongs to the innermost, a price factor to the outermost
    if (!asCount) return { from, to };
    found = { from, to };
  }
  return found;
}

/**
 * Some files price a section for one unit (ถนนต่อ 1 ตร.ม.) or before a reduction, and multiply it only on the summary
 * sheet. The same is done here, and only when it brings the whole import to the file's own total; otherwise nothing changes.
 */
function scaleBySummary(summaries: BoqSheetGrid[], read: ReadSheet[], total: number): void {
  const importedTotal = () => read.reduce((n, r) => n + r.sheet.fileAmount, 0);
  if (near(importedTotal(), total)) return;
  const taken = new Set<ImportedBoqLine>();
  const scaled: { from: ReadSheet; lines: ImportedBoqLine[]; product: SummaryProduct; amount: number }[] = [];
  for (const product of summaryProducts(summaries)) {
    for (const from of read) {
      const section = findSection(from, product.amount, product.multiplier >= MIN_COUNT);
      if (!section) continue;
      const lines = from.sheet.lines.slice(section.from, section.to);
      if (lines.some((l) => taken.has(l))) continue;
      lines.forEach((l) => taken.add(l));
      const amount = from.fileAmounts.filter((a) => lines.includes(a.line)).reduce((n, a) => n + a.material.plus(a.labor).toNumber(), 0);
      scaled.push({ from, lines, product, amount });
      break;
    }
  }
  const change = scaled.reduce((n, s) => n + s.product.product - s.amount, 0);
  if (scaled.length === 0 || !near(importedTotal() + change, total)) return;

  for (const { from, lines, product, amount } of scaled) {
    const { multiplier, where } = product;
    const inSection = new Set(lines);
    const ratio = D(product.product).div(amount);
    const isCount = multiplier >= MIN_COUNT;
    for (const line of lines) {
      if (isCount && line.qty !== '') {
        line.qtyPerUnit = line.qty;
        line.qty = D(line.qty).times(multiplier).toDecimalPlaces(3).toNumber();
      }
      if (!isCount && line.matRate !== '') line.matRate = roundRate(D(line.matRate).times(multiplier));
      if (!isCount && line.labRate !== '') line.labRate = roundRate(D(line.labRate).times(multiplier));
    }
    for (const a of from.fileAmounts) {
      if (!inSection.has(a.line)) continue;
      a.material = a.material.times(ratio);
      a.labor = a.labor.times(ratio);
    }
    const heading = lines[0]!;
    const note = `${isCount ? 'จำนวน' : 'ราคา'} × ${multiplier.toLocaleString('en-US')} ตาม ${where}`;
    if (!heading.note) heading.note = clip(note, MAX_NOTE);
    from.sheet.scaledSections.push(`${heading.no} ${heading.description}`.trim() + `: ${note}`);
    from.sheet.fileAmount += product.product - amount;
  }
  // Summary sheets drop fractions of a satang section by section; the largest sheet takes up what that leaves
  const largest = read.reduce((a, b) => (b.sheet.fileAmount > a.sheet.fileAmount ? b : a));
  largest.sheet.fileAmount += total - importedTotal();
  const others = sum(read.filter((r) => r !== largest).map((r) => round2(D(r.sheet.fileAmount))));
  for (const r of read) settleToFile(r.fileAmounts, r === largest ? round2(D(total)).minus(others) : round2(D(r.sheet.fileAmount)));
}

/**
 * Work that has no table of its own and appears only as a lump sum on the summary sheet, such as "ครุภัณฑ์ 160,000".
 * Taken only when the file proves it: the summary's rows add up to its total, and the rows that match no table are
 * exactly what the tables are short of.
 */
function readSummaryOnly(sheet: BoqSheetGrid, total: number, tables: ImportedBoqSheet[]): ImportedBoqSheet | null {
  const amountAt = (row: BoqSheetGrid['rows'][number], c: number) => (typeof row[c]?.v === 'number' ? (row[c].v as number) : 0);
  const visible = sheet.rows.map((row, r) => ({ row: row ?? [], r })).filter(({ r }) => !sheet.hiddenRows?.includes(r));
  const totalRow = visible.find(({ row }) => row.some((_, c) => amountAt(row, c) === total));
  if (!totalRow) return null;
  const column = totalRow.row.findIndex((_, c) => amountAt(totalRow.row, c) === total);
  const nameOf = (row: BoqSheetGrid['rows'][number]) => row.slice(0, column).find((c) => typeof c?.v === 'string' && c.v.trim() && numberOf(c) === null) ?? null;
  const entries = visible.filter(({ row, r }) => r < totalRow.r && amountAt(row, column) > 0 && nameOf(row));
  const addUp = (rows: typeof entries) => rows.reduce((n, { row }) => n + amountAt(row, column), 0);
  if (!near(addUp(entries), total)) return null;

  const unmatched = [...tables];
  const only = entries.filter(({ row }) => {
    const at = unmatched.findIndex((s) => near(s.fileAmount, amountAt(row, column)));
    if (at >= 0) unmatched.splice(at, 1);
    return at < 0;
  });
  const missing = total - tables.reduce((n, s) => n + s.fileAmount, 0);
  if (only.length === 0 || only.length === entries.length || !near(addUp(only), missing)) return null;

  const heading = (pattern: RegExp) => visible.filter(({ r }) => r < entries[0]!.r).map(({ row }) => row.findIndex((c) => pattern.test(textOf(c)))).find((c) => c >= 0) ?? -1;
  const materialColumn = heading(/^(ค่าของ|ค่าวัสดุ)/);
  const laborColumn = heading(/^ค่าแรง/);
  const lines = only.flatMap(({ row }): ImportedBoqLine[] => {
    const description = clip(textOf(nameOf(row)), MAX_DESCRIPTION);
    const amount = amountAt(row, column);
    const split = [amountAt(row, materialColumn), amountAt(row, laborColumn)] as const;
    const [material, labor] = near(split[0] + split[1], amount) ? split : isLaborOnly(description) ? [0, amount] : [amount, 0];
    const blank = { no: '', description, qty: '' as const, unit: '', matRate: '' as const, labRate: '' as const, note: '' };
    return [
      // A heading of its own, or it would count toward the last section of the sheet before it
      { ...blank, isCategory: true, isBold: true },
      { ...blank, isCategory: false, isBold: false, qty: 1, unit: 'งาน', matRate: material ? round2(D(material)).toNumber() : '', labRate: labor ? round2(D(labor)).toNumber() : '' },
    ];
  });
  return {
    name: `${sheet.name.trim()} (มีแต่ยอดในหน้าสรุป)`,
    categories: only.length,
    items: only.length,
    lines,
    offerLines: null,
    repeats: null,
    fileAmount: addUp(only),
    hiddenItems: 0,
    lumpSumRows: [],
    scaledSections: [],
    unpricedItems: 0,
    amountMismatches: [],
    unreadable: [],
  };
}

/** Puts the chosen sheets together into what goes in the BOQ, with the warnings about those sheets only. */
export function combineBoqSheets(sheets: ImportedBoqSheet[]) {
  return {
    lines: sheets.flatMap((s) => s.lines),
    offerLines: sheets.some((s) => s.offerLines) ? sheets.flatMap((s) => s.offerLines ?? []) : null,
    unpricedItems: sheets.reduce((n, s) => n + s.unpricedItems, 0),
    amountMismatches: sheets.flatMap((s) => s.amountMismatches),
    unreadable: sheets.flatMap((s) => s.unreadable),
  };
}

const META_LABELS: [keyof BoqImportResult['meta'], RegExp][] = [
  ['projectName', /โครงการ/],
  ['owner', /^เจ้าของ/],
  ['location', /^สถานที่/],
  ['estimateDate', /เมื่อวันที่|^วันที่|^ประมาณราคา/],
];

/** The lines above the table name the project, its owner and site, and the date of the estimate. */
function readMeta(sheet: BoqSheetGrid, table: TableColumns, meta: BoqImportResult['meta']): void {
  for (const row of sheet.rows.slice(0, table.headerRow)) {
    const cells = (row ?? []).map(textOf);
    const at = cells.findIndex(Boolean);
    if (at < 0) continue;
    const label = cells[at]!;
    const value = cells.slice(at + 1).find(Boolean) ?? '';
    // A summary form gives the project as a line of its own, not as a label and a value
    if (!value && !meta.projectName && /^โครงการ/.test(label)) meta.projectName = clip(label, 300);
    for (const [key, pattern] of META_LABELS) {
      if (meta[key] || !pattern.test(label) || !value) continue;
      if (key === 'estimateDate') meta[key] = findDates(value.replace(/เดือน|วันที่/g, ' '))[0] ?? '';
      else meta[key] = clip(value, 300);
      break;
    }
  }
}

/**
 * Picks the BOQ tables out of a workbook and keeps only what the BOQ needs. Summaries, price lists and factor
 * tables are left out: they have no material and labour columns, or repeat figures a BOQ table already holds.
 */
export function parseBoqWorkbook(sheets: BoqSheetGrid[]): BoqImportResult {
  const meta: BoqImportResult['meta'] = { projectName: '', owner: '', location: '', estimateDate: '' };
  const found = sheets.map((sheet) => ({ sheet, table: findTable(sheet.rows) }));
  // A summary or a plain price list counts only if the file has nothing richer
  const bestKind = Math.max(...found.map(({ table }) => table?.kind ?? -1));
  const skipped: BoqSheetGrid[] = [];
  const read: ReadSheet[] = [];
  for (const { sheet, table } of found) {
    if (!table || table.kind !== bestKind) {
      skipped.push(sheet);
      continue;
    }
    readMeta(sheet, table, meta);
    const readSheet = readTable(sheet, table);
    const { sheet: imported, rowKeys } = readSheet;
    imported.repeats = findRepeated(rowKeys, read);
    read.push(readSheet);
  }
  const tables = read.map((r) => r.sheet);
  const statedTotal = findStatedTotal(skipped);
  if (statedTotal) scaleBySummary(skipped, read.filter((r) => r.sheet.repeats === null && !r.sheet.offerLines), statedTotal.amount);
  const summary = statedTotal && skipped.find((s) => statedTotal.where.startsWith(`${s.name.trim()} แถว `));
  // A price summary form carries two prices, and a lump sum has only one
  const summaryOnly = summary && !tables.some((s) => s.offerLines) ? readSummaryOnly(summary, statedTotal.amount, tables.filter((s) => s.repeats === null)) : null;
  if (summaryOnly) tables.push(summaryOnly);
  const used = tables.filter((s) => s.repeats === null);
  return {
    sheets: tables,
    statedTotal,
    ...combineBoqSheets(used),
    usedSheets: used.map(({ name, categories, items }) => ({ name, categories, items })),
    skippedSheets: skipped.filter((s) => !summaryOnly || s !== summary).map((s) => s.name.trim()),
    meta,
  };
}
