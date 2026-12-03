'use client';

import React, { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import type { Role } from '@/db/schema';
import { DELEGABLE_ROLE_LABELS, DELEGATION_STATE_LABELS, type DelegationState } from '@/domain/delegation';
import { formatThaiDate } from '@/domain/thai';
import { DateInput } from '@/components/date-input';
import { SearchSelect } from '@/components/search-select';
import type { DelegationRow } from '@/server/services/delegations';
import { cancelDelegationAction, createDelegationAction } from './actions';

const fieldClass = 'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs focus:border-brand focus:outline-hidden';

const STATE_CLASS: Record<DelegationState, string> = {
  ACTIVE: 'bg-emerald-50 text-emerald-700',
  UPCOMING: 'bg-amber-50 text-amber-700',
  ENDED: 'bg-slate-100 text-slate-500',
  CANCELLED: 'bg-slate-100 text-slate-400 line-through',
};

interface Props {
  rows: DelegationRow[];
  approvers: { id: string; name: string; roles: Role[] }[];
  people: { id: string; name: string }[];
  meId: string;
  today: string;
}

export function DelegatesClient({ rows, approvers, people, meId, today }: Props) {
  const router = useRouter();
  const [delegatorId, setDelegatorId] = useState(approvers.find((a) => a.id === meId)?.id ?? approvers[0]?.id ?? '');
  const [delegateId, setDelegateId] = useState('');
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const r = await createDelegationAction({ delegatorId, delegateId, startDate, endDate, reason });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setDelegateId('');
      setEndDate('');
      setReason('');
      router.refresh();
    });
  };

  const cancel = (id: string) => {
    setError(null);
    startTransition(async () => {
      const r = await cancelDelegationAction(id);
      if (!r.ok) setError(r.error);
      router.refresh();
    });
  };

  const delegator = approvers.find((a) => a.id === delegatorId);

  return (
    <div className="space-y-4 font-sans text-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold tracking-tight text-slate-900">ผู้อนุมัติแทน</h1>
        <Link href="/approvals" prefetch={false} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50">
          <ArrowLeft className="h-3.5 w-3.5" /> กลับ K Tec Approve
        </Link>
      </div>

      {approvers.length > 0 && (
        <form onSubmit={save} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-xs shadow-xs">
          <h2 className="text-sm font-bold text-slate-900">ตั้งผู้อนุมัติแทน</h2>
          <p className="text-slate-600">
            ช่วงวันที่เลือก ผู้อนุมัติแทนจะเห็นเอกสารที่รอ{delegator ? ` ${delegator.name}` : 'ผู้อนุมัติ'}ใน K Tec Approve และกดอนุมัติหรือไม่อนุมัติได้ ระบบบันทึกว่า &quot;อนุมัติแทน&quot; ไว้กับเอกสาร
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="block">
              <span className="mb-1 block font-medium text-slate-700">ผู้อนุมัติ (คนที่ไม่อยู่)</span>
              {approvers.length === 1 ? (
                <div className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">{approvers[0].name}</div>
              ) : (
                <SearchSelect value={delegatorId} onChange={(e) => setDelegatorId(e.target.value)} className={fieldClass} aria-label="ผู้อนุมัติ">
                  {approvers.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.roles.map((r) => DELEGABLE_ROLE_LABELS[r]).join(', ')})
                    </option>
                  ))}
                </SearchSelect>
              )}
            </label>
            <label className="block">
              <span className="mb-1 block font-medium text-slate-700">
                ผู้อนุมัติแทน <span className="text-red-500">*</span>
              </span>
              <SearchSelect value={delegateId} onChange={(e) => setDelegateId(e.target.value)} className={fieldClass} aria-label="ผู้อนุมัติแทน" placeholder="ค้นหาชื่อ...">
                <option value="">เลือกผู้อนุมัติแทน</option>
                {people
                  .filter((p) => p.id !== delegatorId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </SearchSelect>
            </label>
            <label className="block">
              <span className="mb-1 block font-medium text-slate-700">
                ตั้งแต่วันที่ <span className="text-red-500">*</span>
              </span>
              <DateInput value={startDate} min={today} max={endDate || undefined} onChange={(e) => setStartDate(e.target.value)} className={fieldClass} required />
            </label>
            <label className="block">
              <span className="mb-1 block font-medium text-slate-700">
                ถึงวันที่ <span className="text-red-500">*</span>
              </span>
              <DateInput value={endDate} min={startDate || today} onChange={(e) => setEndDate(e.target.value)} className={fieldClass} required />
            </label>
          </div>
          <label className="block">
            <span className="mb-1 block font-medium text-slate-700">เหตุผล (ถ้ามี)</span>
            <input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="เช่น ลาพักร้อน" className={fieldClass} />
          </label>
          {error && (
            <p role="alert" className="font-medium text-red-600">
              {error}
            </p>
          )}
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={isPending || !delegatorId || !delegateId || !startDate || !endDate}
              className="rounded-lg bg-brand px-4 py-2 font-semibold text-white hover:opacity-90 disabled:opacity-50"
            >
              {isPending ? 'กำลังบันทึก...' : 'บันทึกผู้อนุมัติแทน'}
            </button>
          </div>
        </form>
      )}
      {approvers.length === 0 && error && (
        <p role="alert" className="text-xs font-medium text-red-600">
          {error}
        </p>
      )}

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        <h2 className="border-b border-slate-100 px-4 py-3 text-sm font-bold text-slate-900">รายการผู้อนุมัติแทน</h2>
        {rows.length === 0 ? (
          <p className="py-10 text-center text-xs text-slate-500">ยังไม่มีรายการ</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-xs">
              <thead className="bg-slate-50 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 text-left font-medium">ผู้อนุมัติ</th>
                  <th className="px-3 py-2.5 text-left font-medium">ผู้อนุมัติแทน</th>
                  <th className="px-3 py-2.5 text-left font-medium">ช่วงวันที่</th>
                  <th className="px-3 py-2.5 text-left font-medium">เหตุผล</th>
                  <th className="px-3 py-2.5 text-left font-medium">ตั้งโดย</th>
                  <th className="px-3 py-2.5 text-left font-medium">สถานะ</th>
                  <th className="px-4 py-2.5 text-right font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-3 font-semibold text-slate-900">{r.delegatorName}</td>
                    <td className="px-3 py-3">{r.delegateName}</td>
                    <td className="whitespace-nowrap px-3 py-3 text-slate-600">
                      {formatThaiDate(r.startDate)} – {formatThaiDate(r.endDate)}
                    </td>
                    <td className="px-3 py-3 text-slate-600">{r.reason || '-'}</td>
                    <td className="px-3 py-3 text-slate-600">
                      {r.createdByName}
                      {r.cancelledByName && <div className="text-slate-400">ยกเลิกโดย {r.cancelledByName}</div>}
                    </td>
                    <td className="px-3 py-3">
                      <span className={`rounded-full px-2 py-0.5 font-semibold ${STATE_CLASS[r.state]}`}>{DELEGATION_STATE_LABELS[r.state]}</span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      {r.canCancel && (
                        <button
                          type="button"
                          disabled={isPending}
                          onClick={() => cancel(r.id)}
                          className="rounded-md border border-red-200 bg-white px-3 py-1.5 font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50"
                        >
                          ยกเลิก
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
