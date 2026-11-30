'use client';

import React, { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { EXPENSE_EVIDENCE, EXPENSE_EVIDENCE_LABELS, type ExpenseEvidence } from '@/domain/advance';
import { PETTY_CASH_PAY_METHODS, PETTY_CASH_PAY_METHOD_LABELS, type PettyCashClaimStatus, type PettyCashPayMethod } from '@/domain/petty-cash';
import { bangkokDateString } from '@/domain/thai';
import { DateInput } from '@/components/date-input';
import { SearchSelect } from '@/components/search-select';
import {
  addVoucherAction,
  cancelClaimAction,
  closeFundAction,
  decidePettyCashClaimAction,
  payClaimAction,
  removeVoucherAction,
  requestClaimAction,
  type PcResult,
} from '../actions';

const inputClass = 'w-full px-3 py-2 border border-slate-200 rounded-lg focus:outline-hidden focus:border-brand';
const baht = (n: number) => n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function useSubmit() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const submit = <T,>(fn: () => Promise<PcResult<T>>, onOk?: (value: T) => void) => {
    setError(null);
    startTransition(async () => {
      const r = await fn();
      if (!r.ok) {
        setError(r.error);
        return;
      }
      onOk?.(r.value);
      router.refresh();
    });
  };
  return { isPending, error, submit };
}

const ErrorText = ({ error }: { error: string | null }) => (error ? <p role="alert" className="text-red-600 font-medium">{error}</p> : null);

export function VoucherForm({
  fundId,
  onHand,
  defaultProjectId,
  projects,
  substitutes,
}: {
  fundId: string;
  onHand: number;
  defaultProjectId: string;
  projects: { id: string; label: string }[];
  substitutes: { id: string; number: string; total: number }[];
}) {
  const { isPending, error, submit } = useSubmit();
  const blank = { spentOn: bangkokDateString(), description: '', paidTo: '', projectId: defaultProjectId, amount: 0, vat: 0, evidence: 'RECEIPT' as ExpenseEvidence, reference: '', substituteId: '' };
  const [v, setV] = useState(blank);
  const [saved, setSaved] = useState<string | null>(null);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setSaved(null);
        submit(
          () =>
            addVoucherAction(fundId, {
              ...v,
              projectId: v.projectId || null,
              substituteId: v.evidence === 'SUBSTITUTE' ? v.substituteId || null : null,
            }),
          (number) => {
            setSaved(`บันทึก ${number} แล้ว`);
            setV({ ...blank, spentOn: v.spentOn, projectId: v.projectId });
          },
        );
      }}
      className="bg-white rounded-xl border border-slate-200 p-4 space-y-2"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-bold text-sm">บันทึกจ่ายเงินสดย่อย</h2>
        <span className="text-slate-500">
          จ่ายได้อีก <span className="font-mono font-semibold">{baht(onHand)}</span> บาท
        </span>
      </div>
      <fieldset disabled={isPending} className="grid grid-cols-2 gap-2">
        <label>
          <span className="block text-slate-600">วันที่จ่าย</span>
          <DateInput value={v.spentOn} onChange={(e) => setV({ ...v, spentOn: e.target.value })} className={`${inputClass} font-mono`} />
        </label>
        <label>
          <span className="block text-slate-600">จำนวนเงิน (รวม VAT) *</span>
          <input type="number" min={0.01} max={onHand} step="0.01" required value={v.amount || ''} onChange={(e) => setV({ ...v, amount: Number(e.target.value) || 0 })} className={`${inputClass} font-mono`} />
        </label>
        <label className="col-span-2">
          <span className="block text-slate-600">รายการ *</span>
          <input required placeholder="เช่น ค่าน้ำดื่มคนงาน" value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} className={inputClass} />
        </label>
        <label>
          <span className="block text-slate-600">จ่ายให้ (ร้าน/ผู้รับเงิน)</span>
          <input value={v.paidTo} onChange={(e) => setV({ ...v, paidTo: e.target.value })} className={inputClass} />
        </label>
        <label>
          <span className="block text-slate-600">VAT ในบิล (ถ้ามี)</span>
          <input type="number" min={0} step="0.01" value={v.vat || ''} onChange={(e) => setV({ ...v, vat: Number(e.target.value) || 0 })} className={`${inputClass} font-mono`} />
        </label>
        <label className="col-span-2">
          <span className="block text-slate-600">โครงการ</span>
          <SearchSelect value={v.projectId} onChange={(e) => setV({ ...v, projectId: e.target.value })} className={inputClass}>
            <option value="">สำนักงาน / ไม่ระบุโครงการ</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </SearchSelect>
        </label>
        <label>
          <span className="block text-slate-600">หลักฐาน</span>
          <select value={v.evidence} onChange={(e) => setV({ ...v, evidence: e.target.value as ExpenseEvidence })} className={inputClass}>
            {EXPENSE_EVIDENCE.map((ev) => (
              <option key={ev} value={ev}>
                {EXPENSE_EVIDENCE_LABELS[ev]}
              </option>
            ))}
          </select>
        </label>
        {v.evidence === 'SUBSTITUTE' ? (
          <label>
            <span className="block text-slate-600">ใบรับรองแทนใบเสร็จ (อนุมัติแล้ว)</span>
            <SearchSelect required value={v.substituteId} onChange={(e) => setV({ ...v, substituteId: e.target.value })} className={inputClass}>
              <option value="">— เลือก —</option>
              {substitutes.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.number} ({s.total.toLocaleString('th-TH')})
                </option>
              ))}
            </SearchSelect>
          </label>
        ) : (
          <label>
            <span className="block text-slate-600">เลขที่ใบเสร็จ / อ้างอิง</span>
            <input value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} className={inputClass} />
          </label>
        )}
      </fieldset>
      <div className="flex items-center gap-3">
        <button type="submit" disabled={isPending} className="px-4 py-2 rounded-lg bg-brand text-white font-semibold disabled:opacity-50">
          บันทึกรายการจ่าย
        </button>
        {saved && <span className="text-emerald-700">{saved}</span>}
      </div>
      <ErrorText error={error} />
    </form>
  );
}

