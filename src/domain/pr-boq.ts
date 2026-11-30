import { D, Decimal } from './money';
import { type StockCategory } from './stock';

/**
 * The PR category (หมวด) a BOQ category heading belongs to, read from its name, e.g.
 * "งานวิศวกรรมโครงสร้าง" → งานโครงสร้าง, "ระบบปรับอากาศและระบายอากาศ" → งานระบบปรับอากาศ.
 * Null when the name says nothing a PR category covers; such lines are offered under every category.
 */
export function stockCategoryOfBoq(name: string): StockCategory | null {
  const n = name.replace(/\s+/g, '');
  // Checked first: "ไฟฟ้าชั่วคราว" under preliminaries is site setup, not the building's electrical work
  if (/เตรียมการ|ชั่วคราว|แคมป์|ที่พักคนงาน|preliminar/i.test(n)) return 'งานเตรียมการ';
  if (/ปรับอากาศ|ระบายอากาศ/.test(n)) return 'งานระบบปรับอากาศ';
  if (/สุขาภิบาล|ประปา|ระบายน้ำ|บำบัดน้ำ/.test(n)) return 'งานสุขาภิบาล';
  if (/ไฟฟ้า|สื่อสาร|ภาพเสียง|เครื่องเสียง|โทรศัพท์|กล้องวงจรปิด|cctv/i.test(n)) return 'งานระบบไฟฟ้าและสื่อสาร';
  if (/สถาปัตย/.test(n)) return 'งานสถาปัตยกรรม';
  if (/โครงสร้าง|ฐานราก|เสาเข็ม/.test(n)) return 'งานโครงสร้าง';
  if (/ครุภัณฑ์|เฟอร์นิเจอร์/.test(n)) return 'ครุภัณฑ์';
  return null;
}

/** A BOQ material line as far as PR quantities are concerned */
export interface BoqQtyLine {
  id: string;
  no: string;
  description: string;
  unit: string;
  qty: Decimal.Value | null;
}

/** One BOQ line a PR asks for more of than the BOQ quantity allows */
export interface PrBoqOverLine {
  boqLineId: string;
  boqNo: string;
  description: string;
  unit: string;
  /** Quantity in the BOQ */
  boqQty: string;
  /** Already asked for on other PRs that a PM has approved */
  requestedElsewhere: string;
  /** Asked for on this PR */
  thisPr: string;
  /** The part of this PR beyond the BOQ quantity */
  over: string;
}

/**
 * Compares a PR's goods quantities with each referenced BOQ line, counting what other approved PRs
 * already ask for. Only the part of the excess this PR causes counts against it, so the PR approved
 * first stays within the BOQ and the later one carries the overrun.
 */
export function computePrBoqOver(input: {
  boqLines: BoqQtyLine[];
  thisPrByBoqLine: Map<string, Decimal>;
  requestedElsewhereByBoqLine: Map<string, Decimal>;
}): PrBoqOverLine[] {
  const byId = new Map(input.boqLines.map((l) => [l.id, l]));
  const lines: PrBoqOverLine[] = [];
  for (const [boqLineId, thisPr] of input.thisPrByBoqLine) {
    const boq = byId.get(boqLineId);
    if (!boq) continue;
    const boqQty = boq.qty === null ? D(0) : D(boq.qty);
    const elsewhere = input.requestedElsewhereByBoqLine.get(boqLineId) ?? D(0);
    const over = Decimal.min(thisPr, Decimal.max(D(0), elsewhere.plus(thisPr).minus(boqQty)));
    if (over.gt(0)) {
      lines.push({
        boqLineId,
        boqNo: boq.no,
        description: boq.description,
        unit: boq.unit,
        boqQty: boqQty.toString(),
        requestedElsewhere: elsewhere.toString(),
        thisPr: thisPr.toString(),
        over: over.toString(),
      });
    }
  }
  return lines;
}

/** A BOQ row as far as the labour budget of each work category is concerned, in sheet order */
export interface BoqLaborRow {
  boqId: string;
  isCategory: boolean;
  no: string;
  description: string;
  qty: Decimal.Value | null;
  laborRate: Decimal.Value | null;
}

/**
 * Labour budget (qty × labour rate) of each PR work category. A category row sets the work category
 * of the rows below it until the next one that names another; a sub-category whose name says nothing
 * (งานฉาบและผิวผนัง under งานสถาปัตยกรรม) keeps its parent's.
 */
export function boqLaborBudgetByCategory(rows: BoqLaborRow[]): Map<StockCategory, Decimal> {
  const out = new Map<StockCategory, Decimal>();
  let current: { boqId: string; category: StockCategory } | null = null;
  for (const r of rows) {
    if (current && current.boqId !== r.boqId) current = null;
    if (r.isCategory) {
      const c = stockCategoryOfBoq([r.no, r.description].join(' '));
      if (c) current = { boqId: r.boqId, category: c };
      continue;
    }
    const c = current?.category ?? stockCategoryOfBoq(r.description);
    if (!c || r.qty === null || r.laborRate === null) continue;
    const amount = D(r.qty).times(r.laborRate).toDecimalPlaces(2);
    if (amount.gt(0)) out.set(c, (out.get(c) ?? D(0)).plus(amount));
  }
  return out;
}

/** One work category whose hired labour, with this PR, goes over the BOQ labour budget */
export interface PrLaborOverLine {
  category: string;
  budget: string;
  /** Hired labour other PRs past the PM already ask for in this category */
  requestedElsewhere: string;
  thisPr: string;
  /** How far the category ends up over its budget, never more than this PR asks */
  over: string;
}

/** Labour lines of a PR checked against the BOQ labour budget of their work category */
export function computePrLaborOver(input: {
  budgetByCategory: Map<string, Decimal>;
  thisPrByCategory: Map<string, Decimal>;
  requestedElsewhereByCategory: Map<string, Decimal>;
}): PrLaborOverLine[] {
  const out: PrLaborOverLine[] = [];
  for (const [category, thisPr] of input.thisPrByCategory) {
    if (thisPr.lte(0)) continue;
    const budget = input.budgetByCategory.get(category) ?? D(0);
    const elsewhere = input.requestedElsewhereByCategory.get(category) ?? D(0);
    const overall = elsewhere.plus(thisPr).minus(budget);
    if (overall.lte(0)) continue;
    out.push({
      category,
      budget: budget.toFixed(2),
      requestedElsewhere: elsewhere.toFixed(2),
      thisPr: thisPr.toFixed(2),
      over: Decimal.min(overall, thisPr).toFixed(2),
    });
  }
  return out;
}

/** Baht a labour line asks for: qty × estimated unit price less its discount */
export function prLaborAmount(l: { qty: Decimal.Value; estUnitPrice?: Decimal.Value | null; discount?: Decimal.Value | null }): Decimal {
  const gross = D(l.qty).times(l.estUnitPrice ?? 0).minus(l.discount ?? 0);
  return gross.gt(0) ? gross.toDecimalPlaces(2) : D(0);
}
