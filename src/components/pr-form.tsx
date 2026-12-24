'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Lock, Plus, Trash2 } from 'lucide-react';
import { createPrAction, updatePrAction } from '@/app/(app)/pr/actions';
import { DateInput } from '@/components/date-input';
import { ItemCombobox } from '@/components/item-combobox';
import {
  AmountAndNet,
  BoxRow,
  DocPaper,
  MetaRow,
  PaperTh,
  SignatureRow,
  TotalsBox,
  VAT_MODE_LABEL,
  VendorBlock,
  paperBox,
  paperCell,
  paperInput,
  paperTableHead,
  paperTableRow,
  type CompanyHeader,
  type VendorRef,
} from '@/components/doc-paper';
import { computeDocTotals, D, formatMoneyDisplay, parseDecimalInput, type VatMode } from '@/domain/money';
import { duplicatesOfOutstanding, formatQty, type OutstandingPrLine } from '@/domain/pr-outstanding';
import { prFormKind, resolveFormText, type FormKind, type FormText } from '@/domain/form-templates';
import { LINE_KIND_LABEL, PR_TYPE_META, type PrLineKind, type PrType } from '@/domain/pr-type';
import { STOCK_CATEGORIES } from '@/domain/stock';
import { UNSORTED_GROUP, classifyItem, groupOfItemCode, groupsOfCategory } from '@/domain/item-groups';
import { detectItemType } from '@/domain/item-classify';
import type { BoqQtyOption } from '@/server/services/pr-boq';
import { SearchSelect } from '@/components/search-select';
import { PrImageButton } from '@/components/pr-image-button';
import { placePrImageLine, projectOfPrImage, type PrImageResult } from '@/domain/pr-image';

/** Value of the BOQ picker for a goods line that is not in the BOQ */
const OUTSIDE_BOQ = 'OUTSIDE';
/** BOQ box choice "อื่น" for goods of the อื่น category (tools, consumables): not in the BOQ, needs no reason */
const OTHER_BOQ = 'OTHER';
const BOQ_FREE_CATEGORY = 'อื่น';

/** A BOQ line's name as an item name: imported sheets often start sub-items with "- " */
const boqName = (description: string) => description.replace(/^\s*-\s*/, '').trim();
/** The name an item takes from its BOQ line; a BOQ line "อื่นๆ" does not say what is bought */
const itemNameOfBoq = (description: string) => (boqName(description) === UNSORTED_GROUP ? '' : boqName(description));

export interface PrItemOption {
  id: string;
  code: string;
  name: string;
  unitName: string;
  /** Work category kept on the item; the code's group wins when it has one */
  category?: string | null;
  /** Switched-off items stay for labels on older lines but are not offered */
  active?: boolean;
}

interface LineState {
  /** The saved PR line this row edits; absent on a new row */
  id?: string;
  /** A PO was opened from this line: purchasing's edit shows it but cannot change or remove it */
  locked?: boolean;
  kind: PrLineKind;
  itemId: string;
  description: string;
  detail: string;
  unitName: string;
  category: string;
  /** Item group under the category; goods only */
  group: string;
  /** BOQ line the goods line draws on, OUTSIDE_BOQ, or '' while not chosen */
  boq: string;
  qty: string;
  estUnitPrice: string;
  discount: string;
  /** When this line is needed; the goods form asks it per line */
  neededDate: string;
  note: string;
  /** Category and group were filled in from what was typed, not chosen; typing again may change them */
  autoType?: boolean;
  /** Filled in from a photo or PDF; can be taken out again in one go */
  fromImage?: boolean;
}

const emptyLine = (kind: PrLineKind): LineState => ({
  kind,
  itemId: '',
  description: '',
  detail: '',
  unitName: kind === 'LABOR' ? 'งาน' : 'ชิ้น',
  category: '',
  group: '',
  boq: '',
  qty: '1',
  estUnitPrice: '',
  discount: '',
  neededDate: '',
  note: '',
});

/** A typed number, or zero while the field is empty or half-typed */
function num(v: string) {
  const d = parseDecimalInput(v);
  return d && d.isFinite() ? d : D(0);
}

export interface PrFormExisting {
  id: string;
  number: string;
  prType: PrType;
  projectId: string;
  note: string;
  docDate: string | null;
  needBy: string | null;
  workEnd: string | null;
  vendorId: string | null;
  department: string;
  requesterText: string;
  deliveryPlace: string;
  paymentTerms: string;
  vatMode: VatMode;
  billDiscount: string;
  /** Purchasing correcting a PR waiting for approval or approved: it keeps its status, nothing is sent */
  purchasingEdit?: boolean;
  lines: {
    id?: string;
    /** A PO was opened from this line, so it cannot be changed */
    locked?: boolean;
    itemId: string | null;
    description: string;
    detail: string;
    lineKind: PrLineKind;
    unitName: string;
    category: string | null;
    itemGroup: string | null;
    boqLineId?: string | null;
    outsideBoq?: boolean;
    qty: string;
    estUnitPrice: string | null;
    discount: string;
    neededDate: string | null;
    note: string;
  }[];
}

/** An item cell, ruled in the PDF's line colour so the grid reads as on the printed form */
const td = 'border border-[#9db0c4] px-1 py-1';

/**
 * The requisition, laid out like the printed document. Three forms share it: goods without prices,
 * hired work with prices, and goods and work together. Goods lines read category, group, item,
 * quantity, unit.
 */
