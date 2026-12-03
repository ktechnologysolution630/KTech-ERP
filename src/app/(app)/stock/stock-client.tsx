'use client';

import React, { useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { FileText, FileUp, Package, Plus, Search, History } from 'lucide-react';
import { GsapReveal } from '@/components/gsap-animator';
import type { StockItemDto, StockMovementDto, StockPageData } from '@/server/services/stock';
import { BulkDeleteBar, BulkDeleteProvider, SelectAllBox, SelectBox } from '@/components/bulk-delete';
import { deleteStockItemsAction, deleteStockMovementsAction } from '@/app/(app)/delete-actions';
import { ItemDialog, MovementDialog, type MovementKind } from './stock-dialogs';
import { StockDocDialog, type StockDocOptions } from './stock-doc-form';
import { MaterialUsageDialog } from './material-usage-dialog';
import { PoPdfImportDialog } from './po-pdf-import-dialog';
import type { PoPdfOrder } from '@/server/services/po-pdf-read';
import { StockDocHistoryView } from './stock-doc-history';
import { ReorderPointDialog } from './reorder-dialog';
import { StockAdjustTab, StockCountTab } from './stock-count-adjust';
import { SearchSelect } from '@/components/search-select';
import { matchesSearch } from '@/lib/search-match';

const CATEGORY_COLORS = ['#4f8df7', '#32b8eb', '#8b5cf6', '#2563eb', '#0ea5a4', '#7c3aed'];
const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const TYPE_LABEL: Record<string, string> = { RECEIVE: 'รับเข้า', ISSUE: 'จ่ายออก', TRANSFER: 'โอนย้าย', BORROW: 'ยืม', ADJUST: 'ปรับยอด', RETURN: 'รับคืน' };
const TYPE_BADGE: Record<string, string> = {
  RECEIVE: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  RETURN: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  ISSUE: 'bg-rose-50 text-rose-700 border-rose-200',
  TRANSFER: 'bg-blue-50 text-blue-700 border-blue-200',
  ADJUST: 'bg-purple-50 text-purple-700 border-purple-200',
  BORROW: 'bg-amber-50 text-amber-700 border-amber-200',
};
/** A borrow is stored as a transfer; its document says it was a borrow */
const shownType = (m: { type: string; docType: string | null }) => (m.docType === 'BORROW' ? 'BORROW' : m.type);
const CENTRAL = 'CENTRAL';
const NO_STOCK = 'NO_STOCK';
const CENTRAL_LABEL = 'คลังกลาง';
const locKey = (projectId: string | null) => projectId ?? CENTRAL;

const baht = (n: number, digits = 2) => n.toLocaleString('th-TH', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const qtyText = (n: number) => n.toLocaleString('th-TH', { maximumFractionDigits: 3 });
const dateText = (d: Date | string) => new Date(d).toLocaleDateString('th-TH', { day: '2-digit', month: 'short', year: 'numeric' });
const monthLabel = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return `${TH_MONTHS[m - 1]} ${String((y + 543) % 100).padStart(2, '0')}`;
};

function donut(segments: { color: string; percent: number }[]) {
  if (segments.length === 0) return 'conic-gradient(#e2e8f0 0deg 360deg)';
  let at = 0;
  const parts = segments.map((s) => {
    const from = at;
    at += Math.max(4, (s.percent / 100) * 360);
    return `${s.color} ${from}deg ${Math.min(360, at)}deg`;
  });
  if (at < 360) parts.push(`#e2e8f0 ${at}deg 360deg`);
  return `conic-gradient(${parts.join(', ')})`;
}

/** Balance change a movement causes at one location (or across all locations when key is undefined). */
function deltaAt(m: StockMovementDto, key: string | undefined): number {
  const src = locKey(m.projectId);
  if (m.type === 'TRANSFER') {
    if (key === undefined) return 0;
    if (key === src) return -m.quantity;
    if (key === locKey(m.targetProjectId)) return m.quantity;
    return 0;
  }
  if (key !== undefined && key !== src) return 0;
  if (m.type === 'ISSUE') return -m.quantity;
  return m.quantity; // RECEIVE, RETURN, ADJUST (signed)
}

const card = 'overflow-hidden rounded-[24px] border border-slate-200 bg-white p-5 shadow-[0_18px_40px_-30px_rgba(15,23,42,0.3)]';
const tableHead = 'bg-slate-50 text-xs text-slate-500 [&_th]:border-r [&_th]:border-slate-200 [&_th:last-child]:border-r-0';

/** `canDelete`: owner and admin may remove movements, stock documents, unused items, counts and adjustment requests */
export function StockClient({ data, docOptions, canDelete = false }: { data: StockPageData; docOptions: StockDocOptions; canDelete?: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  // The movement report (old tab "issues") is now part of the movements list
  const rawTab = searchParams.get('tab') || 'overview';
  const currentTab = rawTab === 'issues' ? 'movements' : rawTab;
  const setTab = (tab: string) => router.push(`/stock?tab=${tab}`);

  const [movementDialog, setMovementDialog] = useState<{ kind: MovementKind; itemId?: string } | null>(null);
  const [itemDialog, setItemDialog] = useState<{ item: StockItemDto | null } | null>(null);
  const [usageOpen, setUsageOpen] = useState(false);
  const [poImportOpen, setPoImportOpen] = useState(false);
  const [poPrefill, setPoPrefill] = useState<{ order: PoPdfOrder; file: File } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [reorderOpen, setReorderOpen] = useState(false);

  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('All');
  const [locationFilter, setLocationFilter] = useState('All');
  const [itemFilter, setItemFilter] = useState('All');
  const [chartMonths, setChartMonths] = useState<6 | 12>(6);

  const canMoveAnything = data.permissions.moveCentral || data.permissions.movableProjectIds.length > 0;
  const showTopBar = currentTab === 'overview' || currentTab === 'movements';

  return (
    <div className="space-y-4 font-sans text-slate-800">
      {showTopBar && (
        <div className="bg-white rounded-xl border border-slate-200 p-3 shadow-xs flex flex-col xl:flex-row items-stretch xl:items-center justify-between gap-3">
          <div className="flex-1 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="ค้นหาวัสดุ, SKU, เลขที่เอกสาร, ต้นทาง, ปลายทาง, ผู้ทำรายการ..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                if (currentTab === 'overview' && e.target.value) setTab('movements');
              }}
              className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 focus:outline-none focus:border-brand"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="flex items-center gap-1.5 border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white text-xs">
              <span className="text-slate-400 text-[11px]">ประเภท:</span>
              <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="bg-transparent font-medium text-xs focus:outline-none">
                <option value="All">ทั้งหมด</option>
                {Object.entries(TYPE_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            {currentTab === 'movements' && (
              <SearchSelect
                value={itemFilter}
                onChange={(e) => setItemFilter(e.target.value)}
                aria-label="เลือกวัสดุ"
                placeholder="พิมพ์ชื่อหรือรหัสวัสดุ..."
                className="w-[240px] max-w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium"
              >
                <option value="All">ทุกวัสดุ</option>
                {data.items.map((it) => (
                  <option key={it.id} value={it.id}>
                    [{it.sku}] {it.name}
                  </option>
                ))}
              </SearchSelect>
            )}
            <SearchSelect
              value={locationFilter}
              onChange={(e) => setLocationFilter(e.target.value)}
              aria-label="เลือกคลังหรือโครงการ"
              placeholder="พิมพ์ชื่อโครงการหรือคลัง..."
              className="w-[220px] max-w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium"
            >
              <option value="All">ทุกคลัง / ทุกโครงการ</option>
              {data.locations.map((l) => (
                <option key={locKey(l.projectId)} value={locKey(l.projectId)}>
                  {l.name}
                </option>
              ))}
            </SearchSelect>
            {currentTab === 'movements' && (
              <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs">
                <FileText className="w-3.5 h-3.5" /> พิมพ์
              </button>
            )}
            {canMoveAnything && (
              <button
                type="button"
                onClick={() => setMovementDialog({ kind: 'RECEIVE' })}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-semibold shadow-sm"
              >
                <Plus className="w-4 h-4" />
                สร้างรายการ
              </button>
            )}
          </div>
        </div>
      )}

      {currentTab === 'overview' && <OverviewTab data={data} chartMonths={chartMonths} setChartMonths={setChartMonths} onSeeAll={() => setTab('all-stock')} />}
      {currentTab === 'movements' && (
        <MovementsTab
          data={data}
          search={search}
          typeFilter={typeFilter}
          itemFilter={itemFilter}
          locationFilter={locationFilter}
          onPickItem={setItemFilter}
          canDelete={canDelete}
        />
      )}
      {currentTab === 'low-stock' && (
        <LowStockTab
          items={data.items}
          canEdit={data.permissions.manageItems}
          onEdit={(item) => setItemDialog({ item })}
          onSettings={data.permissions.manageItems ? () => setReorderOpen(true) : undefined}
        />
      )}
      {currentTab === 'material-usage' && (
        <UsageTab data={data} canRecord={canMoveAnything} onRecord={() => setUsageOpen(true)} />
      )}
      {currentTab === 'all-stock' && historyOpen && (
        <StockDocHistoryView docs={docOptions.docs} locations={data.locations} onBack={() => setHistoryOpen(false)} canDelete={canDelete} showPrices={data.permissions.showPrices} />
      )}
      {currentTab === 'all-stock' && !historyOpen && (
        <AllStockTab
          data={data}
          canDelete={canDelete}
          onCreateItem={data.permissions.manageItems ? () => setItemDialog({ item: null }) : undefined}
          onEditItem={data.permissions.manageItems ? (item) => setItemDialog({ item }) : undefined}
          onHistory={() => setHistoryOpen(true)}
          onCreateDoc={canMoveAnything ? () => setMovementDialog({ kind: 'RECEIVE' }) : undefined}
          onImportPo={canMoveAnything ? () => setPoImportOpen(true) : undefined}
        />
      )}
      {currentTab === 'stock-count' && <StockCountTab data={data} canDelete={canDelete} />}
      {/* document-history is the old address of the adjustment list, kept for links in notifications */}
      {(currentTab === 'stock-adjust' || currentTab === 'document-history') && (
        <StockAdjustTab data={data} canDelete={canDelete} onCreate={canMoveAnything ? () => setMovementDialog({ kind: 'ADJUST' }) : undefined} />
      )}

      {movementDialog &&
        (movementDialog.kind === 'ADJUST' ? (
          <MovementDialog data={data} initialKind="ADJUST" initialItemId={movementDialog.itemId} onClose={() => setMovementDialog(null)} />
        ) : (
          <StockDocDialog data={data} options={docOptions} initialKind={movementDialog.kind} initialItemId={movementDialog.itemId} onClose={() => setMovementDialog(null)} />
        ))}
      {reorderOpen && <ReorderPointDialog items={data.items} onClose={() => setReorderOpen(false)} />}
      {poImportOpen && (
        <PoPdfImportDialog
          onClose={() => setPoImportOpen(false)}
          onPick={(order, file) => {
            setPoImportOpen(false);
            setPoPrefill({ order, file });
          }}
        />
      )}
      {poPrefill && <StockDocDialog data={data} options={docOptions} initialKind="RECEIVE" prefill={poPrefill.order} prefillFile={poPrefill.file} onClose={() => setPoPrefill(null)} />}
      {usageOpen && <MaterialUsageDialog data={data} meName={docOptions.meName} today={docOptions.today} onClose={() => setUsageOpen(false)} />}
      {itemDialog && <ItemDialog item={itemDialog.item} poLines={data.poLineOptions} onClose={() => setItemDialog(null)} />}
    </div>
  );
}

function OverviewTab({
  data,
  chartMonths,
  setChartMonths,
  onSeeAll,
}: {
  data: StockPageData;
  chartMonths: 6 | 12;
  setChartMonths: (m: 6 | 12) => void;
  onSeeAll: () => void;
}) {
  // Site staff see no prices: the charts count movements and items instead of baht
  const showPrices = data.permissions.showPrices;
  const months = data.monthly.slice(-chartMonths);
  const inOf = (m: (typeof months)[number]) => (showPrices ? m.receiveValue : m.receiveCount);
  const outOf = (m: (typeof months)[number]) => (showPrices ? m.issueValue : m.issueCount);
  const peak = Math.max(1, ...months.flatMap((m) => [inOf(m), outOf(m)]));
  const hasFlow = months.some((m) => m.receiveCount + m.issueCount > 0);

  const totalValue = data.items.reduce((s, i) => s + i.totalValue, 0);
  const byCategory = new Map<string, { count: number; value: number }>();
  for (const it of data.items) {
    const c = byCategory.get(it.category) ?? { count: 0, value: 0 };
    c.count += 1;
    c.value += it.totalValue;
    byCategory.set(it.category, c);
  }
  const categories = [...byCategory.entries()]
    .sort((a, b) => (showPrices ? b[1].value - a[1].value : b[1].count - a[1].count))
    .map(([label, c], i) => ({
      label,
      color: CATEGORY_COLORS[i % CATEGORY_COLORS.length],
      count: c.count,
      value: c.value,
      percent: showPrices ? (totalValue > 0 ? (c.value / totalValue) * 100 : 0) : data.items.length > 0 ? (c.count / data.items.length) * 100 : 0,
    }));

  const byLocation = data.locations
    .map((l) => {
      let value = 0;
      let count = 0;
      for (const it of data.items) {
        const b = it.balances.find((x) => locKey(x.projectId) === locKey(l.projectId));
        if (b && b.quantity > 0) {
          count += 1;
          value += b.quantity * it.unitCost;
        }
      }
      return { name: l.name, count, value };
    })
    .filter((l) => l.count > 0)
    .sort((a, b) => (showPrices ? b.value - a.value : b.count - a.count));
  const locSize = (l: { count: number; value: number }) => (showPrices ? l.value : l.count);
  const maxLoc = Math.max(1, ...byLocation.map(locSize));

  return (
    <GsapReveal className="space-y-4">
      <section className={card}>
        <div className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">รับเข้า - จ่ายออกย้อนหลัง {chartMonths === 6 ? '6 เดือน' : '1 ปี'}</h2>
            <p className="text-xs text-slate-500">{showPrices ? 'มูลค่าตามราคาทุน (บาท) และจำนวนรายการ' : 'จำนวนรายการรับเข้าและจ่ายออก'}</p>
          </div>
          <select
            value={chartMonths}
            onChange={(e) => setChartMonths(Number(e.target.value) as 6 | 12)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-xs outline-none"
          >
            <option value={6}>6 เดือน</option>
            <option value={12}>1 ปี</option>
          </select>
        </div>
        {hasFlow ? (
          <>
            <div className="flex items-end gap-2 h-48 border-b border-slate-200 px-1">
              {months.map((m) => (
                <div key={m.month} className="flex-1 flex items-end justify-center gap-1 h-full" title={
                    showPrices
                      ? `${monthLabel(m.month)}: รับเข้า ฿${baht(m.receiveValue)} (${m.receiveCount}) · จ่ายออก ฿${baht(m.issueValue)} (${m.issueCount})`
                      : `${monthLabel(m.month)}: รับเข้า ${m.receiveCount} รายการ · จ่ายออก ${m.issueCount} รายการ`
                  }
                >
                  <div className="w-1/3 max-w-6 rounded-t bg-emerald-500" style={{ height: `${(inOf(m) / peak) * 100}%` }} />
                  <div className="w-1/3 max-w-6 rounded-t bg-rose-400" style={{ height: `${(outOf(m) / peak) * 100}%` }} />
                </div>
              ))}
            </div>
            <div className="grid gap-2 text-center text-xs text-slate-500 pt-2" style={{ gridTemplateColumns: `repeat(${months.length}, minmax(0, 1fr))` }}>
              {months.map((m) => (
                <span key={m.month}>{monthLabel(m.month)}</span>
              ))}
            </div>
            <div className="mt-3 flex justify-center gap-4 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> รับเข้า
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-rose-400" /> จ่ายออก
              </span>
            </div>
          </>
        ) : (
          <div className="py-12 text-center text-xs text-slate-400">ยังไม่มีข้อมูลการเคลื่อนไหวในช่วงเวลานี้</div>
        )}
      </section>

      <section className="grid gap-4 xl:grid-cols-[1.1fr_0.9fr]">
        <div className={card}>
          <div className="mb-5">
            <h3 className="text-base font-bold text-slate-900">สต็อกตามหมวดวัสดุ</h3>
            <p className="text-xs text-slate-500">{showPrices ? 'แสดงทั้งจำนวนรายการและมูลค่าตามราคาทุน' : 'จำนวนรายการวัสดุในแต่ละหมวด'}</p>
          </div>
          <div className="grid gap-5 lg:grid-cols-[240px_1fr] lg:items-center">
            <div className="mx-auto grid h-[200px] w-[200px] place-items-center rounded-full shadow-inner" style={{ background: donut(categories) }}>
              <div className="grid h-[120px] w-[120px] place-items-center rounded-full bg-white text-center shadow-xs">
                <div>
                  <div className="text-[11px] text-slate-400">รวมทั้งสิ้น</div>
                  <div className="text-base font-bold text-slate-950">{data.items.length.toLocaleString('th-TH')} รายการ</div>
                  {showPrices && <div className="text-xs font-semibold text-brand">฿{baht(totalValue)}</div>}
                </div>
              </div>
            </div>
            <div className="space-y-2.5">
              {categories.length === 0 ? (
                <div className="text-xs text-slate-400 text-center py-4">ไม่มีข้อมูลหมวดหมู่</div>
              ) : (
                categories.map((c) => (
                  <div key={c.label} className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="h-3 w-3 rounded-full shrink-0" style={{ backgroundColor: c.color }} />
                      <span className="truncate text-slate-700 font-medium">{c.label}</span>
                    </div>
                    <div className="flex items-center gap-2 text-right shrink-0">
                      <span className="text-slate-400 text-[11px]">{c.percent.toFixed(1)}%</span>
                      <span className="text-slate-600">{c.count} รายการ</span>
                      {showPrices && <span className="font-semibold text-slate-900">฿{baht(c.value, 0)}</span>}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        <div className={card}>
          <div className="mb-5 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900">สต็อกตามคลัง / โครงการ</h3>
              <p className="text-xs text-slate-500">{showPrices ? 'จำนวนรายการที่มีของและมูลค่าตามราคาทุน' : 'จำนวนรายการที่มีของ'}</p>
            </div>
            <button type="button" onClick={onSeeAll} className="text-xs font-medium text-brand hover:underline">
              ดูทั้งหมด
            </button>
          </div>
          <div className="space-y-4">
            {byLocation.length === 0 ? (
              <div className="text-xs text-slate-400 text-center py-8">ยังไม่มีสต็อกคงเหลือ</div>
            ) : (
              byLocation.map((l) => (
                <div key={l.name} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs gap-2">
                    <span className="font-semibold text-slate-800 truncate">{l.name}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-slate-500">{l.count} รายการ</span>
                      {showPrices && <span className="font-bold text-slate-900">฿{baht(l.value)}</span>}
                    </div>
                  </div>
                  <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                    <div className="h-full rounded-full bg-brand" style={{ width: `${Math.max(4, (locSize(l) / maxLoc) * 100)}%` }} />
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </section>
    </GsapReveal>
  );
}

const MOVEMENTS_PAGE_SIZE = 50;

interface MovementLine {
  m: StockMovementDto;
  /** Balance change at the chosen location; 0 for a transfer seen across all locations */
  delta: number;
  /** The item's balance right after this movement (at the chosen location, or all together) */
  balance: number;
  unit: string;
  seq: number;
}

/**
 * Every stock movement, newest first, with each item's running balance. Opens on all items at all locations;
 * the top bar narrows by text, type, item and location.
 */
function MovementsTab({
  data,
  search,
  typeFilter,
  itemFilter,
  locationFilter,
  onPickItem,
  canDelete = false,
}: {
  data: StockPageData;
  search: string;
  typeFilter: string;
  itemFilter: string;
  locationFilter: string;
  onPickItem: (id: string) => void;
  canDelete?: boolean;
}) {
  const [pageState, setPage] = useState({ page: 1, key: '' });
  const filterKey = [search, typeFilter, itemFilter, locationFilter].join('|');
  const page = pageState.key === filterKey ? pageState.page : 1;

  const item = itemFilter !== 'All' ? data.items.find((i) => i.id === itemFilter) : undefined;
  const key = locationFilter === 'All' ? undefined : locationFilter;
  const itemsById = useMemo(() => new Map(data.items.map((i) => [i.id, i])), [data.items]);

  const { lines, opening } = useMemo(() => {
    const byItem = new Map<string, StockMovementDto[]>();
    for (const m of data.movements) {
      if (item && m.stockItemId !== item.id) continue;
      // A transfer seen across all locations moves nothing overall, but it is still listed
      if (deltaAt(m, key) === 0 && !(key === undefined && m.type === 'TRANSFER')) continue;
      const list = byItem.get(m.stockItemId) ?? [];
      list.push(m);
      byItem.set(m.stockItemId, list);
    }
    const balanceNow = (it: StockItemDto) => (key === undefined ? it.totalQty : (it.balances.find((b) => locKey(b.projectId) === key)?.quantity ?? 0));
    const all: MovementLine[] = [];
    let seq = 0;
    let firstOpening = item ? balanceNow(item) : 0;
    for (const [id, moves] of byItem) {
      const it = itemsById.get(id);
      moves.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
      // Opening balance before the oldest movement still in the 13-month window
      let running = (it ? balanceNow(it) : 0) - moves.reduce((s, m) => s + deltaAt(m, key), 0);
      if (item && id === item.id) firstOpening = running;
      for (const m of moves) {
        const delta = deltaAt(m, key);
        running += delta;
        all.push({ m, delta, balance: running, unit: it?.unit ?? m.unit, seq: seq++ });
      }
    }
    all.sort((a, b) => new Date(b.m.date).getTime() - new Date(a.m.date).getTime() || b.seq - a.seq);
    return { lines: all, opening: firstOpening };
  }, [data.movements, item, key, itemsById]);

  const shown = lines.filter((r) => {
    if (typeFilter !== 'All' && shownType(r.m) !== typeFilter) return false;
    if (!search.trim()) return true;
    const m = r.m;
    return matchesSearch(
      [m.sku, m.itemName, itemsById.get(m.stockItemId)?.category ?? '', m.movementNumber, m.referenceNumber ?? '', m.fromName, m.toName, m.performedByName, m.notes, TYPE_LABEL[shownType(m)]].join(' '),
      search,
    );
  });

  const pageCount = Math.max(1, Math.ceil(shown.length / MOVEMENTS_PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pageLines = shown.slice((safePage - 1) * MOVEMENTS_PAGE_SIZE, safePage * MOVEMENTS_PAGE_SIZE);
  const goTo = (p: number) => setPage({ page: p, key: filterKey });
  const showOpening = !!item && typeFilter === 'All' && !search.trim() && safePage === pageCount;
  const showPrices = data.permissions.showPrices;
  const cols = (canDelete ? 10 : 9) - (showPrices ? 0 : 1);

  const label = (m: StockMovementDto) => `${m.movementNumber} · ${m.itemName}`;
  const scope = `${item ? `[${item.sku}] ${item.name}` : 'ทุกสินค้า'} · ${key ? (data.locations.find((l) => locKey(l.projectId) === key)?.name ?? '') : 'ทุกคลัง / ทุกโครงการ'}`;

  const content = (
    <GsapReveal>
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
        <div className="px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">รายการเคลื่อนไหวสต็อก</h2>
            <p className="text-[11px] text-slate-400">
              {scope} · รับ-จ่ายทุกรายการพร้อมยอดคงเหลือ (ย้อนหลัง 13 เดือน)
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-500" role="status">
              {shown.length.toLocaleString('th-TH')} รายการ
            </span>
            {canDelete && <BulkDeleteBar />}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1000px] text-xs">
            <thead className={tableHead}>
              <tr>
                {canDelete && (
                  <th className="w-8 px-3 py-2.5 print:hidden">
                    <SelectAllBox items={pageLines.map((r) => ({ id: r.m.id, label: label(r.m) }))} />
                  </th>
                )}
                <th className="px-3.5 py-2.5 text-left font-medium">วันที่ / เลขที่</th>
                <th className="px-3.5 py-2.5 text-left font-medium">ประเภท</th>
                <th className="px-3.5 py-2.5 text-left font-medium">วัสดุ</th>
                <th className="px-3.5 py-2.5 text-left font-medium">ต้นทาง</th>
                <th className="px-3.5 py-2.5 text-left font-medium">ปลายทาง</th>
                <th className="px-3.5 py-2.5 text-right font-medium">จำนวน</th>
                <th className="px-3.5 py-2.5 text-right font-medium">คงเหลือ</th>
                {showPrices && <th className="px-3.5 py-2.5 text-right font-medium">มูลค่า</th>}
                <th className="px-3.5 py-2.5 text-left font-medium">ผู้ทำรายการ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pageLines.length === 0 ? (
                <tr>
                  <td colSpan={cols} className="py-12 text-center text-slate-400">
                    ไม่พบรายการเคลื่อนไหว
                  </td>
                </tr>
              ) : (
                pageLines.map((r) => {
                  const m = r.m;
                  const t = shownType(m);
                  const across = m.type === 'TRANSFER' && r.delta === 0;
                  return (
                    <tr key={m.id} className="hover:bg-slate-50">
                      {canDelete && (
                        <td className="px-3 py-2.5 print:hidden">
                          <SelectBox id={m.id} label={label(m)} />
                        </td>
                      )}
                      <td className="px-3.5 py-2.5 whitespace-nowrap">
                        <div className="text-slate-600">{dateText(m.date)}</div>
                        <div className="font-mono text-[10px] text-slate-400">{m.docId && m.referenceNumber ? m.referenceNumber : m.movementNumber}</div>
                      </td>
                      <td className="px-3.5 py-2.5">
                        <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold border ${TYPE_BADGE[t]}`}>{TYPE_LABEL[t]}</span>
                      </td>
                      <td className="px-3.5 py-2.5">
                        <button type="button" onClick={() => onPickItem(m.stockItemId)} className="text-left hover:underline" title="ดูเฉพาะวัสดุนี้">
                          <div className="font-medium text-slate-900">{m.itemName}</div>
                          <div className="font-mono text-[10px] text-slate-400">{m.sku}</div>
                        </button>
                      </td>
                      <td className="px-3.5 py-2.5 text-slate-600">{m.fromName}</td>
                      <td className="px-3.5 py-2.5 text-slate-600">{m.toName}</td>
                      <td className={`px-3.5 py-2.5 text-right font-bold whitespace-nowrap ${across ? 'text-slate-500' : r.delta < 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                        {across ? (
                          <span title="โอนระหว่างคลัง ยอดรวมไม่เปลี่ยน">⇄ {qtyText(m.quantity)}</span>
                        ) : (
                          <>
                            {r.delta > 0 ? '+' : '-'}
                            {qtyText(Math.abs(r.delta))}
                          </>
                        )}{' '}
                        {m.unit}
                      </td>
                      <td className="px-3.5 py-2.5 text-right font-bold text-slate-900 whitespace-nowrap">
                        {qtyText(r.balance)} {r.unit}
                      </td>
                      {showPrices && <td className="px-3.5 py-2.5 text-right text-slate-600">฿{baht(m.value)}</td>}
                      <td className="px-3.5 py-2.5 text-slate-500">{m.performedByName}</td>
                    </tr>
                  );
                })
              )}
              {showOpening && item && (
                <tr className="bg-slate-50">
                  <td colSpan={canDelete ? 7 : 6} className="px-3.5 py-2 text-right text-slate-500">
                    ยอดยกมา
                  </td>
                  <td className="px-3.5 py-2 text-right font-semibold text-slate-700 whitespace-nowrap">
                    {qtyText(opening)} {item.unit}
                  </td>
                  <td colSpan={showPrices ? 2 : 1} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {pageCount > 1 && (
          <div className="flex items-center justify-between gap-3 px-5 py-3 border-t border-slate-100 text-xs text-slate-500 print:hidden">
            <span>
              แสดง {((safePage - 1) * MOVEMENTS_PAGE_SIZE + 1).toLocaleString('th-TH')}–{Math.min(safePage * MOVEMENTS_PAGE_SIZE, shown.length).toLocaleString('th-TH')} จาก{' '}
              {shown.length.toLocaleString('th-TH')} รายการ
            </span>
            <div className="flex items-center gap-1.5">
              <button type="button" disabled={safePage <= 1} onClick={() => goTo(safePage - 1)} className="px-2.5 py-1 rounded border border-slate-200 disabled:opacity-40 hover:bg-slate-50">
                ก่อนหน้า
              </button>
              <span className="px-1">
                หน้า {safePage} / {pageCount}
              </span>
              <button type="button" disabled={safePage >= pageCount} onClick={() => goTo(safePage + 1)} className="px-2.5 py-1 rounded border border-slate-200 disabled:opacity-40 hover:bg-slate-50">
                ถัดไป
              </button>
            </div>
          </div>
        )}
      </div>
    </GsapReveal>
  );

  if (!canDelete) return content;
  return (
    <BulkDeleteProvider
      action={deleteStockMovementsAction}
      noun="รายการเคลื่อนไหว"
      unit="รายการ"
      hint="ลบได้เฉพาะรายการที่บันทึกเองหรือยอดยกมา ยอดคงเหลือจะถูกคืนกลับ รายการที่มาจากเอกสารสต็อก ใบรับของ หรือคำขอปรับยอด ให้ลบที่ต้นทางแทน"
    >
      {content}
    </BulkDeleteProvider>
  );
}

function LowStockTab({
  items,
  canEdit,
  onEdit,
  onSettings,
}: {
  items: StockItemDto[];
  canEdit: boolean;
  onEdit: (item: StockItemDto) => void;
  /** Opens the bulk reorder point settings */
  onSettings?: () => void;
}) {
  // Only items at or below their reorder point; stock comes in through PO goods receipts
  const low = items.filter((i) => i.reorderPoint > 0 && i.isLowStock).sort((a, b) => a.totalQty / a.reorderPoint - b.totalQty / b.reorderPoint);
  return (
    <GsapReveal>
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
        <div className="px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">แจ้งเตือนวัสดุใกล้หมด</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              แสดงเฉพาะวัสดุที่คงเหลือไม่เกินจุดสั่งซื้อ ยอดคงเหลือเพิ่มขึ้นเมื่อรับสินค้าจากใบสั่งซื้อ (PO)
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-500">{low.length} รายการ</span>
            {onSettings && (
              <button type="button" onClick={onSettings} className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700">
                ตั้งค่าจุดสั่งซื้อ
              </button>
            )}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[800px] text-xs">
            <thead className={tableHead}>
              <tr>
                <th className="px-3.5 py-2.5 text-left font-medium">วัสดุ</th>
                <th className="px-3.5 py-2.5 text-right font-medium">คงเหลือ</th>
                <th className="px-3.5 py-2.5 text-right font-medium">จุดสั่งซื้อ</th>
                <th className="px-3.5 py-2.5 text-left font-medium">ที่มา / คลัง</th>
                {canEdit && <th className="px-3.5 py-2.5 text-center font-medium w-24">ตั้งค่า</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {low.length === 0 ? (
                <tr>
                  <td colSpan={canEdit ? 5 : 4} className="py-12 text-center text-slate-400">
                    ไม่มีวัสดุใกล้หมด
                  </td>
                </tr>
              ) : (
                low.map((it) => (
                  <tr key={it.id} className="hover:bg-slate-50">
                    <td className="px-3.5 py-2.5">
                      <div className="font-semibold text-slate-900">{it.name}</div>
                      <div className="text-[10px] text-slate-400 font-mono">
                        {it.sku} · {it.category}
                      </div>
                    </td>
                    <td className="px-3.5 py-2.5 text-right font-bold text-rose-600">
                      {qtyText(it.totalQty)} {it.unit}
                    </td>
                    <td className="px-3.5 py-2.5 text-right text-slate-600">
                      {qtyText(it.reorderPoint)} {it.unit}
                    </td>
                    <td className="px-3.5 py-2.5 text-slate-500">
                      {it.balances.filter((b) => b.quantity > 0).map((b) => `${b.locationName}: ${qtyText(b.quantity)}`).join(' · ') || '-'}
                    </td>
                    {canEdit && (
                      <td className="px-3.5 py-2.5 text-center whitespace-nowrap">
                        <button type="button" onClick={() => onEdit(it)} className="px-2.5 py-1 rounded border border-slate-200 text-slate-700 hover:bg-slate-50 text-[11px] font-medium">
                          แก้ไข
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </GsapReveal>
  );
}

function UsageTab({ data, canRecord, onRecord }: { data: StockPageData; canRecord: boolean; onRecord: () => void }) {
  const [mode, setMode] = useState<'monthly' | 'cumulative'>('monthly');
  const [loc, setLoc] = useState('All');
  const months = data.monthly.slice(-6).map((m) => m.month);

  const issues = data.movements.filter((m) => m.type === 'ISSUE' && (loc === 'All' || locKey(m.projectId) === loc));
  // rows = item × location, cells = value per month (monthly) or running total (cumulative)
  const rows = new Map<string, { item: string; unit: string; location: string; perMonth: Record<string, { qty: number; value: number }> }>();
  for (const m of issues) {
    const ym = (() => {
      const t = new Date(new Date(m.date).getTime() + 7 * 3600_000);
      return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`;
    })();
    if (!months.includes(ym)) continue;
    const k = `${m.stockItemId}|${locKey(m.projectId)}`;
    const row = rows.get(k) ?? { item: m.itemName, unit: m.unit, location: m.fromName, perMonth: {} };
    const cell = row.perMonth[ym] ?? { qty: 0, value: 0 };
    cell.qty += m.quantity;
    cell.value += m.value;
    row.perMonth[ym] = cell;
    rows.set(k, row);
  }
  const list = [...rows.values()];
  const totals = months.map((ym) => list.reduce((s, r) => s + (r.perMonth[ym]?.value ?? 0), 0));
  const shown = (r: (typeof list)[number], i: number) => {
    if (mode === 'monthly') return r.perMonth[months[i]] ?? { qty: 0, value: 0 };
    return months.slice(0, i + 1).reduce((a, ym) => ({ qty: a.qty + (r.perMonth[ym]?.qty ?? 0), value: a.value + (r.perMonth[ym]?.value ?? 0) }), { qty: 0, value: 0 });
  };

  return (
    <GsapReveal className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold tracking-tight text-slate-900">บันทึกการใช้วัสดุ</h1>
        {canRecord && (
          <button type="button" onClick={onRecord} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-semibold shadow-sm">
            <Plus className="w-4 h-4" />
            บันทึกการใช้วัสดุ
          </button>
        )}
      </div>
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
        <div className="px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-bold text-slate-900">ภาพรวมการใช้วัสดุ 6 เดือนล่าสุด</h2>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs">
              <FileText className="w-3.5 h-3.5 text-slate-500" /> รายงานการเบิกใช้วัสดุ
            </button>
            <div className="flex items-center rounded-lg border border-slate-200 p-0.5 bg-slate-50 text-xs">
              {(['monthly', 'cumulative'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={`px-3 py-1 rounded-md ${mode === m ? 'font-semibold bg-white text-brand shadow-xs' : 'text-slate-600 hover:text-slate-900'}`}
                >
                  {m === 'monthly' ? 'รายเดือน' : 'สะสม'}
                </button>
              ))}
            </div>
            <select value={loc} onChange={(e) => setLoc(e.target.value)} className="text-xs rounded-lg border border-slate-200 px-3 py-1.5 bg-white max-w-[220px]">
              <option value="All">ทุกคลัง / โครงการ</option>
              {data.locations.map((l) => (
                <option key={locKey(l.projectId)} value={locKey(l.projectId)}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-xs">
            <thead className={tableHead}>
              <tr>
                <th className="px-3.5 py-2.5 text-left font-medium">วัสดุ</th>
                <th className="px-3.5 py-2.5 text-left font-medium">คลัง / โครงการ</th>
                {months.map((ym) => (
                  <th key={ym} className="px-3.5 py-2.5 text-right font-medium">
                    {monthLabel(ym)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.length === 0 ? (
                <tr>
                  <td colSpan={2 + months.length} className="py-12 text-center text-slate-400">
                    ยังไม่มีการเบิกใช้วัสดุในช่วงนี้
                  </td>
                </tr>
              ) : (
                list.map((r) => (
                  <tr key={`${r.item}-${r.location}`} className="hover:bg-slate-50">
                    <td className="px-3.5 py-2.5 font-medium text-slate-900">{r.item}</td>
                    <td className="px-3.5 py-2.5 text-slate-600">{r.location}</td>
                    {months.map((ym, i) => {
                      const c = shown(r, i);
                      return (
                        <td key={ym} className="px-3.5 py-2.5 text-right">
                          {c.qty > 0 ? (
                            <>
                              <div className="font-semibold">
                                {qtyText(c.qty)} {r.unit}
                              </div>
                              {data.permissions.showPrices && <div className="text-[10px] text-slate-400">฿{baht(c.value, 0)}</div>}
                            </>
                          ) : (
                            <span className="text-slate-300">-</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
            {list.length > 0 && data.permissions.showPrices && (
              <tfoot>
                <tr className="bg-slate-50 font-semibold">
                  <td colSpan={2} className="px-3.5 py-2.5 text-right">
                    มูลค่ารวม{mode === 'cumulative' ? 'สะสม' : ''}
                  </td>
                  {months.map((ym, i) => (
                    <td key={ym} className="px-3.5 py-2.5 text-right">
                      ฿{baht(mode === 'monthly' ? totals[i] : totals.slice(0, i + 1).reduce((a, b) => a + b, 0), 0)}
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </GsapReveal>
  );
}

function AllStockTab({
  data,
  canDelete = false,
  onCreateItem,
  onEditItem,
  onHistory,
  onCreateDoc,
  onImportPo,
}: {
  data: StockPageData;
  canDelete?: boolean;
  onCreateItem?: () => void;
  onEditItem?: (item: StockItemDto) => void;
  onHistory: () => void;
  /** Opens the receipt / issue / transfer / borrow form */
  onCreateDoc?: () => void;
  onImportPo?: () => void;
}) {
  const [search, setSearch] = useState('');
  // ตารางล่างแสดงของในคลังที่เลือก เริ่มที่คลังกลาง · NO_STOCK = วัสดุที่ไม่มีของในคลังไหนเลย (ไว้ลบทิ้ง)
  const [selected, setSelected] = useState<string>(CENTRAL);
  const q = search.trim().toLowerCase();

  const lastReceive = new Map<string, { date: Date; by: string }>();
  for (const m of data.movements) {
    if (m.type !== 'RECEIVE') continue;
    const k = locKey(m.projectId);
    if (!lastReceive.has(k)) lastReceive.set(k, { date: m.date, by: m.performedByName });
  }
  const locationRows = data.locations.map((l) => {
    const k = locKey(l.projectId);
    let count = 0;
    let qty = 0;
    let value = 0;
    for (const it of data.items) {
      const b = it.balances.find((x) => locKey(x.projectId) === k);
      if (b && b.quantity > 0) {
        count += 1;
        qty += b.quantity;
        value += b.quantity * it.unitCost;
      }
    }
    return { key: k, name: l.name, count, qty, value, last: lastReceive.get(k) };
  });

  const items = data.items.filter((it) => !q || it.name.toLowerCase().includes(q) || it.sku.toLowerCase().includes(q) || it.category.toLowerCase().includes(q));
  const selectedLocation = data.locations.find((l) => locKey(l.projectId) === selected) ?? null;
  const noStock = items.filter((it) => it.totalQty <= 0);
  const listRows =
    selected === NO_STOCK
      ? noStock.map((it) => ({ it, qty: 0 }))
      : items.map((it) => ({ it, qty: it.balances.find((b) => locKey(b.projectId) === selected)?.quantity ?? 0 })).filter((r) => r.qty > 0);

  const page = (
    <GsapReveal className="space-y-3">
      <div className="bg-white rounded-xl border border-slate-200 p-3 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="ค้นหาวัสดุ, SKU, หมวด..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 focus:outline-none focus:border-[#217346]"
          />
        </div>
        <div className="flex items-center gap-3">
          <button type="button" onClick={onHistory} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium">
            <History className="w-3.5 h-3.5 text-slate-500" />
            ประวัติเอกสารที่บันทึก
          </button>
          {onImportPo && (
            <button type="button" onClick={onImportPo} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium">
              <FileUp className="w-3.5 h-3.5 text-slate-500" />
              นำเข้า PDF ใบสั่งซื้อ
            </button>
          )}
          {onCreateDoc && (
            <button type="button" onClick={onCreateDoc} className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#217346] hover:bg-[#1b5e39] text-white text-xs font-semibold shadow-sm">
              <Plus className="w-4 h-4" />
              สร้างรายการ
            </button>
          )}
          {onCreateItem && (
            <button type="button" onClick={onCreateItem} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#217346] bg-white hover:bg-emerald-50 text-[#217346] text-xs font-medium">
              <Plus className="w-4 h-4" />
              เพิ่มวัสดุ
            </button>
          )}
          <div className="text-right pl-3 border-l border-slate-200">
            <div className="text-xs font-bold text-slate-800">{locationRows.filter((l) => l.count > 0).length} คลังที่มีของ</div>
            <div className="text-[10px] text-slate-400">{data.items.length} รายการวัสดุ</div>
          </div>
        </div>
      </div>

      <>
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[750px] text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 text-left font-medium">คลัง</th>
                  <th className="px-4 py-2.5 text-right font-medium">จำนวนรายการ</th>
                  <th className="px-4 py-2.5 text-right font-medium">จำนวนรวม</th>
                  {data.permissions.showPrices && <th className="px-4 py-2.5 text-right font-medium">มูลค่า</th>}
                  <th className="px-4 py-2.5 text-left font-medium">วันที่รับเข้าล่าสุด</th>
                  <th className="px-4 py-2.5 text-left font-medium">ผู้รับเข้าล่าสุด</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {locationRows.map((l) => (
                  <tr
                    key={l.key}
                    onClick={() => setSelected(l.key)}
                    aria-selected={selected === l.key}
                    className={`cursor-pointer ${selected === l.key ? 'bg-emerald-50/70' : 'hover:bg-slate-50'}`}
                  >
                    <td className="px-4 py-3 font-semibold text-[#217346]">
                      <span className="inline-flex items-center gap-2">
                        <Package className="w-4 h-4 text-slate-400" />
                        {l.name}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">{l.count} รายการ</td>
                    <td className="px-4 py-3 text-right font-bold">{qtyText(l.qty)}</td>
                    {data.permissions.showPrices && <td className="px-4 py-3 text-right font-bold text-emerald-700">฿{baht(l.value)}</td>}
                    <td className="px-4 py-3 text-slate-500">{l.last ? dateText(l.last.date) : '-'}</td>
                    <td className="px-4 py-3 text-slate-600">{l.last?.by ?? '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
          <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between gap-3">
            <h2 className="text-sm font-bold text-slate-900">
              {selected === NO_STOCK ? 'วัสดุที่ไม่มีของในคลังไหนเลย' : `รายการวัสดุ · ${selectedLocation?.name ?? CENTRAL_LABEL}`}
              <span className="ml-2 text-[11px] font-normal text-slate-400">{listRows.length} รายการ</span>
            </h2>
            <div className="flex items-center gap-2">
              {canDelete && selected === NO_STOCK && <BulkDeleteBar />}
              {canDelete && noStock.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelected(selected === NO_STOCK ? CENTRAL : NO_STOCK)}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 text-[11px] text-slate-600 hover:bg-slate-50"
                >
                  {selected === NO_STOCK ? 'กลับไปคลังกลาง' : `วัสดุที่ไม่มีของ (${noStock.length})`}
                </button>
              )}
            </div>
          </div>
          <ItemTable items={listRows} onEdit={onEditItem} selectable={canDelete && selected === NO_STOCK} showPrices={data.permissions.showPrices} />
        </div>
      </>
    </GsapReveal>
  );

  if (!canDelete) return page;
  return (
    <BulkDeleteProvider action={deleteStockItemsAction} noun="สินค้าในสต็อก" unit="รายการ" hint="ลบได้เฉพาะสินค้าที่ไม่เคยมีความเคลื่อนไหวและไม่มียอดคงเหลือ สินค้าที่มีประวัติจะไม่ถูกลบ">
      {page}
    </BulkDeleteProvider>
  );
}

/** `selectable` adds tick boxes for deleting; only the full list has them, as a store's own list holds stock and so never qualifies */
function ItemTable({
  items,
  onEdit,
  selectable = false,
  showPrices,
}: {
  items: { it: StockItemDto; qty: number }[];
  onEdit?: (item: StockItemDto) => void;
  selectable?: boolean;
  /** false for site staff: no cost or value columns */
  showPrices: boolean;
}) {
  const label = (it: StockItemDto) => `${it.sku} · ${it.name}`;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[800px] text-xs">
        <thead className="bg-slate-50 text-slate-600">
          <tr>
            {selectable && (
              <th className="w-8 px-3 py-2">
                <SelectAllBox items={items.map(({ it }) => ({ id: it.id, label: label(it) }))} />
              </th>
            )}
            <th className="px-4 py-2 text-left">SKU / วัสดุ</th>
            <th className="px-4 py-2 text-left">หมวด</th>
            <th className="px-4 py-2 text-right">คงเหลือ</th>
            {showPrices && <th className="px-4 py-2 text-right">ทุนเฉลี่ย/หน่วย</th>}
            {showPrices && <th className="px-4 py-2 text-right">มูลค่า</th>}
            <th className="px-4 py-2 text-right">จุดสั่งซื้อ</th>
            {onEdit && <th className="px-4 py-2" />}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {items.length === 0 ? (
            <tr>
              <td colSpan={(onEdit ? 7 : 6) + (selectable ? 1 : 0) - (showPrices ? 0 : 2)} className="py-10 text-center text-slate-400">
                ไม่มีรายการ
              </td>
            </tr>
          ) : (
            items.map(({ it, qty }) => (
              <tr key={it.id} className="hover:bg-slate-50">
                {selectable && (
                  <td className="px-3 py-2">
                    <SelectBox id={it.id} label={label(it)} />
                  </td>
                )}
                <td className="px-4 py-2">
                  <div className="font-medium text-slate-900">{it.name}</div>
                  <div className="font-mono text-[10px] text-slate-400">{it.sku}</div>
                </td>
                <td className="px-4 py-2 text-slate-600">{it.category}</td>
                <td className={`px-4 py-2 text-right font-semibold ${it.isLowStock ? 'text-rose-600' : ''}`}>
                  {qtyText(qty)} {it.unit}
                </td>
                {showPrices && <td className="px-4 py-2 text-right">฿{baht(it.unitCost)}</td>}
                {showPrices && <td className="px-4 py-2 text-right">฿{baht(qty * it.unitCost)}</td>}
                <td className="px-4 py-2 text-right text-slate-500">{it.reorderPoint > 0 ? qtyText(it.reorderPoint) : '-'}</td>
                {onEdit && (
                  <td className="px-4 py-2 text-right">
                    <button type="button" onClick={() => onEdit(it)} className="px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 text-[11px]">
                      แก้ไข
                    </button>
                  </td>
                )}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