export function RemoveVoucherButton({ voucherId }: { voucherId: string }) {
  const { isPending, error, submit } = useSubmit();
  return (
    <>
      <button
        type="button"
        disabled={isPending}
        onClick={() => {
          if (confirm('ลบรายการจ่ายนี้?')) submit(() => removeVoucherAction(voucherId));
        }}
        className="text-red-600 hover:underline"
      >
        ลบ
      </button>
      {error && <span className="text-red-600">{error}</span>}
    </>
  );
}

export function RequestClaimButton({ fundId, disabled }: { fundId: string; disabled: boolean }) {
  const { isPending, error, submit } = useSubmit();
  return (
    <div className="space-y-1">
      <button
        type="button"
        disabled={disabled || isPending}
        onClick={() => confirm('รวมรายการที่ยังไม่ได้เบิกเป็นใบเบิกชดเชยและส่งขออนุมัติ?') && submit(() => requestClaimAction(fundId))}
        className="px-4 py-2 rounded-lg bg-brand text-white font-semibold disabled:opacity-50"
      >
        ขอเบิกชดเชย
      </button>
      <ErrorText error={error} />
    </div>
  );
}

export function ClaimButtons({
  claimId,
  status,
  canDecide,
  canPay,
  canCancel,
}: {
  claimId: string;
  status: PettyCashClaimStatus;
  canDecide: boolean;
  canPay: boolean;
  canCancel: boolean;
}) {
  const { isPending, error, submit } = useSubmit();
  const [paying, setPaying] = useState(false);
  const [paidOn, setPaidOn] = useState(bangkokDateString());
  const [method, setMethod] = useState<PettyCashPayMethod>('CASH');

  return (
    <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
      {status === 'PENDING' && canDecide && (
        <>
          <button
            type="button"
            disabled={isPending}
            onClick={() => confirm('อนุมัติใบเบิกชดเชยนี้?') && submit(() => decidePettyCashClaimAction(claimId, true, ''))}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold disabled:opacity-50"
          >
            อนุมัติ
          </button>
          <button
            type="button"
            disabled={isPending}
            onClick={() => {
              const note = prompt('เหตุผลที่ไม่อนุมัติ');
              if (note !== null) submit(() => decidePettyCashClaimAction(claimId, false, note));
            }}
            className="px-3 py-1.5 rounded-lg border border-red-200 text-red-600 disabled:opacity-50"
          >
            ไม่อนุมัติ
          </button>
        </>
      )}
      {status === 'APPROVED' && canPay && !paying && (
        <button type="button" onClick={() => setPaying(true)} className="px-3 py-1.5 rounded-lg bg-brand text-white font-semibold">
          จ่ายคืนเงินสดย่อย
        </button>
      )}
      {status === 'APPROVED' && canPay && paying && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit(() => payClaimAction(claimId, paidOn, method));
          }}
          className="flex flex-wrap items-center gap-2"
        >
          <DateInput value={paidOn} onChange={(e) => setPaidOn(e.target.value)} className="px-2 py-1.5 border border-slate-200 rounded-lg font-mono" aria-label="วันที่จ่ายคืน" />
          <select aria-label="จ่ายโดย" value={method} onChange={(e) => setMethod(e.target.value as PettyCashPayMethod)} className="px-2 py-1.5 border border-slate-200 rounded-lg">
            {PETTY_CASH_PAY_METHODS.map((m) => (
              <option key={m} value={m}>
                {PETTY_CASH_PAY_METHOD_LABELS[m]}
              </option>
            ))}
          </select>
          <button type="submit" disabled={isPending} className="px-3 py-1.5 rounded-lg bg-brand text-white font-semibold disabled:opacity-50">
            ยืนยันจ่ายคืน
          </button>
          <button type="button" onClick={() => setPaying(false)} className="px-2 py-1.5 text-slate-500">
            ยกเลิก
          </button>
        </form>
      )}
      {(status === 'PENDING' || status === 'APPROVED') && canCancel && !paying && (
        <button
          type="button"
          disabled={isPending}
          onClick={() => confirm('ยกเลิกใบเบิกชดเชยนี้? รายการจ่ายจะกลับไปรอเบิกใหม่') && submit(() => cancelClaimAction(claimId))}
          className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-600 disabled:opacity-50"
        >
          ยกเลิกใบเบิก
        </button>
      )}
      {error && <span role="alert" className="text-red-600">{error}</span>}
    </div>
  );
}

