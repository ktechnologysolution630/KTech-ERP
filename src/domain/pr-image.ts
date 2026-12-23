import { normalizeSearch } from '@/lib/search-match';
import { detectItemType, type RegisterItem } from './item-classify';
import { ITEM_GROUPS, classifyItem } from './item-groups';

/** One line read from a photo of a material request */
export interface PrImageLine {
  name: string;
  /** Size, model or colour, when it stands in a column of its own */
  size: string;
  /** 0 when it could not be read */
  quantity: number;
  unit: string;
  /** Item group code (10-02); '' when nothing fits */
  groupCode: string;
  /** The code was written on the paper, not judged from the name */
  groupWritten: boolean;
  usedFor: string;
}

export interface PrImageResult {
  project: string;
  /** YYYY-MM-DD, or '' */
  neededDate: string;
  deliveryPlace: string;
  receiver: string;
  lines: PrImageLine[];
  warnings: string[];
}

export interface PlacedPrLine {
  itemId: string;
  description: string;
  detail: string;
  qty: string;
  unitName: string;
  category: string;
  group: string;
  /** Category and group are a guess from the name; the form says so and lets typing change them */
  autoType: boolean;
}

/** Fits a read line to the PR form: a register item of exactly that name, and its category and group */
export function placePrImageLine(line: PrImageLine, register: readonly (RegisterItem & { id: string; unitName: string })[]): PlacedPrLine {
  const name = [line.name, line.size].map((s) => s.trim()).filter(Boolean).join(' ');
  const key = normalizeSearch(name);
  const item = register.find((i) => normalizeSearch(i.name) === key);
  const placed = item ? classifyItem(item) : null;
  const read = ITEM_GROUPS.find((g) => g.code === line.groupCode);
  const base = {
    itemId: item?.id ?? '',
    description: item?.name ?? name,
    detail: line.usedFor.trim(),
    qty: line.quantity > 0 ? String(line.quantity) : '',
    unitName: line.unit.trim() || item?.unitName || 'ชิ้น',
  };
  if (placed?.category) return { ...base, category: placed.category, group: placed.group, autoType: false };
  if (read) return { ...base, category: read.category, group: read.name, autoType: !line.groupWritten };
  const found = detectItemType(name, register);
  return { ...base, category: found?.category ?? '', group: found?.group ?? '', autoType: Boolean(found) };
}

/** The project a paper names, by its code (K69-004) or else its full name; undefined when not certain */
export function projectOfPrImage<P extends { code: string; name: string }>(text: string, projects: readonly P[]): P | undefined {
  const hay = normalizeSearch(text);
  if (!hay) return undefined;
  const byCode = projects.filter((p) => p.code.trim() && hay.includes(normalizeSearch(p.code)));
  if (byCode.length) return byCode.length === 1 ? byCode[0] : undefined;
  const byName = projects.filter((p) => {
    const n = normalizeSearch(p.name);
    return n.length >= 6 && (hay.includes(n) || (hay.length >= 6 && n.includes(hay)));
  });
  return byName.length === 1 ? byName[0] : undefined;
}
