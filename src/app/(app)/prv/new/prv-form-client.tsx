'use client';

import React, { useEffect, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Plus, Receipt, Trash2 } from 'lucide-react';
import {
  computePrvTotals,
  PRV_BANK_ACCOUNTS,
  PRV_CATEGORY_LABELS,
  PRV_NEW_CATEGORIES,
  PRV_PAY_METHOD_LABELS,
  PRV_PAY_METHODS,
  type PrvBankAccount,
  type PrvPayMethod,
} from '@/domain/prv';
import { bangkokDateString } from '@/domain/thai';
import { createPrvAction, listTaskClaimProgressAction, updatePrvAction } from '../actions';
import type { TaskClaimProgress } from '@/server/services/prv';
import { DateInput } from '@/components/date-input';
import { SearchSelect } from '@/components/search-select';

interface LineItem {
  description: string;
  documentNo: string;
  poNumber: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  progressPercent: number;
  /** Project-board task the % was taken from */
  taskId: string | null;
}

/** What is left to claim on a board task: its progress less what other claims already asked for */
const taskRemaining = (t: TaskClaimProgress) => Math.max(0, Math.min(100, t.progress - t.claimedPercent));

/** A saved claim opened for editing: what the form starts from */
export interface PrvFormExisting {
  id: string;
  number: string;
  date: string;
  projectId: string;
  vendorId: string;
  category: (typeof PRV_NEW_CATEGORIES)[number];
  installmentNo: number | null;
  retentionPercent: number;
  whtRate: number;
  vatRate: number;
  payMethod: PrvPayMethod | null;
  payBank: PrvBankAccount | null;
  notes: string;
  items: LineItem[];
  /** The PO the claim was opened from, if any */
  poId: string | null;
}

const PRV_STATUS_TH: Record<string, string> = {
  DRAFT: 'ร่าง',
  SUBMITTED: 'รอ PM ตรวจ',
  PM_VERIFIED: 'PM ตรวจแล้ว',
  PURCHASING_REVIEWED: 'จัดซื้อตรวจแล้ว',
  APPROVED: 'อนุมัติแล้ว',
  PV_CREATED: 'ออก PV แล้ว',
  REJECTED: 'ถูกตีกลับ',
};

/** The PO a claim is opened from: it fixes the project and payee and shows how much is left to claim */
export interface PrvFormPo {
  poId: string;
  poNumber: string;
  gross: string;
  claimed: string;
  remaining: string;
  /** Claims already raised on the PO (any stage); shown so one using up the PO can be found */
  earlierClaims?: { id: string; prvNumber: string; status: string; gross: string }[];
}

/** What a new claim from a PO starts with */
export interface PrvFormPrefill extends PrvFormPo {
  projectId: string;
  vendorId: string;
  vatRate: number;
  whtRate: number;
  installmentNo: number | null;
  items: LineItem[];
}

const newLine = (poNumber = ''): LineItem => ({ description: '', documentNo: '', poNumber, quantity: 1, unit: 'งวด', unitPrice: 0, progressPercent: 100, taskId: null });