export function CloseFundForm({ fundId, canClose, amount }: { fundId: string; canClose: boolean; amount: number }) {
  const { isPending, error, submit } = useSubmit();
  const [closedOn, setClosedOn] = useState(bangkokDateString());
  const [method, setMethod] = useState<PettyCashPayMethod>('CASH');
  return (
    <section className="bg-white rounded-xl border border-slate-200 p-4 space-y-2">
      <h2 className="font-bold text-sm">ปิดวงเงินสดย่อย</h2>
      <p className="text-slate-500">
        {canClose
          ? `ผู้ถือเงินคืนเงินสดครบวงเงิน ${baht(amount)} บาท แล้วจึงปิดวงเงิน`
          : 'ปิดได้เมื่อทุกรายการจ่ายเบิกชดเชยครบแล้ว (เงินสดคงเหลือเท่ากับวงเงิน)'}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (confirm('ปิดวงเงินสดย่อยนี้? หลังปิดจะบันทึกจ่ายเพิ่มไม่ได้')) submit(() => closeFundAction(fundId, closedOn, method));
        }}
        className="flex flex-wrap items-center gap-2"
      >
        <fieldset disabled={!canClose || isPending} className="flex flex-wrap items-center gap-2">
          <DateInput value={closedOn} onChange={(e) => setClosedOn(e.target.value)} className="px-2 py-1.5 border border-slate-200 rounded-lg font-mono" aria-label="วันที่รับเงินคืน" />
          <select aria-label="รับเงินคืนเป็น" value={method} onChange={(e) => setMethod(e.target.value as PettyCashPayMethod)} className="px-2 py-1.5 border border-slate-200 rounded-lg">
            {PETTY_CASH_PAY_METHODS.map((m) => (
              <option key={m} value={m}>
                {PETTY_CASH_PAY_METHOD_LABELS[m]}
              </option>
            ))}
          </select>
          <button type="submit" className="px-3 py-1.5 rounded-lg border border-red-200 text-red-600 font-semibold disabled:opacity-50">
            ปิดวงเงิน
          </button>
        </fieldset>
      </form>
      <ErrorText error={error} />
    </section>
  );
}
