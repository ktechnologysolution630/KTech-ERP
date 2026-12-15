'use client';

import React, { useMemo, useState } from 'react';
import { D } from '@/domain/money';
import { X } from 'lucide-react';
import { computeBoqLine } from '@/domain/boq';
import { formatMoneyDisplay } from '@/domain/money';
import {
  convertRowExact,
  estimateBricksPerM2,
  estimateCementBags,
  estimatePiecesPerMetre,
  estimateSlabsPerM2,
  estimateSteelWeight,
} from '@/domain/unit-convert';
import { boqUnitStatus, sameUnit, type UnitReference } from '@/domain/unit-match';
import { toRowInput, type BoqRow } from '@/components/boq-line-grid';

interface Plan {
  id: string;
  on: boolean;
  toUnit: string;
  /** 'per': how many old units make one new unit (1 เส้น = 32 กก.); 'count': new units in one old unit (1 ตร.ม. = 8.33 ก้อน) */
  mode: 'per' | 'count';
  ratio: string;
  basis: string;
}

/** Rows worth converting: steel by weight, bricks by area, cement by weight or area, and rows in another unit than their register item */
export function convertCandidates(rows: BoqRow[], unitRef: UnitReference | null): Plan[] {
  const plans: Plan[] = [];
  for (const r of rows) {
    if (r.isCategory || !r.unit.trim()) continue;
    const status = unitRef ? boqUnitStatus(r, unitRef) : { kind: 'ok' as const };
    const isKg = sameUnit(r.unit, 'กก.');
    const isTon = sameUnit(r.unit, 'ตัน');
    const isM2 = sameUnit(r.unit, 'ตร.ม.');
    const brick = isM2 ? estimateBricksPerM2(r.description) : null;
    const slab = !brick && isM2 ? estimateSlabsPerM2(r.description) : null;
    const pieces = sameUnit(r.unit, 'ม.') ? estimatePiecesPerMetre(r.description) : null;
    const cement = !brick && !slab && !pieces && !sameUnit(r.unit, 'ถุง') ? estimateCementBags(r.description, r.unit, isKg, isTon) : null;
    const count = brick ?? slab ?? pieces ?? cement;
    if (count) {
      const toUnit = status.kind === 'item-differs' && !sameUnit(status.itemUnit, r.unit) ? status.itemUnit : count.unit;
      const ratio = count.perNew ?? count.newPerOld;
      plans.push({
        id: r.id,
        on: ratio !== null && ratio !== undefined && !count.guess,
        toUnit,
        mode: count.askPerNew ? 'per' : 'count',
        ratio: ratio === null || ratio === undefined ? '' : String(Number(ratio.toFixed(6))),
        basis: count.basis,
      });
      continue;
    }
    const byWeight = isKg || isTon;
    if (status.kind !== 'item-differs' && !byWeight) continue;
    const est = byWeight ? estimateSteelWeight(r.description) : null;
    // One ตัน is 1,000 กก.
    const kg = est ? (isTon ? est.kgPerUnit / 1000 : est.kgPerUnit) : null;
    const toUnit = status.kind === 'item-differs' ? status.itemUnit : (est?.unit ?? '');
    if (!toUnit && !est) continue;
    if (kg === null && toUnit) {
      // A row already counted in the unit it is bought in (ถุง, ก้อน, เส้น) while the register keeps the
      // BOQ unit: the rate back is the same standard, turned around; left for the person to tick
      const back = backRatio(r, toUnit);
      if (back) {
        plans.push({ id: r.id, on: false, toUnit, mode: 'per', ratio: String(Number(back.ratio.toFixed(6))), basis: back.basis });
        continue;
      }
    }
    plans.push({
      id: r.id,
      on: !!toUnit && kg !== null,
      toUnit,
      mode: 'per',
      ratio: kg !== null ? String(kg) : '',
      basis: est ? `${est.basis} ≈ ${est.kgPerUnit.toLocaleString('th-TH')} กก.` : '',
    });
  }
  return plans;
}