const field = 'w-full rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:border-blue-600 focus:outline-none';
const cellInput = 'w-full border-b border-slate-200 py-1 focus:border-blue-600 focus:outline-none bg-transparent';
const baht = (n: number) => n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function PrvFormClient({
  projects,
  vendors,
  initialProjectId,
  existing,
  prefill,
  po: poInfo,
}: {
  projects: Array<{ id: string; name: string }>;
  vendors: Array<{ id: string; name: string }>;
  initialProjectId?: string;
  /** Editing a saved draft or sent-back claim; a new one when left out */
  existing?: PrvFormExisting;
  /** A new claim opened from an approved PO */
  prefill?: PrvFormPrefill;
  /** The PO an existing claim belongs to */
  po?: PrvFormPo;
}) {
  const po: PrvFormPo | undefined = prefill ?? poInfo;
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [projectId, setProjectId] = useState(existing?.projectId ?? prefill?.projectId ?? initialProjectId ?? projects[0]?.id ?? '');
  const [vendorId, setVendorId] = useState(existing?.vendorId ?? prefill?.vendorId ?? '');
  const [category, setCategory] = useState<(typeof PRV_NEW_CATEGORIES)[number]>(existing?.category ?? (po ? 'CONTRACTOR_PROGRESS' : 'EXPENSE'));
  // Contractor installments come only from a PO (PR ค่าแรงช่าง → PO → PRV); an older one keeps its choice to be changed
  const categories = PRV_NEW_CATEGORIES.filter((c) => c !== 'CONTRACTOR_PROGRESS' || po || existing?.category === c);
  const [installmentNo, setInstallmentNo] = useState(existing?.installmentNo ?? prefill?.installmentNo ?? 1);
  const [date, setDate] = useState(existing?.date ?? bangkokDateString());
  // A PO claim has no retention unless the user adds it; VAT and withholding follow the PO and the payee
  const [retentionPercent, setRetentionPercent] = useState(existing?.retentionPercent ?? (prefill ? 0 : 5));
  const [whtRate, setWhtRate] = useState(existing?.whtRate ?? prefill?.whtRate ?? 3);
  const [vatRate, setVatRate] = useState(existing?.vatRate ?? prefill?.vatRate ?? 7);
  const [notes, setNotes] = useState(existing?.notes ?? '');
  const [payMethod, setPayMethod] = useState<PrvPayMethod | null>(existing?.payMethod ?? null);
  const [payBank, setPayBank] = useState<PrvBankAccount | null>(existing?.payBank ?? null);
  const [items, setItems] = useState<LineItem[]>(
    existing?.items.length ? existing.items : prefill?.items.length ? prefill.items : [newLine(po?.poNumber)],
  );
  // Board tasks of the chosen project: a line can take its % from one
  const [tasks, setTasks] = useState<TaskClaimProgress[]>([]);
  useEffect(() => {
    let live = true;
    if (!projectId) return;
    listTaskClaimProgressAction(projectId, existing?.id)
      .then((list) => {
        if (!live) return;
        setTasks(list);
        // A task from another project cannot stay on a line
        setItems((prev) => (prev.some((it) => it.taskId && !list.some((t) => t.id === it.taskId)) ? prev.map((it) => (it.taskId && !list.some((t) => t.id === it.taskId) ? { ...it, taskId: null } : it)) : prev));
      })
      .catch(() => live && setTasks([]));
    return () => {
      live = false;
    };
  }, [projectId, existing?.id]);
  const pickTask = (idx: number, taskId: string) => {
    const t = tasks.find((x) => x.id === taskId);
    setItems((prev) =>
      prev.map((it, i) =>
        i !== idx ? it : t ? { ...it, taskId: t.id, progressPercent: taskRemaining(t), description: it.description || t.title } : { ...it, taskId: null },
      ),
    );
  };
  const backHref = existing ? `/prv/${existing.id}` : prefill ? `/po/${prefill.poId}` : '/prv';

  const updateItem = <K extends keyof LineItem>(idx: number, key: K, value: LineItem[K]) =>
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, [key]: value } : it)));

  // Same maths the server stores
  const totals = computePrvTotals(items, { retentionPercent, whtRate, vatRate });

  if (projects.length === 0) {
    return <p className="max-w-4xl mx-auto text-sm text-slate-600">คุณไม่มีสิทธิ์เปิดใบขอเบิกในโครงการใด</p>;
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex items-center justify-between border-b border-slate-200 pb-3">
        <Link href={backHref} className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900">
          <ArrowLeft className="h-4 w-4" />
          {existing ? `กลับไปหน้า ${existing.number}` : prefill ? `กลับไปหน้า ${prefill.poNumber}` : 'กลับไปหน้ารายการ PRV'}
        </Link>
        <span className="text-xs text-slate-400 font-mono">FORM: PAYMENT REQUEST VOUCHER</span>
      </div>

      <div className="rounded-2xl bg-white border border-slate-200/90 shadow-sm overflow-hidden">
        <div className="bg-[#102d72] text-white p-5">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-white/10 flex items-center justify-center">
              <Receipt className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold">{existing ? `แก้ไขใบขอเบิกเงิน ${existing.number}` : 'เปิดใบขอเบิกเงิน & เสนอจ่าย (PRV)'}</h1>
              <p className="text-xs text-blue-100">
                {po ? `ขอเบิกตาม ${po.poNumber} · PM ตรวจ เจ้าของอนุมัติ แล้วบัญชีทำใบสำคัญจ่าย (PV)` : 'Payment Certificate รับรองผลงานเพื่อขออนุมัติจ่าย'}
              </p>
            </div>
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            startTransition(async () => {
              const input = {
                date,
                poId: po?.poId ?? null,
                projectId,
                vendorId,
                category,
                installmentNo: category === 'CONTRACTOR_PROGRESS' ? installmentNo : null,
                retentionPercent,
                whtRate,
                vatRate,
                payMethod,
                payBank,
                notes,
                items,
              };
              const r = existing ? await updatePrvAction(existing.id, input) : await createPrvAction(input);
              if (!r.ok) {
                setError(r.error);
                return;
              }
              router.push(`/prv/${r.id}`);
            });
          }}
          className="p-6 space-y-6 text-xs"
        >
          <fieldset disabled={isPending} className="space-y-6">
            {po && (
              <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-blue-900">
                <span>
                  ขอเบิกตาม <strong className="font-mono">{po.poNumber}</strong>
                </span>
                <span>ยอด PO ฿{baht(Number(po.gross))}</span>
                <span>ขอเบิกไปแล้ว ฿{baht(Number(po.claimed))}</span>
                <span className="font-semibold">คงเหลือเบิกได้ ฿{baht(Number(po.remaining))} (รวม VAT)</span>
                {!!po.earlierClaims?.length && (
                  <span className="basis-full text-[11px] text-blue-800">
                    ใบขอเบิกที่เปิดจาก PO นี้แล้ว:{' '}
                    {po.earlierClaims.map((c, i) => (
                      <span key={c.id}>
                        {i > 0 && ' · '}
                        <a href={`/prv/${c.id}`} target="_blank" rel="noreferrer" className="font-mono font-semibold underline">
                          {c.prvNumber}
                        </a>{' '}
                        ({PRV_STATUS_TH[c.status] ?? c.status} ฿{baht(Number(c.gross))})
                      </span>
                    ))}
                    {Number(po.remaining) <= 0 && ' ถ้าจะเปลี่ยนยอด ให้แก้หรือลบใบเดิมที่ยังเป็นร่างหรือถูกตีกลับ'}
                  </span>
                )}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <label className="block">
                <span className="block font-medium text-slate-700 mb-1">โครงการก่อสร้าง *</span>
                <SearchSelect required disabled={!!po} value={projectId} onChange={(e) => setProjectId(e.target.value)} className={field}>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </SearchSelect>
              </label>
              <label className="block">
                <span className="block font-medium text-slate-700 mb-1">ประเภทการขอเบิก *</span>
                <select value={category} onChange={(e) => setCategory(e.target.value as typeof category)} className={field}>
                  {categories.map((c) => (
                    <option key={c} value={c}>
                      {PRV_CATEGORY_LABELS[c]}
                    </option>
                  ))}
                </select>
                {!po && (
                  <span className={`mt-1 block text-[11px] ${category === 'CONTRACTOR_PROGRESS' ? 'text-rose-600 font-medium' : 'text-slate-500'}`}>
                    เบิกงวดผู้รับเหมา/ค่าแรงช่าง เปิดจากเมนู{' '}
                    <Link href="/labor-po" className="text-blue-600 hover:underline">
                      รับ PO ค่าแรงช่าง
                    </Link>
                  </span>
                )}
              </label>
              <label className="block">
                <span className="block font-medium text-slate-700 mb-1">ผู้รับเงิน / ผู้รับเหมา *</span>
                <SearchSelect required disabled={!!po} value={vendorId} onChange={(e) => setVendorId(e.target.value)} className={field}>
                  <option value="">-- เลือกผู้รับเหมา / ผู้ขาย --</option>
                  {vendors.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </SearchSelect>
                {!po && (
                  <Link href="/labor-payments/contractors" className="mt-1 inline-block text-[11px] text-blue-600 hover:underline">
                    + เพิ่มผู้รับเหมาใหม่
                  </Link>
                )}
              </label>
              {category === 'CONTRACTOR_PROGRESS' && (
                <label className="block">
                  <span className="block font-medium text-slate-700 mb-1">งวดที่ขอเบิก</span>
                  <input type="number" min={1} value={installmentNo} onChange={(e) => setInstallmentNo(Math.max(1, Math.trunc(Number(e.target.value) || 1)))} className={field} />
                </label>
              )}
              <label className="block">
                <span className="block font-medium text-slate-700 mb-1">วันที่เอกสาร</span>
                <DateInput required value={date} onChange={(e) => setDate(e.target.value)} className={field} />
              </label>
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-bold text-slate-900 text-sm">รายการขอเบิก / งวดงาน</span>
                <button
                  type="button"
                  onClick={() => setItems((p) => [...p, newLine(po?.poNumber)])}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-50 text-blue-700 hover:bg-blue-100 font-semibold"
                >
                  <Plus className="h-3.5 w-3.5" />
                  เพิ่มบรรทัด
                </button>
              </div>
              <div className="border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full min-w-[720px] text-xs">
                  <thead className="bg-slate-100/80 text-slate-700">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">ลำดับ</th>
                      <th className="px-3 py-2 text-left font-medium">รายละเอียดงาน</th>
                      <th className="px-3 py-2 text-left font-medium w-32">เลขที่เอกสาร</th>
                      <th className="px-3 py-2 text-left font-medium w-32">เลขที่ PO</th>
                      <th className="px-3 py-2 text-right font-medium w-28">ราคาต่อหน่วย</th>
                      <th className="px-3 py-2 text-right font-medium w-24">ผลงานงวดนี้ (%)</th>
                      <th className="px-3 py-2 text-right font-medium w-28">ขอเบิก (บาท)</th>
                      <th className="px-2 py-2 w-10" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {items.map((it, idx) => (
                      <tr key={idx}>
                        <td className="px-3 py-2 text-slate-400 font-mono">{idx + 1}</td>
                        <td className="px-3 py-2">
                          <input required value={it.description} onChange={(e) => updateItem(idx, 'description', e.target.value)} placeholder="เช่น งานฐานรากและคานคอดิน" className={cellInput} />
                          {tasks.length > 0 && (
                            <div className="mt-1.5 space-y-0.5">
                              <select
                                value={it.taskId ?? ''}
                                onChange={(e) => pickTask(idx, e.target.value)}
                                aria-label={`ดึง % จากบอร์ดงาน แถว ${idx + 1}`}
                                className="w-full rounded border border-slate-200 bg-slate-50 px-1.5 py-1 text-[11px] text-slate-700 focus:border-blue-600 focus:outline-none"
                              >
                                <option value="">ดึง % จากบอร์ดงาน (ไม่เลือก = กรอกเอง)</option>
                                {tasks.map((t) => (
                                  <option key={t.id} value={t.id}>
                                    {t.title} · คืบหน้า {t.progress}%
                                  </option>
                                ))}
                              </select>
                              {(() => {
                                const t = it.taskId ? tasks.find((x) => x.id === it.taskId) : undefined;
                                if (!t) return null;
                                const over = it.progressPercent > taskRemaining(t);
                                return (
                                  <p className={`text-[11px] ${over ? 'text-rose-600 font-medium' : 'text-slate-500'}`}>
                                    บอร์ด {t.progress}% · เบิกไปแล้ว {t.claimedPercent}% · เบิกได้อีก {taskRemaining(t)}%{over ? ' (งวดนี้เกินผลงานในบอร์ด)' : ''}
                                  </p>
                                );
                              })()}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <input maxLength={100} value={it.documentNo} onChange={(e) => updateItem(idx, 'documentNo', e.target.value)} aria-label={`เลขที่เอกสาร แถว ${idx + 1}`} className={cellInput} />
                        </td>
                        <td className="px-3 py-2">
                          <input maxLength={100} value={it.poNumber} onChange={(e) => updateItem(idx, 'poNumber', e.target.value)} aria-label={`เลขที่ PO แถว ${idx + 1}`} className={cellInput} />
                        </td>
                        <td className="px-3 py-2">
                          <input type="number" step="0.01" min={0} required value={it.unitPrice} onChange={(e) => updateItem(idx, 'unitPrice', Number(e.target.value))} className={`${cellInput} text-right`} />
                        </td>
                        <td className="px-3 py-2">
                          <input type="number" step="1" min={0} max={100} value={it.progressPercent} onChange={(e) => updateItem(idx, 'progressPercent', Number(e.target.value))} className={`${cellInput} text-right`} />
                        </td>
                        <td className="px-3 py-2 text-right font-bold text-slate-900">฿{baht(totals.lineAmounts[idx].toNumber())}</td>
                        <td className="px-2 py-2 text-center">
                          <button
                            type="button"
                            disabled={items.length <= 1}
                            onClick={() => setItems((p) => p.filter((_, i) => i !== idx))}
                            className="p-1 rounded text-slate-400 hover:text-rose-600 disabled:opacity-30"
                            title="ลบบรรทัด"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-slate-200">
              <div className="space-y-4">
                <label className="block">
                  <span className="block font-medium text-slate-700 mb-1">หมายเหตุ / บันทึกเพิ่มเติม</span>
                  <textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="ผลงานที่ส่งมอบ เงื่อนไขการเบิก" className="w-full rounded-lg border border-slate-300 p-2.5 focus:border-blue-600 focus:outline-none" />
                </label>
                <div role="group" aria-label="การชำระเงิน" className="grid grid-cols-[auto_1fr_1fr] items-center gap-x-4 gap-y-2 rounded-xl border border-slate-200 p-3">
                  <span className="font-medium text-slate-700">การชำระเงิน</span>
                  {PRV_PAY_METHODS.map((m) => (
                    <label key={m} className="inline-flex items-center gap-1.5 text-slate-700">
                      <input type="checkbox" checked={payMethod === m} onChange={(e) => setPayMethod(e.target.checked ? m : null)} className="rounded" />
                      {PRV_PAY_METHOD_LABELS[m]}
                    </label>
                  ))}
                  <span className="row-span-2 self-start font-medium text-slate-700">ธนาคาร</span>
                  {PRV_BANK_ACCOUNTS.map((b) => (
                    <label key={b} className="inline-flex items-center gap-1.5 text-slate-700">
                      <input type="checkbox" checked={payBank === b} onChange={(e) => setPayBank(e.target.checked ? b : null)} className="rounded" />
                      {b}
                    </label>
                  ))}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2.5">
                <div className="flex justify-between font-medium text-slate-700">
                  <span>มูลค่างานที่ขอเบิก</span>
                  <span>฿{baht(totals.total.toNumber())}</span>
                </div>
                {(
                  [
                    ['หักเงินประกันผลงาน (Retention)', retentionPercent, setRetentionPercent, `-฿${baht(totals.retention.toNumber())}`, 'text-rose-600'],
                    ['หักภาษี ณ ที่จ่าย (จากยอดจ่ายก่อน VAT)', whtRate, setWhtRate, `-฿${baht(totals.wht.toNumber())}`, 'text-rose-600'],
                    ['ภาษีมูลค่าเพิ่ม (VAT)', vatRate, setVatRate, `+฿${baht(totals.vat.toNumber())}`, 'text-blue-700'],
                  ] as const
                ).map(([label, value, setter, amount, tone]) => (
                  <div key={label} className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-slate-600">
                      {label}
                      <input
                        type="number"
                        step="0.5"
                        min={0}
                        max={100}
                        value={value}
                        onChange={(e) => setter(Number(e.target.value))}
                        className="w-14 text-center border border-slate-300 rounded px-1 py-0.5 bg-white"
                      />
                      %
                    </span>
                    <span className={`font-medium ${tone}`}>{amount}</span>
                  </div>
                ))}
                <div className="pt-2 border-t border-slate-200 flex justify-between text-sm">
                  <span className="font-bold text-slate-900">คงเหลือจ่ายสุทธิงวดนี้</span>
                  <span className="font-bold text-emerald-700 text-base">฿{baht(totals.net.toNumber())}</span>
                </div>
              </div>
            </div>
          </fieldset>

          {error && (
            <p role="alert" className="text-red-600 font-medium">
              {error}
            </p>
          )}
          <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-200">
            <Link href={backHref} className="px-4 py-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 font-medium">
              ยกเลิก
            </Link>
            <button type="submit" disabled={isPending} className="px-6 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold shadow-sm disabled:opacity-60">
              {isPending ? 'กำลังบันทึก...' : existing ? 'บันทึกการแก้ไข' : 'บันทึกใบขอเบิกเงิน (PRV)'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
