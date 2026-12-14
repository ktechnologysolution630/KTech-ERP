'use client';

import { useState, useTransition } from 'react';
import { DateInput } from '@/components/date-input';
import { CREDIT_BASIS_LABEL, computeDueDate, describeSchedule } from '@/domain/payment-terms';
import { formatThaiDate } from '@/domain/thai';
import type { PoBillingInfo } from '@/server/services/invoice';
import { createInvoiceAction } from '../actions';

const input = 'w-full rounded-lg border border-slate-300 px-3 py-2';
const label = 'block text-xs font-medium text-slate-700 mb-1';

export function InvoiceForm({
  pos,
  billing,
  initialPoId,
  today,
  fromBill = null,
}: {
  pos: { id: string; number: string; vendorName: string; gross: string; vatRate: number }[];
  billing: PoBillingInfo[];
  initialPoId: string;
  today: string;
  /** The bill the admin sent accounting, when the form was opened from รับบิล */
  fromBill?: { billNo: string; billDate: string; amount: string } | null;
}) {
  const [poId, setPoId] = useState(initialPoId);
  const [invoiceDate, setInvoiceDate] = useState(fromBill?.billDate ?? today);
  const [error, setError] = useState<string | null>(null);
  // A bill's amount includes VAT: split it at the PO's rate
  const initialRate = pos.find((p) => p.id === initialPoId)?.vatRate ?? 0;
  const billBeforeVat = fromBill ? (Math.round((Number(fromBill.amount) * 100) / (1 + initialRate / 100)) / 100).toFixed(2) : '';
  const billVat = fromBill ? (Math.round((Number(fromBill.amount) - Number(billBeforeVat)) * 100) / 100).toFixed(2) : '0.00';
  const [beforeVat, setBeforeVat] = useState(billBeforeVat);
  const [vat, setVat] = useState(billVat);
  // VAT follows the amount at the PO's rate until someone types their own (a bill can differ by a satang)
  const [vatTouched, setVatTouched] = useState(false);
  const vatRate = pos.find((p) => p.id === poId)?.vatRate ?? 0;
  const vatFor = (amount: string, rate: number) => {
    const n = Number(amount);
    return Number.isFinite(n) && amount !== '' ? (Math.round(n * rate) / 100).toFixed(2) : '0.00';
  };
  const [pending, startTransition] = useTransition();

  const info = billing.find((b) => b.poId === poId);
  const isCredit = info?.paymentType === 'CREDIT';
  const preview =
    isCredit && info.lastReceivedDate && invoiceDate
      ? computeDueDate({
          invoiceDate,
          receivedDate: info.lastReceivedDate,
          terms: { billingSchedule: info.billingSchedule, creditBasis: info.creditBasis, creditDays: info.creditDays ?? 0, chequeSchedule: info.chequeSchedule },
        })
      : null;

  return (
    <form
      action={(fd) => {
        setError(null);
        startTransition(async () => {
          const r = await createInvoiceAction({
            poId,
            invoiceNo: String(fd.get('invoiceNo') ?? ''),
            invoiceDate: String(fd.get('invoiceDate') ?? ''),
            isTaxInvoice: fd.get('isTaxInvoice') === 'on',
            beforeVat: String(fd.get('beforeVat') ?? '0'),
            vat: String(fd.get('vat') ?? '0'),
            dueDate: String(fd.get('dueDate') ?? ''),
          });
          // Success redirects away; only a refusal comes back
          if (r && !r.ok) setError(r.error);
        });
      }}
      className="rounded-xl border border-slate-200 bg-white p-6 space-y-4 text-sm"
    >
      {fromBill && (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
          กรอกให้จากบิลที่แอดมินส่งมา (ยอด ฿{fromBill.amount}) ตรวจกับใบจริงแล้วกดบันทึก ระบบจะตั้งเจ้าหนี้และนับวันครบกำหนดให้
        </p>
      )}
      <div>
        <label className={label}>ใบสั่งซื้อ (PO) *</label>
        <select
          name="poId"
          value={poId}
          onChange={(e) => {
            setPoId(e.target.value);
            if (!vatTouched) setVat(vatFor(beforeVat, pos.find((p) => p.id === e.target.value)?.vatRate ?? 0));
          }}
          required
          className={input}
        >
          <option value="">-- เลือก PO --</option>
          {pos.map((p) => (
            <option key={p.id} value={p.id}>
              {p.number} · {p.vendorName} (฿{p.gross})
            </option>
          ))}
        </select>
      </div>

      {isCredit && (
        <div className={`rounded-lg border p-3 text-xs ${info.lastReceivedDate ? 'border-blue-200 bg-blue-50 text-blue-900' : 'border-red-200 bg-red-50 text-red-800'}`}>
          <p>
            เงื่อนไข: เครดิต {info.creditDays ?? 0} วัน · {CREDIT_BASIS_LABEL[info.creditBasis]} · วางบิล {describeSchedule(info.billingSchedule, 'ได้ทุกวัน')} · รับเช็ค{' '}
            {describeSchedule(info.chequeSchedule, 'ไม่กำหนดรอบ')}
          </p>
          {!info.lastReceivedDate ? (
            <p className="mt-1 font-semibold">ยังไม่มีการรับของใน PO นี้ — วางบิลได้หลังรับของแล้วเท่านั้น</p>
          ) : (
            preview && (
              <p className="mt-1 font-semibold">
                รับของล่าสุด {formatThaiDate(info.lastReceivedDate)} → วันวางบิล {formatThaiDate(preview.billingDate)} → ครบกำหนดจ่าย {formatThaiDate(preview.dueDate)}
              </p>
            )
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={label}>เลขที่ใบแจ้งหนี้ / ใบกำกับภาษี *</label>
          <input type="text" name="invoiceNo" required defaultValue={fromBill?.billNo ?? ''} className={input} />
        </div>
        <div>
          <label className={label}>วันที่เอกสาร *</label>
          <DateInput name="invoiceDate" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} required className={input} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={label}>ยอดก่อน VAT (บาท) *</label>
          <input
            type="number"
            step="0.01"
            name="beforeVat"
            required
            value={beforeVat}
            onChange={(e) => {
              setBeforeVat(e.target.value);
              if (!vatTouched) setVat(vatFor(e.target.value, vatRate));
            }}
            className={input}
          />
        </div>
        <div>
          <label className={label}>VAT (บาท) *{vatRate > 0 && <span className="font-normal text-slate-500"> · คำนวณ {vatRate}% ตาม PO</span>}</label>
          <input
            type="number"
            step="0.01"
            name="vat"
            required
            value={vat}
            onChange={(e) => {
              setVat(e.target.value);
              setVatTouched(true);
            }}
            className={input}
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 items-center">
        <div>
          <label className={label}>วันครบกำหนดชำระ (เว้นว่างให้ระบบคำนวณตามเงื่อนไข)</label>
          <DateInput name="dueDate" className={input} />
        </div>
        <label className="flex items-center gap-2 pt-5 text-xs font-medium text-slate-700">
          <input type="checkbox" name="isTaxInvoice" defaultChecked />
          เป็นใบกำกับภาษีซื้อ (ใช้ในรายงานภาษีซื้อ)
        </label>
      </div>

      {error && (
        <p role="alert" className="text-xs font-medium text-red-600">
          {error}
        </p>
      )}
      <div className="pt-2">
        <button type="submit" disabled={pending} className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-5 py-2 text-xs font-semibold disabled:opacity-50">
          {pending ? 'กำลังบันทึก...' : 'บันทึกเอกสาร'}
        </button>
      </div>
    </form>
  );
}