export function PrForm({
  prType: prTypeProp = 'GOODS',
  projects,
  items,
  vendors,
  company,
  currentUserName,
  today,
  existing,
  outstanding = [],
  boqOptions = [],
  forms,
}: {
  /** The words set for each form in the settings; the defaults when left out */
  forms?: Partial<Record<FormKind, FormText>>;
  /** Form for a new PR; an existing PR keeps its own */
  prType?: PrType;
  /** `location` is the site address; choosing the project fills the delivery place with it */
  projects: { id: string; code: string; name: string; location?: string }[];
  items: PrItemOption[];
  vendors: VendorRef[];
  company: CompanyHeader;
  currentUserName: string;
  today: string;
  existing?: PrFormExisting;
  /** Lines of open PRs not received in full; a line asking for the same thing again is pointed out */
  outstanding?: OutstandingPrLine[];
  /** BOQ material lines goods can be asked against, with what approved PRs already ask for */
  boqOptions?: BoqQtyOption[];
}) {
  const router = useRouter();
  const purchasingEdit = Boolean(existing?.purchasingEdit);
  const prType = existing?.prType ?? prTypeProp;
  const meta = PR_TYPE_META[prType];
  const formText = forms?.[prFormKind(prType)] ?? resolveFormText(prFormKind(prType));
  const priced = meta.priced;
  const hasWork = prType !== 'GOODS';
  const kinds: PrLineKind[] = prType === 'GOODS' ? ['GOODS'] : prType === 'LABOR' ? ['LABOR'] : ['GOODS', 'LABOR'];
  /** The goods form asks when each line is needed; the forms with work keep one date in the header */
  const perLineDate = prType === 'GOODS';

  const [projectId, setProjectId] = useState(existing?.projectId ?? '');
  const [docDate, setDocDate] = useState(existing?.docDate ?? today);
  // Older PRs kept the date per line; the earliest one becomes the header date
  const [needBy, setNeedBy] = useState(
    existing?.needBy ?? existing?.lines.map((l) => l.neededDate).filter((d): d is string => !!d).sort()[0] ?? '',
  );
  const [workEnd, setWorkEnd] = useState(existing?.workEnd ?? '');
  const [vendorId, setVendorId] = useState(existing?.vendorId ?? '');
  const [department, setDepartment] = useState(existing?.department ?? '');
  const [requester, setRequester] = useState(existing?.requesterText || currentUserName);
  const [deliveryPlace, setDeliveryPlace] = useState(existing?.deliveryPlace ?? '');
  const [note, setNote] = useState(existing?.note ?? '');
  const [paymentTerms, setPaymentTerms] = useState(existing?.paymentTerms ?? '');
  const [vatMode, setVatMode] = useState<VatMode>(existing?.vatMode ?? (prType === 'LABOR' ? 'NONE' : 'EXCLUSIVE'));
  const [billDiscount, setBillDiscount] = useState(existing && Number(existing.billDiscount) ? String(Number(existing.billDiscount)) : '');
  const [lines, setLines] = useState<LineState[]>(
    existing?.lines.map((l) => ({
      id: l.id,
      locked: l.locked,
      // A PR keeps its form, so a line of the other kind cannot exist outside the combined form
      kind: prType === 'GOODS' ? 'GOODS' : prType === 'LABOR' ? 'LABOR' : l.lineKind,
      itemId: l.itemId ?? '',
      description: l.description,
      detail: l.detail ?? '',
      unitName: l.unitName,
      category: l.category ?? '',
      group: l.itemGroup ?? '',
      boq: l.boqLineId ?? (l.outsideBoq ? OUTSIDE_BOQ : l.lineKind === 'GOODS' && l.category === BOQ_FREE_CATEGORY ? OTHER_BOQ : ''),
      qty: String(Number(l.qty)),
      estUnitPrice: l.estUnitPrice ? String(Number(l.estUnitPrice)) : '',
      discount: Number(l.discount) ? String(Number(l.discount)) : '',
      // PRs written while the date sat in the header carry it there
      neededDate: l.neededDate ?? existing.needBy ?? '',
      note: l.note ?? '',
    })) ?? kinds.map(emptyLine),
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [readingImage, setReadingImage] = useState(false);
  /** Notes from the last file read, shown until closed */
  const [imageNotes, setImageNotes] = useState<string[] | null>(null);

  const pickableItems = items.filter((i) => i.active !== false);
  /** Items of the line's group, else of its category; the whole register when neither narrows it */
  const itemsFor = (line: LineState) => {
    // A guessed category only ranks; it must not hide the item that was meant
    if (line.autoType) return pickableItems;
    if (line.group) {
      const inGroup = pickableItems.filter((i) => groupOfItemCode(i.code)?.name === line.group && classifyItem(i).category === line.category);
      if (inGroup.length > 0) return inGroup;
    }
    if (line.category) {
      const inCategory = pickableItems.filter((i) => classifyItem(i).category === line.category);
      if (inCategory.length > 0) return inCategory;
    }
    return pickableItems;
  };
  const itemLabel = (id: string) => {
    const it = items.find((i) => i.id === id);
    return it ? `${it.code} - ${it.name}` : '';
  };
  const setLine = (idx: number, patch: Partial<LineState>) => setLines((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  /**
   * Category (and group, for goods) read from what was typed: the register first, then words in the
   * name (สังกะสี → งานหลังคา). Only fills a line whose category was not chosen by hand.
   */
  const autoPlace = (line: LineState, text: string): Partial<LineState> => {
    if (line.category && !line.autoType) return {};
    const found = detectItemType(text, pickableItems);
    if (!found) return line.autoType ? { category: '', group: '', autoType: false } : {};
    return {
      category: found.category,
      group: line.kind === 'LABOR' ? line.group : found.group,
      autoType: true,
      boq: boqInCategory(line, found.category),
    };
  };
  /** Register items of the same kind as the typed name (its group, else its category), for close matches */
  const relatedItems = (text: string) => {
    const found = detectItemType(text, pickableItems);
    if (!found) return [];
    return pickableItems.filter((i) => {
      const c = classifyItem(i);
      return c.category === found.category && (!found.group || !c.group || c.group === found.group);
    });
  };
  /** Line of what the system read from the typed name */
  const autoNote = (line: LineState) =>
    line.autoType && line.category ? (
      <p className="mt-0.5 text-[11px] text-emerald-700" aria-live="polite">
        ระบบตรวจพบประเภท: {line.category}
        {line.group ? ` › ${line.group}` : ''} (เปลี่ยนได้ที่ช่องหมวด)
      </p>
    ) : null;
  const amountOf = (l: LineState) => num(l.qty).times(num(l.estUnitPrice)).minus(num(l.discount));

  const totals = useMemo(
    () =>
      computeDocTotals({
        vatMode,
        billDiscount: priced ? num(billDiscount) : D(0),
        shipping: D(0),
        lines: lines.map((l) => ({ qty: num(l.qty), unitPrice: priced ? num(l.estUnitPrice) : D(0), discount: priced ? num(l.discount) : D(0) })),
      }),
    [lines, billDiscount, vatMode, priced],
  );
  const subtotalOf = (kind: PrLineKind) => lines.filter((l) => l.kind === kind).reduce((s, l) => s.plus(amountOf(l)), D(0));

  // Per line: what earlier PRs of this project asked for and are still waiting on (goods only)
  const repeats = useMemo(
    () => lines.map((l) => (l.kind === 'GOODS' ? duplicatesOfOutstanding(l, outstanding, { projectId, exceptPrId: existing?.id }) : [])),
    [lines, outstanding, projectId, existing?.id],
  );
  // BOQ of the chosen project; once it has one, every goods line names its BOQ line or "นอก BOQ"
  const projectBoq = useMemo(() => boqOptions.filter((o) => o.projectId === projectId), [boqOptions, projectId]);
  const hasBoq = projectBoq.length > 0;
  /**
   * BOQ lines a goods line of this category may pick: the BOQ groups of that category, and groups whose
   * name names no category (so nothing in the BOQ is out of reach)
   */
  const boqFor = (category: string) => projectBoq.filter((o) => o.category === category || o.category === null);
  /**
   * BOQ choice of a line once its category changes: "นอก BOQ" and a BOQ line of that category stay;
   * goods of the อื่น category start on "อื่น"; anything else is chosen again
   */
  const boqInCategory = (line: LineState, category: string) => {
    if (line.boq === OUTSIDE_BOQ || (line.boq && boqFor(category).some((o) => o.id === line.boq))) return line.boq;
    return line.kind === 'GOODS' && category === BOQ_FREE_CATEGORY ? OTHER_BOQ : '';
  };
  /** The picker's sections: consecutive lines under the same major group of the BOQ */
  const groupBoq = (options: BoqQtyOption[]) => {
    const groups: { label: string; options: BoqQtyOption[] }[] = [];
    for (const o of options) {
      const last = groups.at(-1);
      if (last && last.label === o.group) last.options.push(o);
      else groups.push({ label: o.group, options: [o] });
    }
    return groups;
  };
  /** The line's BOQ choice while it belongs to the chosen project */
  const boqOf = (l: LineState) =>
    hasBoq && (l.boq === OUTSIDE_BOQ || (l.boq === OTHER_BOQ && l.category === BOQ_FREE_CATEGORY) || projectBoq.some((o) => o.id === l.boq)) ? l.boq : '';
  /** The line's chosen BOQ line, when it names one */
  const boqLineOf = (l: LineState) => {
    const b = boqOf(l);
    return b && b !== OUTSIDE_BOQ && b !== OTHER_BOQ ? b : '';
  };
  /** Per BOQ line: what this PR asks for and how much of it is beyond the BOQ quantity */
  const boqUse = useMemo(() => {
    const use = new Map<string, { option: BoqQtyOption; thisPr: number; over: number }>();
    for (const l of lines) {
      const option = l.kind === 'GOODS' ? projectBoq.find((o) => o.id === l.boq) : undefined;
      if (!option) continue;
      const u = use.get(option.id) ?? { option, thisPr: 0, over: 0 };
      u.thisPr += num(l.qty).toNumber();
      use.set(option.id, u);
    }
    for (const u of use.values()) u.over = Math.min(u.thisPr, Math.max(0, u.option.requested + u.thisPr - u.option.qty));
    return use;
  }, [lines, projectBoq]);
  const overBoq = [...boqUse.values()].filter((u) => u.over > 0);
  const outsideCount = lines.filter((l) => l.kind === 'GOODS' && boqOf(l) === OUTSIDE_BOQ).length;
  const repeatedLines = repeats.filter((r) => r.length > 0).length;
  const repeatedPrs = [...new Map(repeats.flat().map((o) => [o.prId, o.prNumber])).entries()];

  function handleSave(submitNow: boolean) {
    if (!projectId) {
      setError('กรุณาเลือกโครงการ');
      return;
    }
    const unnamed = lines.findIndex((l) => !l.description.trim());
    if (unnamed >= 0) {
      setError(`กรุณากรอกชื่อรายการ${lines[unnamed]!.kind === 'LABOR' ? 'งาน' : 'สินค้า'}ให้ครบ`);
      return;
    }
    const missing = lines.findIndex((l) => !l.category);
    if (missing >= 0) {
      setError(`กรุณาเลือกหมวดหมู่ของรายการ "${lines[missing]!.description}"`);
      return;
    }
    // Drafts may wait; a PR sent for approval names the BOQ line of every goods line
    const noBoq = submitNow && hasBoq ? lines.find((l) => l.kind === 'GOODS' && !boqOf(l)) : undefined;
    if (noBoq) {
      setError(`กรุณาเลือกรายการ BOQ ของ "${noBoq.description}" หรือเลือก "นอก BOQ"`);
      return;
    }
    const unpriced = lines.find((l) => l.kind === 'LABOR' && !num(l.estUnitPrice).gt(0));
    if (unpriced) {
      setError(`กรุณาระบุราคาค่าจ้างของรายการ "${unpriced.description}"`);
      return;
    }
    setError(null);
    // The header keeps the earliest date of the lines, for anything that reads one date per PR
    const firstNeeded = lines.map((l) => l.neededDate).filter(Boolean).sort()[0] ?? '';
    const header = {
      prType,
      note,
      docDate: docDate || null,
      needBy: (perLineDate ? firstNeeded : needBy) || null,
      workEnd: hasWork ? workEnd || null : null,
      vendorId: vendorId || null,
      department,
      requesterName: requester,
      deliveryPlace,
      paymentTerms: priced ? paymentTerms : '',
      vatMode,
      billDiscount: priced ? billDiscount || '0' : '0',
      submitNow,
      lines: lines.map((l) => ({
        ...(l.id ? { id: l.id } : {}),
        lineKind: l.kind,
        itemId: l.kind === 'GOODS' ? l.itemId || null : null,
        description: l.description,
        detail: l.detail,
        unitName: l.unitName,
        category: l.category || null,
        itemGroup: l.group || null,
        boqLineId: l.kind === 'GOODS' && boqLineOf(l) ? boqLineOf(l) : null,
        outsideBoq: l.kind === 'GOODS' && boqOf(l) === OUTSIDE_BOQ,
        qty: l.qty,
        estUnitPrice: priced ? l.estUnitPrice || null : null,
        discount: priced ? l.discount || '0' : '0',
        neededDate: (perLineDate ? l.neededDate : needBy) || null,
        note: l.note,
      })),
    };
    startTransition(async () => {
      const r = existing ? await updatePrAction(existing.id, header) : await createPrAction({ projectId, ...header });
      // Success redirects; only a refusal comes back
      if (r && !r.ok) setError(r.error);
    });
  }

  /** Category picker of a line; choosing another category drops a group that is not under it */
  const categoryCell = (line: LineState, idx: number, n: number, work: boolean) => (
    <td className={td}>
      <select
        value={line.category}
        onChange={(e) => {
          const category = e.target.value;
          // A BOQ line outside the new category no longer fits the line
          setLine(idx, {
            category,
            autoType: false,
            group: groupsOfCategory(category).some((g) => g.name === line.group) ? line.group : '',
            boq: boqInCategory(line, category),
          });
        }}
        aria-label={`หมวด${work ? 'หมู่งาน' : 'รายการ'}ที่ ${n + 1}`}
        aria-invalid={!line.category}
        className={`${paperCell} text-xs ${line.category ? '' : 'border-amber-400'}`}
      >
        <option value="">-- เลือกหมวด --</option>
        {STOCK_CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
    </td>
  );

  /** BOQ picker of a goods line, with what the BOQ allows and whether this PR goes beyond it */
  const boqCell = (line: LineState, idx: number, n: number) => {
    if (!projectId) return <p className="px-1.5 py-1 text-xs text-slate-400">เลือกโครงการก่อน</p>;
    if (!hasBoq) return <p className="px-1.5 py-1 text-xs text-slate-400">โครงการนี้ยังไม่มี BOQ</p>;
    const chosen = boqOf(line);
    const use = boqLineOf(line) ? boqUse.get(chosen) : undefined;
    // The category locks the picker to its own BOQ groups
    const options = line.category ? boqFor(line.category) : [];
    return (
      <>
        <SearchSelect
          value={chosen}
          disabled={!line.category}
          onChange={(e) => {
            const value = e.target.value;
            const option = projectBoq.find((o) => o.id === value);
            const previous = projectBoq.find((o) => o.id === line.boq);
            // The item takes the BOQ line's name, unless someone wrote their own
            const named = !line.description.trim() || (previous && line.description === itemNameOfBoq(previous.description));
            setLine(idx, {
              boq: value,
              // Quantities are counted in the BOQ's unit
              ...(option?.unit ? { unitName: option.unit } : {}),
              ...(option && named ? { description: itemNameOfBoq(option.description), itemId: '' } : {}),
            });
          }}
          aria-label={`รายการ BOQ ที่ ${n + 1}`}
          aria-invalid={!chosen}
          className={`${paperCell} text-xs disabled:bg-slate-50 disabled:text-slate-400 ${chosen ? '' : 'border-amber-400'}`}
        >
          <option value="">{line.category ? '-- เลือกรายการ BOQ --' : 'เลือกหมวดก่อน'}</option>
          {groupBoq(options).map((g, i) => (
            <optgroup key={`${i}-${g.label}`} label={g.label}>
              {g.options.map((o) => (
                <option key={o.id} value={o.id}>
                  {[o.no, boqName(o.description)].filter(Boolean).join(' ')}
                </option>
              ))}
            </optgroup>
          ))}
          {line.category === BOQ_FREE_CATEGORY && <option value={OTHER_BOQ} data-pinned>อื่น</option>}
          <option value={OUTSIDE_BOQ} data-pinned>นอก BOQ</option>
        </SearchSelect>
        {line.category && options.length === 0 && (
          <p className="mt-1 px-1 text-[11px] text-slate-500">BOQ ไม่มีรายการในหมวดนี้</p>
        )}
        {use && (
          <p className="mt-1 px-1 text-[11px] text-slate-500">
            BOQ {formatQty(use.option.qty)} {use.option.unit} · ขอแล้ว {formatQty(use.option.requested)} · เหลือ{' '}
            {formatQty(Math.max(0, use.option.remaining))}
          </p>
        )}
        {use && use.over > 0 && (
          <p className="mt-0.5 px-1 text-[11px] font-semibold text-red-600">
            เกิน BOQ {formatQty(use.over)} {use.option.unit}
          </p>
        )}
        {chosen === OUTSIDE_BOQ && <p className="mt-1 px-1 text-[11px] font-semibold text-orange-600">ไม่มีใน BOQ</p>}
        {chosen === OTHER_BOQ && <p className="mt-1 px-1 text-[11px] text-slate-500">ของอื่นนอก BOQ ไม่ต้องใส่เหตุผล</p>}
      </>
    );
  };

  /** The line table of one kind; in the combined form there is one for goods and one for work */
  const table = (kind: PrLineKind) => {
    const rows = lines.map((line, idx) => ({ line, idx })).filter((r) => r.line.kind === kind);
    const work = kind === 'LABOR';
    return (
      <div className="overflow-x-auto" key={kind}>
        {prType === 'GOODS_AND_LABOR' && (
          <p className="mb-1.5 text-sm font-bold text-slate-800">
            ส่วนที่ {work ? 2 : 1} · {LINE_KIND_LABEL[kind]}
          </p>
        )}
        <table className={`w-full border-collapse text-sm ${work ? 'min-w-[1160px]' : priced ? 'min-w-[1420px]' : 'min-w-[1160px]'}`}>
          <thead className={paperTableHead}>
            <tr>
              <PaperTh th="ลำดับ" en="Item" className="w-12" />
              {/* Both tables read category > group > line */}
              <PaperTh th={work ? 'หมวดหมู่ *' : 'หมวด *'} en="Category" className={perLineDate ? 'w-36' : 'w-40'} />
              <PaperTh th="กลุ่ม" en="Group" className={perLineDate ? 'w-40' : 'w-44'} />
              {/* Goods draw on the BOQ, picked before the item itself; hired work is paid through milestones */}
              {!work && <PaperTh th={`รายการ BOQ${hasBoq ? ' *' : ''}`} en="BOQ No." className="w-60" />}
              <PaperTh th={work ? 'รายการงาน / ขอบเขตงาน' : 'รายการ'} en="Description" />
              <PaperTh th={work ? 'ปริมาณ' : 'จำนวน'} en="Quantity" className="w-24" />
              <PaperTh th="หน่วย" en="Unit" className="w-20" />
              {perLineDate && <PaperTh th="กำหนดใช้/รับของ" en="Required Date" className="w-32" />}
              {priced && (
                <>
                  <PaperTh th={work ? 'ค่าจ้างต่อหน่วย *' : 'ราคา/หน่วย'} en="Unit Price" className="w-28" />
                  <PaperTh th="ส่วนลด" en="Discount" className="w-24" />
                  <PaperTh th="จำนวนเงิน" en="Amount" className="w-28" />
                </>
              )}
              <th className="w-8 border border-[#1668a8]" aria-label="ลบ" />
            </tr>
          </thead>
          <tbody>
            {rows.map(({ line, idx }, n) => line.locked ? (
              <tr key={idx} className={`${paperTableRow} bg-slate-50 text-slate-600`} aria-label={`รายการที่ ${n + 1} เปิด PO แล้ว แก้ไขไม่ได้`}>
                <td className="border border-[#9db0c4] px-2 py-2 text-center text-slate-500">{n + 1}</td>
                <td className="border border-[#9db0c4] px-2 py-2 text-xs">{line.category || '-'}</td>
                <td className="border border-[#9db0c4] px-2 py-2 text-xs">{line.group || '-'}</td>
                {!work && <td className="border border-[#9db0c4] px-2 py-2 text-xs">{line.boq === OUTSIDE_BOQ ? 'นอก BOQ' : line.boq === OTHER_BOQ ? 'อื่น' : projectBoq.find((o) => o.id === line.boq)?.description ?? '-'}</td>}
                <td className="border border-[#9db0c4] px-2 py-2">
                  <p className="font-medium text-slate-800">{line.description}</p>
                  {line.detail && <p className="text-xs text-slate-500">{line.detail}</p>}
                  <p className="mt-1 inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">
                    <Lock className="h-3 w-3" /> เปิด PO แล้ว · แก้ไข/ลบไม่ได้
                  </p>
                </td>
                <td className="border border-[#9db0c4] px-2 py-2 text-right">{line.qty}</td>
                <td className="border border-[#9db0c4] px-2 py-2">{line.unitName}</td>
                {perLineDate && <td className="border border-[#9db0c4] px-2 py-2 text-xs">{line.neededDate || '-'}</td>}
                {priced && (
                  <>
                    <td className="border border-[#9db0c4] px-2 py-2 text-right">{line.estUnitPrice || '-'}</td>
                    <td className="border border-[#9db0c4] px-2 py-2 text-right">{line.discount || '-'}</td>
                    <td className="border border-[#9db0c4] px-2 py-2 text-right font-medium">{formatMoneyDisplay(amountOf(line).toFixed(2))}</td>
                  </>
                )}
                <td className="border border-[#9db0c4] px-1 py-2 text-center text-slate-400">
                  <Lock className="mx-auto h-4 w-4" aria-hidden />
                </td>
              </tr>
            ) : (
              <tr key={idx} className={paperTableRow}>
                <td className="border border-[#9db0c4] px-2 py-2 text-center text-slate-500">{n + 1}</td>
                {categoryCell(line, idx, n, work)}
                <td className={td}>
                  <select
                    value={line.group}
                    onChange={(e) => setLine(idx, { group: e.target.value, autoType: false })}
                    disabled={!line.category}
                    aria-label={`กลุ่ม${work ? 'งาน' : 'รายการ'}ที่ ${n + 1}`}
                    className={`${paperCell} text-xs disabled:bg-slate-50 disabled:text-slate-400`}
                  >
                    <option value="">{line.category ? '-- เลือกกลุ่ม --' : 'เลือกหมวดก่อน'}</option>
                    {groupsOfCategory(line.category).map((g) => (
                      <option key={g.code} value={g.name}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </td>
                {!work && <td className={td}>{boqCell(line, idx, n)}</td>}
                <td className={td}>
                  {work ? (
                    <input
                      value={line.description}
                      onChange={(e) => setLine(idx, { description: e.target.value, ...autoPlace(line, e.target.value) })}
                      placeholder="เช่น ค่าแรงก่ออิฐฉาบปูน, จ้างเดินท่อประปา"
                      aria-label={`รายการงานที่ ${n + 1}`}
                      className={`${paperCell} font-medium`}
                    />
                  ) : (
                    <ItemCombobox
                      items={itemsFor(line)}
                      related={relatedItems}
                      selectedId={line.itemId}
                      value={line.itemId ? itemLabel(line.itemId) : line.description}
                      // Typing is free text: it becomes the item name and drops any picked item
                      onType={(text) => setLine(idx, { itemId: '', description: text, ...autoPlace(line, text) })}
                      onPick={(chosen) => {
                        const item = items.find((it) => it.id === chosen.id);
                        // The register knows where the item belongs; keep what was chosen when it does not
                        const placed = item ? classifyItem(item) : null;
                        setLine(idx, {
                          itemId: chosen.id,
                          description: chosen.name,
                          unitName: item?.unitName || line.unitName,
                          category: placed?.category || line.category,
                          group: placed?.category ? placed.group : line.group,
                          // The register decided; the line is no longer a guess
                          autoType: placed?.category ? false : line.autoType,
                        });
                      }}
                    />
                  )}
                  {autoNote(line)}
                  <textarea
                    value={line.detail}
                    onChange={(e) => setLine(idx, { detail: e.target.value })}
                    placeholder={work ? 'รายละเอียดงาน / พื้นที่ทำงาน' : 'รายละเอียด'}
                    rows={1}
                    aria-label={`รายละเอียด${work ? 'งาน' : 'รายการ'}ที่ ${n + 1}`}
                    className={`${paperCell} mt-1 resize-y text-xs text-slate-600`}
                  />
                  {repeats[idx]!.length > 0 && (
                    <ul className="mt-1 space-y-0.5 rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-900" aria-label={`ยอดค้างรับของรายการที่ ${n + 1}`}>
                      {repeats[idx]!.map((o) => (
                        <li key={o.prLineId}>
                          ยังค้างรับ{' '}
                          <strong>
                            {formatQty(o.outstandingQty)} {o.unitName}
                          </strong>{' '}
                          จาก{' '}
                          <a href={`/pr/${o.prId}`} target="_blank" rel="noreferrer" className="font-semibold underline">
                            {o.prNumber}
                          </a>{' '}
                          (ขอ {formatQty(o.qty)} รับแล้ว {formatQty(o.receivedQty)})
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
                <td className={td}>
                  <input type="number" step="0.001" min={0} value={line.qty} onChange={(e) => setLine(idx, { qty: e.target.value })} aria-label={`${work ? 'ปริมาณงาน' : 'จำนวนรายการ'}ที่ ${n + 1}`} className={`${paperCell} text-right`} />
                </td>
                <td className={td}>
                  <input
                    value={line.unitName}
                    onChange={(e) => setLine(idx, { unitName: e.target.value })}
                    list={work ? 'pr-work-units' : undefined}
                    // A line on a BOQ line counts in the BOQ's unit
                    readOnly={!work && !!boqLineOf(line)}
                    title={!work && !!boqLineOf(line) ? 'ใช้หน่วยตาม BOQ' : undefined}
                    aria-label={`หน่วย${work ? 'งาน' : 'รายการ'}ที่ ${n + 1}`}
                    className={`${paperCell} read-only:bg-slate-50 read-only:text-slate-600`}
                  />
                </td>
                {perLineDate && (
                  <td className={td}>
                    <DateInput value={line.neededDate} onChange={(e) => setLine(idx, { neededDate: e.target.value })} aria-label={`กำหนดใช้/รับของรายการที่ ${n + 1}`} className={paperCell} />
                  </td>
                )}
                {priced && (
                  <>
                    <td className={td}>
                      <input
                        type="number"
                        step="0.01"
                        min={0}
                        value={line.estUnitPrice}
                        onChange={(e) => setLine(idx, { estUnitPrice: e.target.value })}
                        placeholder="0.00"
                        aria-label={`${work ? 'ค่าจ้างต่อหน่วยงาน' : 'ราคาต่อหน่วยรายการ'}ที่ ${n + 1}`}
                        className={`${paperCell} text-right ${work && !num(line.estUnitPrice).gt(0) ? 'border-amber-400' : ''}`}
                      />
                    </td>
                    <td className={td}>
                      <input type="number" step="0.01" min={0} value={line.discount} onChange={(e) => setLine(idx, { discount: e.target.value })} placeholder="0.00" aria-label={`ส่วนลด${work ? 'งาน' : 'รายการ'}ที่ ${n + 1}`} className={`${paperCell} text-right`} />
                    </td>
                    <td className="border border-[#9db0c4] px-2 py-2 text-right font-medium">{formatMoneyDisplay(amountOf(line).toFixed(2))}</td>
                  </>
                )}
                <td className="border border-[#9db0c4] px-1 py-2 text-center">
                  {rows.length > 1 && (
                    <button type="button" onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))} className="text-slate-400 hover:text-red-600" title={`ลบ${work ? 'งาน' : 'รายการ'}ที่ ${n + 1}`}>
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          {priced && prType === 'GOODS_AND_LABOR' && (
            <tfoot>
              <tr className="bg-slate-50 text-sm font-semibold">
                <td colSpan={work ? 8 : 9} className="border border-[#9db0c4] px-2 py-1.5 text-right">
                  รวม{work ? 'ค่าจ้าง / ค่าแรง' : 'ค่าสินค้า / วัสดุ'}
                </td>
                <td className="border border-[#9db0c4] px-2 py-1.5 text-right">{formatMoneyDisplay(subtotalOf(kind).toFixed(2))}</td>
                <td className="border border-[#9db0c4]" />
              </tr>
            </tfoot>
          )}
        </table>
        <button
          type="button"
          // A new line starts on the date of the one above it; most of a requisition is needed together
          onClick={() => setLines((prev) => [...prev, { ...emptyLine(kind), neededDate: prev.filter((l) => l.kind === kind).at(-1)?.neededDate ?? '' }])}
          className="mt-2 inline-flex items-center gap-1 rounded-lg border border-dashed border-[#1668a8] px-3 py-1.5 text-xs font-medium text-[#1668a8] hover:bg-[#eaf2fa]"
        >
          <Plus className="h-3.5 w-3.5" /> {work ? 'เพิ่มรายการงาน' : 'เพิ่มรายการ'}
        </button>
        {!work && (overBoq.length > 0 || outsideCount > 0) && (
          <div role="status" className="mt-3 rounded-lg border border-orange-300 bg-orange-50 px-3 py-2 text-xs text-orange-900">
            <p className="font-semibold">ใบขอซื้อนี้ขอเกิน BOQ: หลัง PM อนุมัติแล้ว ต้องให้เจ้าของอนุมัติอีกขั้น</p>
            <ul className="mt-1 list-disc pl-5">
              {overBoq.map((u) => (
                <li key={u.option.id}>
                  {[u.option.no, u.option.description].filter(Boolean).join(' ')}: เกิน {formatQty(u.over)} {u.option.unit} (BOQ{' '}
                  {formatQty(u.option.qty)} · ขอแล้ว {formatQty(u.option.requested)} · ใบนี้ {formatQty(u.thisPr)})
                </li>
              ))}
              {outsideCount > 0 && <li>นอก BOQ {outsideCount} รายการ</li>}
            </ul>
          </div>
        )}
      </div>
    );
  };

  /**
   * Choosing a project fills the delivery place with the project's site address, or its name when
   * no address is on file. A place the user
   * typed themselves stays; one filled from the previous project follows the new project.
   */
  // A project with no site address on file delivers to the project itself, by name
  const siteOf = (pid: string) => {
    const p = projects.find((x) => x.id === pid);
    return p ? p.location?.trim() || p.name : '';
  };
  const pickProject = (id: string) => {
    if (!deliveryPlace.trim() || deliveryPlace === siteOf(projectId)) setDeliveryPlace(siteOf(id));
    setProjectId(id);
  };

  /** Each section of the form keeps at least one row to type in */
  const withEveryKind = (list: LineState[]) => [...list, ...kinds.filter((k) => !list.some((l) => l.kind === k)).map(emptyLine)];
  /**
   * Fills the form from a photo or PDF of a request. Lines are added after those already filled in;
   * header fields someone chose or typed stay as they are.
   */
  const fillFromFile = (r: PrImageResult) => {
    const notes = [...r.warnings];
    const usable = r.lines.filter((l) => kinds.includes(l.kind));
    const leftOut = r.lines.length - usable.length;
    if (leftOut) {
      const why = `ในไฟล์มีค่าแรง ${leftOut} รายการ ไม่ได้เติมให้ เพราะแบบฟอร์มนี้ใช้ขอซื้อสินค้าอย่างเดียว ให้ใช้แบบฟอร์ม "${PR_TYPE_META.GOODS_AND_LABOR.label}"`;
      if (!usable.length) {
        setError(why);
        return;
      }
      notes.unshift(why);
    }
    const named = projectOfPrImage(r.project, projects);
    if (!projectId && !existing) {
      if (named) pickProject(named.id);
      else if (r.project) notes.unshift(`ในไฟล์เขียนโครงการ "${r.project}" ระบบหาไม่พบ กรุณาเลือกโครงการเอง`);
    } else if (named && named.id !== projectId) {
      notes.unshift(`ในไฟล์เป็นโครงการ ${named.code} ไม่ตรงกับโครงการที่เลือกไว้ กรุณาตรวจ`);
    }
    if (r.deliveryPlace && (!deliveryPlace.trim() || deliveryPlace === siteOf(projectId))) setDeliveryPlace(r.deliveryPlace);
    // Only the goods form asks who takes delivery; the others ask who requests
    if (r.receiver && prType === 'GOODS' && (!requester.trim() || requester === currentUserName)) setRequester(r.receiver);
    if (!perLineDate && r.neededDate && !needBy) setNeedBy(r.neededDate);
    const read = usable.map((l): LineState => {
      const placed = placePrImageLine(l, pickableItems);
      return {
        ...emptyLine(l.kind),
        ...placed,
        estUnitPrice: priced ? placed.estUnitPrice : '',
        // The requester still picks the BOQ line; only goods outside the BOQ's scope have a fixed answer
        boq: placed.kind === 'GOODS' && placed.category === BOQ_FREE_CATEGORY ? OTHER_BOQ : '',
        neededDate: perLineDate ? r.neededDate : '',
        fromImage: true,
      };
    });
    const noQty = read.filter((l) => !l.qty).map((l) => l.description);
    if (noQty.length) notes.unshift(`ยังไม่มีจำนวน กรุณาใส่เอง: ${noQty.join(', ')}`);
    if (priced) {
      const noWage = read.filter((l) => l.kind === 'LABOR' && !l.estUnitPrice).map((l) => l.description);
      if (noWage.length) notes.unshift(`ยังไม่มีค่าจ้าง กรุณาใส่เอง: ${noWage.join(', ')}`);
      for (const kind of kinds) {
        if (!read.some((l) => l.kind === kind)) notes.push(`ไม่พบรายการ${LINE_KIND_LABEL[kind]}ในไฟล์`);
      }
    }
    // The blank first row of a new form makes way for what was read
    setLines((prev) => withEveryKind([...prev.filter((l) => l.id || l.description.trim() || l.category), ...read]));
    setImageNotes([`เติมจากไฟล์แล้ว ${read.length} รายการ กรุณาตรวจชื่อ จำนวน${priced ? ' หน่วย และราคา' : ' และหน่วย'}ก่อนส่ง`, ...notes]);
  };
  const removeImageLines = () => {
    setLines((prev) => withEveryKind(prev.filter((l) => !l.fromImage)));
    setImageNotes(null);
  };

  /** The project of a new PR; fixed once the PR is saved */
  const projectPicker = (
    <SearchSelect
      disabled={Boolean(existing)}
      value={projectId}
      onChange={(e) => pickProject(e.target.value)}
      aria-label="โครงการ"
      className={`${paperInput} font-semibold disabled:text-slate-500`}
    >
      <option value="">เลือกโครงการ</option>
      {projects.map((p) => (
        <option key={p.id} value={p.id}>
          {p.code} - {p.name}
        </option>
      ))}
    </SearchSelect>
  );

  return (
    <div className="space-y-4">
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-end gap-2 rounded-lg border border-slate-200 bg-white/95 px-3 py-2 backdrop-blur">
        <span className="mr-auto rounded-full bg-blue-50 px-3 py-1 text-xs font-semibold text-brand">แบบฟอร์ม: {meta.label}</span>
        {error && (
          <p role="alert" className="text-xs font-medium text-red-600">
            {error}
          </p>
        )}
        {prType !== 'LABOR' && !purchasingEdit && (
          <PrImageButton disabled={pending} onRead={fillFromFile} onError={setError} onBusy={setReadingImage} />
        )}
        <button
          type="button"
          onClick={() => router.back()}
          className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          ยกเลิก
        </button>
        {purchasingEdit ? (
          <button
            type="button"
            disabled={pending}
            onClick={() => handleSave(false)}
            className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
          >
            {pending ? 'กำลังบันทึก...' : 'บันทึกการแก้ไข (จัดซื้อ)'}
          </button>
        ) : (
        <>
        <button
          type="button"
          disabled={pending || readingImage}
          onClick={() => handleSave(false)}
          className="rounded-lg border border-brand bg-white px-4 py-2 text-sm font-medium text-brand hover:bg-blue-50 disabled:opacity-50"
        >
          บันทึกร่าง
        </button>
        <button
          type="button"
          disabled={pending || readingImage}
          onClick={() => handleSave(true)}
          className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
        >
          {pending ? 'กำลังบันทึก...' : existing ? 'บันทึกและส่งขออนุมัติ' : 'สร้างเอกสารและส่งขออนุมัติ'}
        </button>
        </>
        )}
      </div>

      {imageNotes && (
        <div role="status" className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-slate-800">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="font-semibold">{imageNotes[0]}</p>
            <div className="flex gap-3 text-xs font-medium">
              <button type="button" onClick={removeImageLines} className="text-red-600 hover:underline">
                ลบรายการที่เติมจากไฟล์
              </button>
              <button type="button" onClick={() => setImageNotes(null)} className="text-slate-600 hover:underline">
                ปิดข้อความ
              </button>
            </div>
          </div>
          {imageNotes.length > 1 && (
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
              {imageNotes.slice(1).map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {repeatedLines > 0 && (
        <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <p className="font-semibold">
            มี {repeatedLines} รายการในใบนี้ที่ขอซื้อไว้แล้วและยังได้รับไม่ครบ จากใบขอซื้อเลขที่{' '}
            {repeatedPrs.map(([id, number], i) => (
              <span key={id}>
                {i > 0 && ', '}
                <a href={`/pr/${id}`} target="_blank" rel="noreferrer" className="underline">
                  {number}
                </a>
              </span>
            ))}
          </p>
          <p className="mt-0.5 text-xs">ดูยอดค้างรับใต้แต่ละรายการ ถ้าของเดิมกำลังจะมาส่ง อาจไม่ต้องขอซื้อซ้ำ ระบบไม่ได้ห้ามบันทึก</p>
        </div>
      )}

      <datalist id="pr-work-units">
        {['งาน', 'ตร.ม.', 'ม.', 'จุด', 'ชุด', 'วัน', 'คน-วัน', 'เหมา'].map((u) => (
          <option key={u} value={u} />
        ))}
      </datalist>

      <DocPaper
        company={company}
        titleTh={formText.titleTh}
        titleEn={formText.titleEn}
        // As on the printed PR and PO: the form's name and number box beside the company
        titleInLetterhead
        meta={
          <>
            <MetaRow label="เลขที่:">
              <input value={existing?.number ?? 'ออกเลขอัตโนมัติเมื่อบันทึก'} readOnly className={`${paperInput} text-slate-500`} />
            </MetaRow>
            <MetaRow label="แบบฟอร์ม:">
              <input value={meta.short} readOnly className={`${paperInput} text-slate-500`} />
            </MetaRow>
            <MetaRow label="วันที่:">
              <DateInput value={docDate} onChange={(e) => setDocDate(e.target.value)} className={paperInput} />
            </MetaRow>
            {!perLineDate && (
              <MetaRow label={prType === 'LABOR' ? 'กำหนดเริ่มงาน:' : 'กำหนดรับของ/เริ่มงาน:'}>
                <DateInput value={needBy} onChange={(e) => setNeedBy(e.target.value)} className={paperInput} />
              </MetaRow>
            )}
            {hasWork && (
              <MetaRow label="กำหนดแล้วเสร็จ:">
                <DateInput value={workEnd} onChange={(e) => setWorkEnd(e.target.value)} className={paperInput} />
              </MetaRow>
            )}
          </>
        }
      >
        {/*
          Two boxes side by side as on the PDF. The goods form: the project, then where it goes and who
          takes it there. The others: the vendor, then who asks, where and for which project.
        */}
        <div className={`${paperBox} grid grid-cols-1 md:grid-cols-[1.1fr_1fr]`}>
          <div className="border-b border-[#9db0c4] md:border-b-0 md:border-r">
            {prType === 'GOODS' ? (
              // The goods PDF no longer prints a reference supplier; one already on a PR is kept as it is
              <BoxRow label="Project" required labelWidth={72}>
                {projectPicker}
              </BoxRow>
            ) : (
              <VendorBlock
                title={prType === 'LABOR' ? 'ช่าง / ผู้รับเหมาที่ขอจ้าง' : 'ซัพพลายเออร์ / ผู้รับเหมาอ้างอิง'}
                vendors={vendors}
                vendorId={vendorId}
                onChange={setVendorId}
              />
            )}
          </div>
          <div className="text-sm">
            {prType !== 'GOODS' && (
              <>
                <BoxRow label={prType === 'LABOR' ? 'ผู้ขอจ้าง' : 'ผู้ขอซื้อ'}>
                  <input value={requester} onChange={(e) => setRequester(e.target.value)} placeholder={prType === 'LABOR' ? 'ผู้ขอจ้าง' : 'ผู้ขอซื้อ'} aria-label={prType === 'LABOR' ? 'ผู้ขอจ้าง' : 'ผู้ขอซื้อ'} className={paperInput} />
                </BoxRow>
                <BoxRow label="แผนก">
                  <input value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="แผนก / ฝ่าย" aria-label="แผนก / ฝ่าย" className={paperInput} />
                </BoxRow>
              </>
            )}
            <BoxRow label={prType === 'LABOR' ? 'สถานที่ทำงาน' : prType === 'GOODS' ? 'สถานที่จัดส่ง' : 'สถานที่จัดส่ง / ทำงาน'} labelWidth={prType === 'GOODS' ? 120 : undefined}>
              <input
                value={deliveryPlace}
                onChange={(e) => setDeliveryPlace(e.target.value)}
                placeholder={prType === 'LABOR' ? 'สถานที่ทำงาน' : prType === 'GOODS' ? 'สถานที่จัดส่ง' : 'สถานที่จัดส่ง / ทำงาน'}
                aria-label={prType === 'LABOR' ? 'สถานที่ทำงาน' : 'สถานที่จัดส่ง'}
                className={paperInput}
              />
            </BoxRow>
            {prType === 'GOODS' && (
              <>
                {/* Who takes delivery, printed under the place as on the PDF */}
                <BoxRow label="Contact Delivery" labelWidth={120}>
                  <input value={requester} onChange={(e) => setRequester(e.target.value)} placeholder="ผู้รับของ" aria-label="Contact Delivery" className={paperInput} />
                </BoxRow>
                <BoxRow label="Tel." labelWidth={120}>
                  <span className="px-1.5 text-slate-400">-</span>
                </BoxRow>
              </>
            )}
            {prType !== 'GOODS' && (
              <BoxRow label="Project" required>
                {projectPicker}
              </BoxRow>
            )}
          </div>
        </div>

        {kinds.map(table)}

        {priced ? (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
              <div className="space-y-3">
                <label className="block text-xs font-semibold text-slate-600">
                  หมายเหตุ
                  <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 text-sm font-normal" />
                </label>
                <label className="block text-xs font-semibold text-slate-600">
                  {hasWork ? 'เงื่อนไขการจ่ายเงิน / งวดงาน' : 'เงื่อนไขการชำระเงิน'}
                  <input
                    value={paymentTerms}
                    onChange={(e) => setPaymentTerms(e.target.value)}
                    placeholder={hasWork ? 'เช่น จ่ายเมื่องานแล้วเสร็จ / แบ่ง 2 งวด 50-50' : undefined}
                    className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 text-sm font-normal"
                  />
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block text-xs font-semibold text-slate-600">
                    รูปแบบ VAT
                    <select value={vatMode} onChange={(e) => setVatMode(e.target.value as VatMode)} className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 text-sm font-normal">
                      {(['EXCLUSIVE', 'INCLUSIVE', 'NONE'] as const).map((m) => (
                        <option key={m} value={m}>
                          {VAT_MODE_LABEL[m]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block text-xs font-semibold text-slate-600">
                    VAT (%)
                    <input value={vatMode === 'NONE' ? '0' : '7'} readOnly className="mt-1 w-full rounded border border-slate-200 bg-slate-50 px-2 py-1.5 text-sm font-normal text-slate-500" />
                  </label>
                </div>
              </div>
              <TotalsBox totals={totals} billDiscount={billDiscount} onBillDiscount={setBillDiscount} vatMode={vatMode} />
            </div>
            <AmountAndNet amount={totals.gross} />
          </div>
        ) : (
          <div className="space-y-2 border-t border-[#9db0c4] pt-3">
            <label className="block text-xs font-semibold text-slate-600">
              หมายเหตุ
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="ระบุจุดใช้งานหรือความเร่งด่วน" className="mt-1 w-full rounded border border-slate-200 px-2 py-1.5 text-sm font-normal" />
            </label>
            <p className="text-xs text-slate-500">ใบขอซื้อสินค้าไม่ต้องใส่ราคา ฝ่ายจัดซื้อจะหาราคาและออกใบสั่งซื้อ (PO) ให้หลังอนุมัติ</p>
          </div>
        )}

        {/* The same boxes the printed PR carries */}
        <SignatureRow roles={formText.signatureLabels} />
      </DocPaper>
    </div>
  );
}
