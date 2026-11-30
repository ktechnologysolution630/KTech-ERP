'use client';

import React, { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus, X } from 'lucide-react';
import { PETTY_CASH_FUND_STATUS_LABELS, PETTY_CASH_PAY_METHODS, PETTY_CASH_PAY_METHOD_LABELS, type PettyCashPayMethod } from '@/domain/petty-cash';
import { bangkokDateString } from '@/domain/thai';
import type { PettyCashFundList } from '@/server/services/petty-cash';
import { DateInput } from '@/components/date-input';
import { SearchSelect } from '@/components/search-select';
import { openFundAction } from './actions';

const baht = (n: number) => n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const inputClass = 'w-full px-3 py-2 border border-slate-200 rounded-lg focus:outline-hidden focus:border-brand';

type Option = { id: string; label: string };
type FundForm = { name: string; custodianId: string; projectId: string; amount: number; openedOn: string; openMethod: PettyCashPayMethod; note: string };

export function PettyCashClient({ data, currentUserId, projects, custodians }: { data: PettyCashFundList; currentUserId: string; projects: Option[]; custodians: Option[] }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [showClosed, setShowClosed] = useState(false);
  const [form, setForm] = useState<FundForm | null>(null);
  const [error, setError] = useState<string | null>(null);

  const rows = data.rows.filter((r) => showClosed || r.status === 'ACTIVE');
  const closedCount = data.rows.length - data.rows.filter((r) => r.status === 'ACTIVE').length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">เงินสดย่อย</h1>
          <p className="text-xs text-slate-500">ตั้งวงเงิน → บันทึกจ่าย → ขอเบิกชดเชย → อนุมัติ → จ่ายคืนให้ครบวงเงิน</p>
        </div>
        {data.permissions.manage && (
          <button
            type="button"
            onClick={() => setForm({ name: '', custodianId: '', projectId: '', amount: 0, openedOn: bangkokDateString(), openMethod: 'CASH', note: '' })}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-brand text-white text-xs font-medium hover:bg-blue-700"
          >
            <Plus className="w-3.5 h-3.5" /> ตั้งวงเงินสดย่อย
          </button>
        )}
      </div>

      <div className="grid grid-cols-3 gap-3 text-xs">
        {[
          ['วงเงินรวม', data.totals.amount],
          ['เงินสดคงเหลือ', data.totals.onHand],
          ['จ่ายแล้ว รอเบิกชดเชย', data.totals.unreimbursed],
        ].map(([k, v]) => (
          <div key={k as string} className="bg-white rounded-xl border border-slate-200 p-4">
            <div className="text-slate-500">{k}</div>
            <div className="font-mono font-bold text-base">{baht(v as number)} บาท</div>
          </div>
        ))}
      </div>

      {closedCount > 0 && (
        <label className="inline-flex items-center gap-2 text-xs text-slate-600">
          <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> แสดงวงเงินที่ปิดแล้ว ({closedCount})
        </label>
      )}

      <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto shadow-xs">
        <table className="w-full text-xs min-w-[860px]">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="px-3 py-2 text-left">เลขที่ / ชื่อวงเงิน</th>
              <th className="px-3 py-2 text-left">ผู้ถือเงิน</th>
              <th className="px-3 py-2 text-left">โครงการ</th>
              <th className="px-3 py-2 text-right">วงเงิน</th>
              <th className="px-3 py-2 text-right">รอเบิกชดเชย</th>
              <th className="px-3 py-2 text-right">เงินสดคงเหลือ</th>
              <th className="px-3 py-2 text-left">สถานะ</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} className="py-12 text-center text-slate-400">
                  {data.permissions.manage ? 'ยังไม่มีวงเงินสดย่อย กด "ตั้งวงเงินสดย่อย" เพื่อเริ่ม' : 'คุณยังไม่ได้ถือเงินสดย่อย ฝ่ายการเงินเป็นผู้ตั้งวงเงินให้'}
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <tr key={r.id} className="hover:bg-slate-50">
                <td className="px-3 py-2">
                  <Link href={`/petty-cash/${r.id}`} className="font-mono text-brand hover:underline">
                    {r.number}
                  </Link>
                  <div className="text-slate-700">{r.name}</div>
                </td>
                <td className="px-3 py-2">
                  {r.custodianName}
                  {r.custodianId === currentUserId && <span className="text-slate-400"> (ฉัน)</span>}
                </td>
                <td className="px-3 py-2">{r.projectName ?? 'สำนักงาน'}</td>
                <td className="px-3 py-2 text-right font-mono">{baht(r.amount)}</td>
                <td className="px-3 py-2 text-right font-mono">{baht(r.unreimbursed)}</td>
                <td className="px-3 py-2 text-right font-mono font-semibold">{baht(r.onHand)}</td>
                <td className="px-3 py-2">
                  {PETTY_CASH_FUND_STATUS_LABELS[r.status]}
                  {r.openClaims > 0 && <span className="ml-1 px-1.5 py-0.5 rounded bg-amber-50 text-amber-700">ใบเบิกรอดำเนินการ {r.openClaims}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {form && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              startTransition(async () => {
                const r = await openFundAction({ ...form, projectId: form.projectId || null });
                if (!r.ok) {
                  setError(r.error);
                  return;
                }
                setForm(null);
                router.push(`/petty-cash/${r.value}`);
              });
            }}
            className="bg-white rounded-xl shadow-xl border border-slate-200 max-w-md w-full p-5 space-y-3 text-xs"
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <h2 className="font-bold text-sm">ตั้งวงเงินสดย่อย</h2>
              <button type="button" onClick={() => setForm(null)} className="text-slate-400" aria-label="ปิด">
                <X className="w-4 h-4" />
              </button>
            </div>
            <fieldset disabled={isPending} className="space-y-3">
              <label className="block">
                <span className="block font-medium text-slate-700 mb-1">ชื่อวงเงิน *</span>
                <input required placeholder="เช่น เงินสดย่อยหน้างาน A" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputClass} />
              </label>
              <label className="block">
                <span className="block font-medium text-slate-700 mb-1">ผู้ถือเงิน *</span>
                <SearchSelect required value={form.custodianId} onChange={(e) => setForm({ ...form, custodianId: e.target.value })} className={inputClass}>
                  <option value="">— เลือกพนักงาน —</option>
                  {custodians.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.label}
                    </option>
                  ))}
                </SearchSelect>
              </label>
              <label className="block">
                <span className="block font-medium text-slate-700 mb-1">โครงการ</span>
                <SearchSelect value={form.projectId} onChange={(e) => setForm({ ...form, projectId: e.target.value })} className={inputClass}>
                  <option value="">สำนักงาน / ไม่ระบุโครงการ</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </SearchSelect>
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="block font-medium text-slate-700 mb-1">วงเงิน (บาท) *</span>
                  <input type="number" min={0.01} step="0.01" required value={form.amount || ''} onChange={(e) => setForm({ ...form, amount: Number(e.target.value) || 0 })} className={`${inputClass} font-mono`} />
                </label>
                <label className="block">
                  <span className="block font-medium text-slate-700 mb-1">วันที่จ่ายวงเงิน</span>
                  <DateInput value={form.openedOn} onChange={(e) => setForm({ ...form, openedOn: e.target.value })} className={`${inputClass} font-mono`} />
                </label>
              </div>
              <label className="block">
                <span className="block font-medium text-slate-700 mb-1">จ่ายวงเงินโดย</span>
                <select value={form.openMethod} onChange={(e) => setForm({ ...form, openMethod: e.target.value as PettyCashPayMethod })} className={inputClass}>
                  {PETTY_CASH_PAY_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {PETTY_CASH_PAY_METHOD_LABELS[m]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="block font-medium text-slate-700 mb-1">หมายเหตุ</span>
                <input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} className={inputClass} />
              </label>
            </fieldset>
            {error && <p role="alert" className="text-red-600 font-medium">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setForm(null)} className="px-3 py-1.5 border border-slate-200 rounded-lg">ยกเลิก</button>
              <button type="submit" disabled={isPending} className="px-4 py-1.5 bg-brand text-white rounded-lg font-semibold disabled:opacity-60">
                {isPending ? 'กำลังบันทึก...' : 'ตั้งวงเงิน'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