/** Old units in one register unit for a row already converted to its bought unit: 1 ตร.ม. = 0.54 ถุง */
function backRatio(r: BoqRow, toUnit: string): { ratio: number; basis: string } | null {
  if (sameUnit(r.unit, 'ถุง')) {
    const c = estimateCementBags(r.description, toUnit, sameUnit(toUnit, 'กก.'), sameUnit(toUnit, 'ตัน'));
    const per = c?.perNew ?? (c?.newPerOld ? 1 / c.newPerOld : null);
    if (c && per) return { ratio: c.askPerNew ? 1 / per : (c.newPerOld ?? 0), basis: `แปลงกลับเป็นหน่วยในทะเบียน · ${c.basis}` };
  }
  if (sameUnit(r.unit, 'ก้อน') && sameUnit(toUnit, 'ตร.ม.')) {
    const b = estimateBricksPerM2(r.description) ?? estimateSlabsPerM2(r.description);
    if (b?.newPerOld) return { ratio: b.newPerOld, basis: `แปลงกลับเป็นหน่วยในทะเบียน · ${b.basis}` };
  }
  if (sameUnit(r.unit, 'แผ่น')) {
    const s = sameUnit(toUnit, 'ตร.ม.') ? estimateSlabsPerM2(r.description) : sameUnit(toUnit, 'ม.') ? estimatePiecesPerMetre(r.description) : null;
    if (s?.newPerOld) return { ratio: s.newPerOld, basis: `แปลงกลับเป็นหน่วยในทะเบียน · ${s.basis}` };
  }
  if (sameUnit(toUnit, 'กก.')) {
    const w = estimateSteelWeight(r.description);
    if (w && sameUnit(r.unit, w.unit)) return { ratio: 1 / w.kgPerUnit, basis: `แปลงกลับเป็นหน่วยในทะเบียน · ${w.basis} ≈ ${w.kgPerUnit} กก.` };
  }
  return null;
}

const money = (r: BoqRow) => computeBoqLine(toRowInput(r)).total.toNumber();

/**
 * Converts weight-counted rows (เหล็ก กก.) to the unit they are bought in: quantity ÷ weight per piece,
 * rates × weight per piece, so each row's money stays the same.
 */
export function BoqUnitConvertDialog({
  rows,
  unitRef,
  onApply,
  onClose,
}: {
  rows: BoqRow[];
  unitRef: UnitReference | null;
  onApply: (converted: Map<string, BoqRow>) => void;
  onClose: () => void;
}) {
  const [plans, setPlans] = useState<Plan[]>(() => convertCandidates(rows, unitRef));
  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const set = (id: string, patch: Partial<Plan>) => setPlans((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  // Each row is converted once per change of its plan: the exact search can try a few thousand quantities
  const results = useMemo(() => {
    const out = new Map<string, { row: BoqRow | null; ready: boolean }>();
    for (const p of plans) {
      const row = byId.get(p.id)!;
      const ratio = Number(p.ratio);
      const ready = !!p.toUnit.trim() && ratio > 0 && Number.isFinite(ratio);
      const newPerOld = p.mode === 'count' ? D(p.ratio || 0) : ready ? D(1).div(p.ratio) : D(0);
      out.set(p.id, { ready, row: ready ? convertRowExact(row, p.toUnit.trim(), newPerOld) : null });
    }
    return out;
  }, [plans, byId]);
  const converted = (p: Plan) => results.get(p.id)?.row ?? null;
  const chosen = plans.filter((p) => p.on && converted(p));
  const before = chosen.reduce((s, p) => s + money(byId.get(p.id)!), 0);
  const after = chosen.reduce((s, p) => s + money(converted(p)!), 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" role="dialog" aria-modal="true" aria-label="แปลงหน่วยและจำนวน">
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col rounded-xl bg-white text-xs shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">แปลงหน่วยและจำนวน</h2>
            <p className="mt-0.5 text-slate-600">
              เช่น เหล็ก กก. เป็น เส้น, อิฐ ตร.ม. เป็น ก้อน, ปูน กก. หรือ ตร.ม. เป็น ถุง: จำนวนและราคาต่อหน่วยคิดใหม่ ยอดเงินแต่ละแถวเท่าเดิมทุกสตางค์ ตรวจอัตราแปลงให้ตรงกับที่ซื้อจริงก่อนกดแปลง
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="ปิด">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-5 py-3">
          {plans.length === 0 ? (
            <p className="py-8 text-center text-slate-500">ไม่มีแถวเหล็ก อิฐ หรือปูนที่แปลงได้ และไม่มีแถวที่นับคนละหน่วยกับสินค้าในทะเบียน</p>
          ) : (
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b border-slate-300 text-left text-slate-700">
                  <th className="w-8 py-1.5" />
                  <th className="py-1.5 pr-2">รายการ</th>
                  <th className="py-1.5 pr-2 text-right">เดิม</th>
                  <th className="w-24 py-1.5 pr-2">หน่วยใหม่</th>
                  <th className="w-52 py-1.5 pr-2">อัตราแปลง</th>
                  <th className="py-1.5 pr-2 text-right">ใหม่</th>
                  <th className="py-1.5 text-right">ยอดเงิน</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {plans.map((p) => {
                  const row = byId.get(p.id)!;
                  const out = converted(p);
                  return (
                    <tr key={p.id} className={p.on ? '' : 'text-slate-400'}>
                      <td className="py-1.5">
                        <input type="checkbox" checked={p.on} onChange={(e) => set(p.id, { on: e.target.checked })} aria-label={`แปลง ${row.description}`} />
                      </td>
                      <td className="py-1.5 pr-2">
                        <div className="font-medium text-slate-800">{row.description}</div>
                        {p.basis && <div className="text-[11px] text-slate-500">ค่ามาตรฐาน: {p.basis}</div>}
                      </td>
                      <td className="whitespace-nowrap py-1.5 pr-2 text-right font-mono">
                        {row.qty === '' ? '-' : row.qty.toLocaleString('th-TH')} {row.unit}
                      </td>
                      <td className="py-1.5 pr-2">
                        <input
                          value={p.toUnit}
                          onChange={(e) => set(p.id, { toUnit: e.target.value })}
                          list="boq-register-units"
                          aria-label={`หน่วยใหม่ของ ${row.description}`}
                          className="w-full rounded border border-slate-300 px-1.5 py-1"
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <div className="flex items-center gap-1 whitespace-nowrap text-slate-500">
                          <span>1 {p.mode === 'count' ? row.unit : p.toUnit || 'หน่วยใหม่'} =</span>
                          <input
                            type="number"
                            min={0}
                            step="any"
                            value={p.ratio}
                            onChange={(e) => set(p.id, { ratio: e.target.value, on: e.target.value !== '' && Number(e.target.value) > 0 ? true : p.on })}
                            aria-label={`อัตราแปลงของ ${row.description}`}
                            className="w-20 rounded border border-slate-300 px-1.5 py-1 text-right font-mono text-slate-900"
                          />
                          <span>{p.mode === 'count' ? p.toUnit || 'หน่วยใหม่' : row.unit}</span>
                        </div>
                      </td>
                      <td className="whitespace-nowrap py-1.5 pr-2 text-right font-mono">
                        {out ? (
                          `${out.qty === '' ? '-' : out.qty.toLocaleString('th-TH', { maximumFractionDigits: 3 })} ${out.unit}`
                        ) : results.get(p.id)?.ready ? (
                          <span className="font-sans text-[11px] text-amber-700" title="ไม่มีจำนวนใกล้เคียงที่ทำให้ยอดเงินเท่าเดิมทุกสตางค์ แถวนี้จะไม่ถูกแปลง">
                            ยอดเงินไม่ลงตัว ไม่แปลง
                          </span>
                        ) : (
                          '-'
                        )}
                      </td>
                      <td className="whitespace-nowrap py-1.5 text-right font-mono">
                        {formatMoneyDisplay(money(row))}
                        {out && Math.abs(money(out) - money(row)) >= 0.005 && (
                          <div className="text-[11px] text-amber-700">→ {formatMoneyDisplay(money(out))}</div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-5 py-3">
          <span className="text-slate-600">
            แปลง {chosen.length} แถว · ยอดเงิน {formatMoneyDisplay(before)} → {formatMoneyDisplay(after)} บาท
            {Math.abs(after - before) >= 0.005 && <span className="text-amber-700"> (ต่างจากปัดเศษ {formatMoneyDisplay(after - before)})</span>}
          </span>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50">
              ยกเลิก
            </button>
            <button
              type="button"
              disabled={chosen.length === 0}
              onClick={() => onApply(new Map(chosen.map((p) => [p.id, converted(p)!])))}
              className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              แปลง {chosen.length} แถว
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
