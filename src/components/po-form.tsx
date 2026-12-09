'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { FileText, ImagePlus, Plus, Trash2, X } from 'lucide-react';
import { PoBoqDialog } from '@/components/po-boq-dialog';
import type { PoPaymentType } from '@/db/schema';
import { computeDocTotals, D, formatMoneyDisplay, parseDecimalInput, type VatMode } from '@/domain/money';
import { type InstallmentRowState } from '@/components/installment-editor';
import { createPoAction, updatePoAction } from '@/app/(app)/po/actions';
import { DateInput } from '@/components/date-input';
import { type PaymentTermsValue } from '@/components/payment-terms-fields';
import {
  AmountAndNet,
  BoxRow,
  DocPaper,
  MetaRow,
  PaperTh,
  SignatureRow,
  TotalInput,
  TotalLine,
  VAT_MODE_LABEL,
  VendorBlock,
  paperBox,
  paperCell,
  paperInput,
  paperTableHead,
  paperTableRow,
  vatRowLabel,
  type CompanyHeader,
} from '@/components/doc-paper';
import { isSubCondition, PO_CONDITIONS } from '@/domain/po-conditions';
import { PAY_METHOD_LABEL, PAY_METHODS, type CreditBasis, type PayMethod } from '@/domain/payment-terms';
import { priceIncrease, type LastPurchasePrice } from '@/domain/price-history';
import { PriceIncreaseNote } from '@/components/price-increase';
import { BoqCategoryOverrunNote } from '@/components/boq-category-overrun';
import { computeBoqCategoryOverrun } from '@/domain/boq-overrun';
import { resolveFormText, type FormKind, type FormText } from '@/domain/form-templates';
import { SearchSelect } from '@/components/search-select';

export interface OrderablePrLineOption {
  id: string;
  prNumber: string;
  projectId: string;
  projectCode: string;
  description: string;
  unitName: string;
  remainingQty: string;
  estUnitPrice: string | null;
  /** BOQ line the PR named; the PO line draws on it too */
  boqLineId?: string | null;
}

export interface BoqMaterialPick {
  id: string;
  projectId: string;
  source?: string;
  no: string;
  description: string;
  unit: string;
  budget: number;
  remaining: number;
  /** The BOQ category (หมวด) the line sits under, with the category's budget and what other POs commit to it */
  categoryId?: string | null;
  categoryName?: string;
  categoryBudget?: number;
  categoryCommitted?: number;
}

export interface PoVendorOption {
  id: string;
  code: string;
  name: string;
  address: string;
  taxId: string | null;
  contactPerson: string;
  phone: string;
  email: string;
  active: boolean;
  defaultCreditDays: number;
  billingSchedule: string;
  creditBasis: CreditBasis;
  chequeSchedule: string;
  defaultPayMethod: PayMethod;
}

interface LineState {
  id?: string;
  prLineId: string;
  boqLineId: string;
  description: string;
  detail: string;
  unitName: string;
  qty: string;
  unitPrice: string;
  discount: string;
}

const emptyLine = (): LineState => ({ id: undefined, prLineId: '', boqLineId: '', description: '', detail: '', unitName: 'ชิ้น', qty: '1', unitPrice: '', discount: '' });

/** A typed number, or zero while the field is empty or half-typed */
function num(v: string) {
  const d = parseDecimalInput(v);
  return d && d.isFinite() ? d : D(0);
}

const footLabel = 'block text-xs font-semibold text-slate-600';
const footInput = 'mt-1 w-full rounded border border-slate-200 px-2 py-1.5 text-sm font-normal';

/** The purchase order, laid out like the printed document */
export function PoForm({
  projects,
  vendors,
  company,
  currentUserName,
  today,
  orderablePrLines = [],
  boqMaterials = [],
  lastPrices = [],
  initialProjectId,
  existing,
  forms,
}: {
  /** The words set for each form in the settings; the defaults when left out */
  forms?: Partial<Record<FormKind, FormText>>;
  /** What each thing cost the last time it was bought; a line priced above it is pointed out */
  lastPrices?: LastPurchasePrice[];
  /** With the site location, which a new PO's delivery place starts from */
  projects: { id: string; code: string; name: string; location?: string }[];
  /** Main-BOQ material lines; a PO line linked to one is checked against its budget */
  boqMaterials?: BoqMaterialPick[];
  vendors: PoVendorOption[];
  company: CompanyHeader;
  currentUserName: string;
  today: string;
  orderablePrLines?: OrderablePrLineOption[];
  initialProjectId?: string | null;
  existing?: {
    id: string;
    number: string;
    projectId: string | null;
    vendorId: string;
    paymentType: PoPaymentType;
    creditDays: number | null;
    terms?: PaymentTermsValue;
    docDate: string | null;
    department: string;
    requesterName: string;
    paymentTerms: string;
    vatMode: VatMode;
    billDiscount: string;
    shipping: string;
    deliveryDate: string | null;
    deliveryAddress: string;
    note: string;
    isApprovedRevision?: boolean;
    lines: {
      id?: string;
      prLineId: string | null;
      boqLineId?: string | null;
      description: string;
      detail?: string;
      unitName: string;
      qty: string;
      unitPrice: string;
      discount: string;
    }[];
    installments?: InstallmentRowState[];
  };
}) {
  const router = useRouter();
  const formText = forms?.PO ?? resolveFormText('PO');
  const [projectId, setProjectId] = useState<string>(
    existing ? (existing.projectId ?? 'OFFICE') : initialProjectId === null ? 'OFFICE' : initialProjectId || '',
  );
  // No vendor is picked for the user: with a long list, the first one would slip through unnoticed
  const [vendorId, setVendorId] = useState(existing?.vendorId ?? '');
  // Typed on the PO and kept in the vendor register when the PO is saved
  const [vendorContact, setVendorContact] = useState(() => vendors.find((v) => v.id === existing?.vendorId)?.contactPerson ?? '');
  const activeVendors = useMemo(() => vendors.filter((v) => v.active || v.id === existing?.vendorId), [vendors, existing?.vendorId]);
  const [paymentType, setPaymentType] = useState<PoPaymentType>(existing?.paymentType ?? 'CREDIT');
  const [creditDays, setCreditDays] = useState<number>(existing?.creditDays ?? 30);
  // Billing / cheque terms come from the vendor and are kept on the PO; the form no longer shows them
  const [terms, setTerms] = useState<PaymentTermsValue | null>(existing?.terms ?? null);
  const [docDate, setDocDate] = useState(existing?.docDate ?? today);
  const [department, setDepartment] = useState(existing?.department ?? '');
  const [requester, setRequester] = useState(existing?.requesterName || currentUserName);
  const [paymentTerms, setPaymentTerms] = useState(existing?.paymentTerms ?? '');
  const [vatMode, setVatMode] = useState<VatMode>(existing?.vatMode ?? 'EXCLUSIVE');
  const [billDiscount, setBillDiscount] = useState(existing && Number(existing.billDiscount) ? String(Number(existing.billDiscount)) : '');
  const [shipping, setShipping] = useState(existing && Number(existing.shipping) ? String(Number(existing.shipping)) : '');
  const [deliveryDate, setDeliveryDate] = useState(existing?.deliveryDate ?? '');
  /** Where a PO for this choice is delivered by default: the project's site, or the company for สำนักงาน */
  const siteOf = (id: string) => (id === 'OFFICE' ? company.address : projects.find((p) => p.id === id)?.location ?? '').trim();
  // A saved PO keeps its own; a new one opened for a project starts at that project's site
  const [deliveryAddress, setDeliveryAddress] = useState(existing ? existing.deliveryAddress : siteOf(projectId));
  const [note, setNote] = useState(existing?.note ?? '');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<LineState[]>(
    existing?.lines.map((l) => ({
      id: l.id,
      prLineId: l.prLineId ?? '',
      boqLineId: l.boqLineId ?? '',
      description: l.description,
      detail: l.detail ?? '',
      unitName: l.unitName,
      qty: String(Number(l.qty)),
      unitPrice: String(Number(l.unitPrice)),
      discount: Number(l.discount) ? String(Number(l.discount)) : '',
    })) ?? [emptyLine()],
  );
  const [boqOpen, setBoqOpen] = useState(false);
  /** Pictures picked here go up once the PO is saved */
  const [photos, setPhotos] = useState<File[]>([]);
  // Finance splits the installments on the PO page; a PO that already has them keeps them as they are
  const installments: InstallmentRowState[] = existing?.installments ?? [];
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const setLine = (idx: number, patch: Partial<LineState>) => setLines((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));

  const dearer = useMemo(() => lines.map((l) => priceIncrease(l, vatMode, lastPrices)), [lines, vatMode, lastPrices]);

  const totals = useMemo(
    () =>
      computeDocTotals({
        vatMode,
        billDiscount: num(billDiscount),
        shipping: num(shipping),
        lines: lines.map((l) => ({ qty: num(l.qty), unitPrice: num(l.unitPrice), discount: num(l.discount) })),
      }),
    [lines, billDiscount, shipping, vatMode],
  );

  const projectBoqMaterials = useMemo(
    () => boqMaterials.filter((b) => projectId !== 'OFFICE' && b.projectId === projectId),
    [boqMaterials, projectId],
  );

  /** BOQ categories (กลุ่ม/หมวด) this PO takes over their material budget, counting the other POs */
  const categoryOverruns = useMemo(() => {
    const categoryOf = new Map<string, { id: string; name: string }>();
    const budget = new Map<string, number>();
    const elsewhere = new Map<string, number>();
    for (const m of projectBoqMaterials) {
      if (!m.categoryId) continue;
      const cat = { id: m.categoryId, name: m.categoryName || 'หมวด' };
      categoryOf.set(m.id, cat);
      // The server already added up each category; its totals ride on one stand-in line per category
      const key = `category:${m.categoryId}`;
      categoryOf.set(key, cat);
      budget.set(key, m.categoryBudget ?? 0);
      elsewhere.set(key, m.categoryCommitted ?? 0);
    }
    const thisPo = new Map<string, ReturnType<typeof D>>();
    lines.forEach((l, i) => {
      const amount = totals.lines[i]?.allocatedBeforeVat;
      if (l.boqLineId && amount) thisPo.set(l.boqLineId, (thisPo.get(l.boqLineId) ?? D(0)).plus(amount));
    });
    return computeBoqCategoryOverrun({ categoryOf, budgetByBoqLine: budget, committedElsewhereByBoqLine: elsewhere, thisPoByBoqLine: thisPo });
  }, [projectBoqMaterials, lines, totals]);
  const matchingPrLines = orderablePrLines.filter((pl) => projectId !== 'OFFICE' && pl.projectId === projectId);

  /**
   * Choosing the project fills the delivery place with its site, unless one was typed by hand: a place
   * still blank, or still the previous project's site, follows the new choice
   */
  function pickProject(id: string) {
    const site = siteOf(id);
    if (!deliveryAddress.trim() || deliveryAddress.trim() === siteOf(projectId)) setDeliveryAddress(site);
    setProjectId(id);
  }

  function pickVendor(id: string) {
    setVendorId(id);
    const v = vendors.find((x) => x.id === id);
    setVendorContact(v?.contactPerson ?? '');
    if (v) {
      setCreditDays(v.defaultCreditDays);
      setTerms({ billingSchedule: v.billingSchedule, creditBasis: v.creditBasis, chequeSchedule: v.chequeSchedule, payMethod: v.defaultPayMethod });
    }
  }

  function addPrLineToPo(prLine: OrderablePrLineOption) {
    setLines((prev) => [
      ...prev.filter((r) => r.description.trim() !== ''),
      {
        ...emptyLine(),
        prLineId: prLine.id,
        boqLineId: prLine.boqLineId ?? '',
        description: prLine.description,
        unitName: prLine.unitName,
        qty: String(Number(prLine.remainingQty)),
        unitPrice: prLine.estUnitPrice ? String(Number(prLine.estUnitPrice)) : '',
      },
    ]);
  }

  function handleSave(submitNow: boolean) {
    if (!projectId) {
      setError('กรุณาเลือกโครงการ หรือ สำนักงาน / ส่วนกลาง');
      return;
    }
    if (!vendorId) {
      setError('กรุณาเลือกซัพพลายเออร์ / ผู้รับเหมา');
      return;
    }
    if (existing?.isApprovedRevision && !reason.trim()) {
      setError('กรุณาระบุเหตุผลในการแก้ไข PO หลังอนุมัติ');
      return;
    }
    setError(null);
    const payload = {
      projectId: projectId === 'OFFICE' ? null : projectId,
      vendorId,
      vendorContact,
      paymentType,
      creditDays: paymentType === 'CREDIT' ? creditDays : null,
      terms: terms ?? undefined,
      header: { docDate: docDate || null, department, requesterName: requester, paymentTerms },
      vatMode,
      billDiscount: billDiscount || '0',
      shipping: shipping || '0',
      deliveryDate: deliveryDate || null,
      deliveryAddress,
      note,
      reason: reason || undefined,
      submitNow,
      lines: lines.map((l) => ({
        id: l.id,
        prLineId: l.prLineId || null,
        boqLineId: projectId === 'OFFICE' ? null : l.boqLineId || null,
        description: l.description,
        detail: l.detail,
        unitName: l.unitName,
        qty: l.qty,
        unitPrice: l.unitPrice || '0',
        discount: l.discount || '0',
      })),
      installments:
        paymentType === 'INSTALLMENT' && installments.length > 0
          ? installments.map((inst) => ({ name: inst.name, percent: inst.percent, condition: inst.condition, conditionNote: inst.conditionNote }))
          : undefined,
    };
    startTransition(async () => {
      const r = existing ? await updatePoAction(existing.id, payload) : await createPoAction(payload);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      let failed = 0;
      for (const file of photos) {
        const fd = new FormData();
        fd.set('file', file);
        fd.set('entityType', 'PO');
        fd.set('entityId', r.id);
        const res = await fetch('/api/upload', { method: 'POST', body: fd }).catch(() => null);
        if (!res?.ok) failed++;
      }
      router.push(failed > 0 ? `/po/${r.id}?upload=failed` : `/po/${r.id}`);
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-end gap-2 rounded-lg border border-slate-200 bg-white/95 px-3 py-2 backdrop-blur">
        {error && (
          <p role="alert" className="mr-auto text-xs font-medium text-red-600">
            {error}
          </p>
        )}
        <button
          type="button"
          onClick={() => setBoqOpen(true)}
          disabled={projectId === 'OFFICE' || projectBoqMaterials.length === 0}
          title={projectId === 'OFFICE' || !projectId ? 'เลือกโครงการก่อน' : projectBoqMaterials.length === 0 ? 'โครงการนี้ยังไม่มี BOQ' : undefined}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <FileText className="h-4 w-4" /> ตัดงบ BOQ{lines.some((l) => l.boqLineId) ? ` (${lines.filter((l) => l.boqLineId).length})` : ''}
        </button>
        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50">
          <ImagePlus className="h-4 w-4" /> แนบรูป ({photos.length})
          <input
            type="file"
            accept="image/*,.pdf"
            multiple
            className="sr-only"
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? []);
              e.target.value = '';
              setPhotos((prev) => [...prev, ...picked]);
            }}
          />
        </label>
        <button type="button" onClick={() => router.back()} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
          ยกเลิก
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => handleSave(false)}
          className="rounded-lg border border-brand bg-white px-4 py-2 text-sm font-medium text-brand hover:bg-blue-50 disabled:opacity-50"
        >
          บันทึกร่าง
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => handleSave(true)}
          className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
        >
          {pending ? 'กำลังบันทึก...' : 'สร้างเอกสารและส่งขออนุมัติ'}
        </button>
      </div>

      {photos.length > 0 && (
        <div className="flex flex-wrap gap-2 rounded-lg border border-slate-200 bg-white p-2 text-xs">
          {photos.map((f, i) => (
            <span key={`${f.name}-${i}`} className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-1 text-slate-700">
              {f.name}
              <button type="button" onClick={() => setPhotos((prev) => prev.filter((_, j) => j !== i))} className="text-slate-400 hover:text-red-600" title={`เอา ${f.name} ออก`}>
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
          <span className="self-center text-slate-400">อัปโหลดเมื่อบันทึกเอกสาร</span>
        </div>
      )}

      {boqOpen && (
        <PoBoqDialog
          materials={projectBoqMaterials}
          lines={lines.map((l) => ({ description: l.description, unitName: l.unitName, amount: num(l.qty).times(num(l.unitPrice)).minus(num(l.discount)).toNumber(), boqLineId: l.boqLineId }))}
          onClose={() => setBoqOpen(false)}
          onSave={(picks, added) => {
            setLines((prev) => {
              const kept = prev.map((l, i) => ({ ...l, boqLineId: picks[i] ?? '' }));
              // A blank starter line gives way to lines brought in from the BOQ
              const base = added.length > 0 ? kept.filter((l) => l.description.trim() !== '') : kept;
              return [...base, ...added.map((x) => ({ ...emptyLine(), description: x.description, unitName: x.unitName || 'ชิ้น', boqLineId: x.boqLineId }))];
            });
            setBoqOpen(false);
          }}
        />
      )}

      <DocPaper
        company={company}
        titleTh={formText.titleTh}
        titleEn={formText.titleEn}
        titleInLetterhead
        meta={
          <>
            <MetaRow label="เลขที่:">
              <input value={existing?.number ?? 'ออกเลขอัตโนมัติเมื่อบันทึก'} readOnly className={`${paperInput} text-slate-500`} />
            </MetaRow>
            <MetaRow label="ประเภท:">
              <select
                value="PO"
                disabled={Boolean(existing)}
                onChange={(e) => {
                  if (e.target.value === 'PR') router.push('/pr/new');
                }}
                className={paperInput}
              >
                <option value="PR">PR</option>
                <option value="PO">PO</option>
              </select>
            </MetaRow>
            <MetaRow label="วันที่:">
              <DateInput value={docDate} onChange={(e) => setDocDate(e.target.value)} className={paperInput} />
            </MetaRow>
            <MetaRow label="กำหนดใช้/รับของ:">
              <DateInput value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} className={paperInput} />
            </MetaRow>
          </>
        }
      >
        {/* Two boxes side by side as on the PDF: the vendor, then where, for which project and who asks */}
        <div className={`${paperBox} grid grid-cols-1 md:grid-cols-[1.1fr_1fr]`}>
          <div className="border-b border-[#9db0c4] md:border-b-0 md:border-r">
            <VendorBlock
              title="ซัพพลายเออร์ / ผู้รับเหมา"
              vendors={activeVendors}
              vendorId={vendorId}
              onChange={pickVendor}
              required
              contact={vendorContact}
              onContactChange={setVendorContact}
            />
          </div>
          <div className="text-sm">
            <BoxRow label="สถานที่จัดส่ง">
              <input value={deliveryAddress} onChange={(e) => setDeliveryAddress(e.target.value)} placeholder="สถานที่จัดส่ง" aria-label="สถานที่จัดส่ง" className={paperInput} />
            </BoxRow>
            <BoxRow label="Project" required>
              <SearchSelect value={projectId} onChange={(e) => pickProject(e.target.value)} aria-label="โครงการ" className={`${paperInput} font-semibold`}>
                <option value="">เลือกโครงการ</option>
                <option value="OFFICE">สำนักงาน / ส่วนกลาง (ไม่มี PR)</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code} - {p.name}
                  </option>
                ))}
              </SearchSelect>
            </BoxRow>
            <BoxRow label="ผู้ขอซื้อ">
              <input value={requester} onChange={(e) => setRequester(e.target.value)} placeholder="ผู้ขอซื้อ" aria-label="ผู้ขอซื้อ" className={paperInput} />
            </BoxRow>
            <BoxRow label="แผนก">
              <input value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="แผนก / ฝ่าย" aria-label="แผนก / ฝ่าย" className={paperInput} />
            </BoxRow>
          </div>
        </div>

        {matchingPrLines.length > 0 && (
          <div className="space-y-2 rounded-lg border border-blue-200 bg-blue-50/50 p-3">
            <p className="text-xs font-semibold text-blue-900">ดึงรายการจากใบขอซื้อ (PR) ที่อนุมัติแล้วในโครงการนี้:</p>
            <div className="flex flex-wrap gap-2">
              {matchingPrLines.map((pl) => (
                <button
                  key={pl.id}
                  type="button"
                  onClick={() => addPrLineToPo(pl)}
                  className="rounded-lg border border-blue-300 bg-white px-2.5 py-1 text-xs text-blue-800 hover:bg-blue-100"
                >
                  + {pl.prNumber}: {pl.description} (คงเหลือ {Number(pl.remainingQty)} {pl.unitName})
                </button>
              ))}
            </div>
          </div>
        )}

        <BoqCategoryOverrunNote overruns={categoryOverruns} />

        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] border-collapse text-sm">
            <thead className={paperTableHead}>
              <tr>
                <PaperTh th="ลำดับ" en="Item" className="w-12" />
                <PaperTh th="รายการ" en="Description" />
                <PaperTh th="จำนวน" en="Quantity" className="w-24" />
                <PaperTh th="หน่วย" en="Unit" className="w-20" />
                <PaperTh th="ราคา/หน่วย" en="Unit Price" className="w-28" />
                <PaperTh th="ส่วนลด" en="Discount" className="w-24" />
                <PaperTh th="จำนวนเงิน" en="Amount" className="w-28" />
                <th className="w-8 border border-[#1668a8]" aria-label="ลบ" />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, idx) => (
                <tr key={idx} className={paperTableRow}>
                  <td className="border border-slate-200 px-2 py-2 text-center text-slate-500">{idx + 1}</td>
                  <td className="border border-slate-200 px-1 py-1">
                    {l.boqLineId && (
                      <p className="mb-1 px-1.5 text-[11px] text-amber-700">
                        ตัดงบ BOQ: {(() => {
                          const b = boqMaterials.find((x) => x.id === l.boqLineId);
                          return b ? `${b.no} ${b.description}` : 'รายการ BOQ';
                        })()}
                      </p>
                    )}
                    <input value={l.description} onChange={(e) => setLine(idx, { description: e.target.value })} placeholder="ชื่อรายการ" aria-label={`ชื่อรายการที่ ${idx + 1}`} className={`${paperCell} font-medium`} />
                    <textarea
                      value={l.detail}
                      onChange={(e) => setLine(idx, { detail: e.target.value })}
                      placeholder="รายละเอียด"
                      rows={1}
                      aria-label={`รายละเอียดรายการที่ ${idx + 1}`}
                      className={`${paperCell} mt-1 resize-y text-xs text-slate-600`}
                    />
                    {l.prLineId && <p className="px-1.5 text-[11px] text-blue-700">อ้างอิงใบขอซื้อ</p>}
                    {dearer[idx] && <PriceIncreaseNote up={dearer[idx]} unitName={l.unitName} label={`ราคาสูงกว่ารอบที่แล้ว รายการที่ ${idx + 1}`} />}
                  </td>
                  <td className="border border-slate-200 px-1 py-1">
                    <input type="number" step="0.001" min={0} value={l.qty} onChange={(e) => setLine(idx, { qty: e.target.value })} aria-label={`จำนวนรายการที่ ${idx + 1}`} className={`${paperCell} text-right`} />
                  </td>
                  <td className="border border-slate-200 px-1 py-1">
                    <input value={l.unitName} onChange={(e) => setLine(idx, { unitName: e.target.value })} aria-label={`หน่วยรายการที่ ${idx + 1}`} className={paperCell} />
                  </td>
                  <td className="border border-slate-200 px-1 py-1">
                    <input type="number" step="0.01" min={0} value={l.unitPrice} onChange={(e) => setLine(idx, { unitPrice: e.target.value })} placeholder="0.00" aria-label={`ราคาต่อหน่วยรายการที่ ${idx + 1}`} className={`${paperCell} text-right`} />
                  </td>
                  <td className="border border-slate-200 px-1 py-1">
                    <input type="number" step="0.01" min={0} value={l.discount} onChange={(e) => setLine(idx, { discount: e.target.value })} placeholder="0.00" aria-label={`ส่วนลดรายการที่ ${idx + 1}`} className={`${paperCell} text-right`} />
                  </td>
                  <td className="border border-slate-200 px-2 py-2 text-right font-medium">
                    {formatMoneyDisplay(num(l.qty).times(num(l.unitPrice)).minus(num(l.discount)).toFixed(2))}
                  </td>
                  <td className="border border-slate-200 px-1 py-2 text-center">
                    {lines.length > 1 && (
                      <button type="button" onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))} className="text-slate-400 hover:text-red-600" title={`ลบรายการที่ ${idx + 1}`}>
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button
            type="button"
            onClick={() => setLines((prev) => [...prev, emptyLine()])}
            className="mt-2 inline-flex items-center gap-1 rounded-lg border border-dashed border-[#1668a8] px-3 py-1.5 text-xs font-medium text-[#1668a8] hover:bg-[#eaf2fa]"
          >
            <Plus className="h-3.5 w-3.5" /> เพิ่มรายการ
          </button>
        </div>

        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            <div className="space-y-3">
              <label className={footLabel}>
                หมายเหตุ
                <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} className={footInput} />
              </label>
              <label className={footLabel}>
                เงื่อนไขการชำระเงิน
                <input value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)} placeholder="เช่น ชำระภายใน 30 วันหลังวางบิล" className={footInput} />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className={footLabel}>
                  การชำระ
                  <select value={paymentType} onChange={(e) => setPaymentType(e.target.value as PoPaymentType)} className={footInput}>
                    <option value="CREDIT">เครดิต (รับของก่อนจ่าย)</option>
                    <option value="PREPAID">เงินสด / จ่ายก่อนรับของ</option>
                    <option value="INSTALLMENT">แบ่งจ่ายหลายงวด</option>
                  </select>
                </label>
                {paymentType === 'CREDIT' ? (
                  <label className={footLabel}>
                    เครดิต (วัน)
                    <input type="number" min={0} value={creditDays} onChange={(e) => setCreditDays(Number(e.target.value))} className={`${footInput} text-right`} />
                  </label>
                ) : (
                  <span />
                )}
                <label className={footLabel}>
                  วิธีชำระเงิน
                  <select
                    value={terms?.payMethod ?? ''}
                    onChange={(e) =>
                      setTerms((t) => ({
                        billingSchedule: t?.billingSchedule ?? '',
                        creditBasis: t?.creditBasis ?? 'BILLING',
                        chequeSchedule: t?.chequeSchedule ?? '',
                        payMethod: e.target.value as PayMethod,
                      }))
                    }
                    className={footInput}
                  >
                    <option value="" disabled>
                      เลือกวิธีการชำระเงิน
                    </option>
                    {PAY_METHODS.map((m) => (
                      <option key={m} value={m}>
                        {PAY_METHOD_LABEL[m]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={footLabel}>
                  รูปแบบ VAT
                  <select value={vatMode} onChange={(e) => setVatMode(e.target.value as VatMode)} className={footInput}>
                    {(['EXCLUSIVE', 'INCLUSIVE', 'NONE'] as const).map((m) => (
                      <option key={m} value={m}>
                        {VAT_MODE_LABEL[m]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={footLabel}>
                  VAT (%)
                  <input value={vatMode === 'NONE' ? '0' : '7'} readOnly className={`${footInput} bg-slate-50 text-slate-500`} />
                </label>
              </div>
              {/* The company's standing billing and cheque days, as the printed PO shows them */}
              <div className={paperBox}>
                <p className="bg-[#eaf2fa] py-1.5 text-center text-sm font-bold text-[#0e4677]">เงื่อนไข / CONDITION</p>
                <div className="space-y-1 px-3 py-2 text-sm text-slate-700">
                  {PO_CONDITIONS.map((c) => (
                    <p key={c} className={isSubCondition(c) ? 'pl-4' : ''}>
                      {c}
                    </p>
                  ))}
                </div>
              </div>
            </div>

            {/* The rows the printed PO shows, in its order */}
            <div className="border-t border-[#9db0c4] pt-2">
              <TotalLine label="ยอดรวมก่อนหักส่วนลด">{formatMoneyDisplay(totals.subtotal.toFixed(2))}</TotalLine>
              <TotalInput label="หักส่วนลดพิเศษ" value={billDiscount} onChange={setBillDiscount} />
              <TotalLine label="หลังหักส่วนลดพิเศษ">{formatMoneyDisplay(totals.subtotal.minus(totals.billDiscount).toFixed(2))}</TotalLine>
              <TotalInput label="ค่าขนส่ง" value={shipping} onChange={setShipping} />
              {(!totals.shipping.isZero() || vatMode === 'INCLUSIVE') && <TotalLine label="มูลค่าก่อนภาษี">{formatMoneyDisplay(totals.beforeVat.toFixed(2))}</TotalLine>}
              <TotalLine label={vatRowLabel(vatMode)}>{formatMoneyDisplay(totals.vat.toFixed(2))}</TotalLine>
            </div>
          </div>
          <AmountAndNet amount={totals.gross} />
        </div>

        {paymentType === 'INSTALLMENT' && (
          <p className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-blue-900">
            {installments.length > 0
              ? `แบ่งไว้ ${installments.length} งวด: ${installments.map((i) => `${i.name} ${i.percent}%`).join(' · ')} บัญชีแก้งวดได้ที่หน้า PO`
              : 'บัญชีเป็นคนแบ่งงวด (%) ที่หน้า PO หลัง PO อนุมัติ ไม่ต้องใส่ตารางงวดที่นี่'}
          </p>
        )}

        {existing?.isApprovedRevision && (
          <label className={footLabel}>
            เหตุผลในการแก้ไข PO หลังอนุมัติ <span className="text-red-500">*</span>
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="ระบุเหตุผลที่ต้องแก้ไข PO..."
              className={`${footInput} border-amber-300 bg-amber-50/40`}
            />
            <span className="mt-1 block text-xs font-normal text-slate-500">
              บันทึกแล้วยอด PO งวดเงินที่ยังไม่เบิก และยอดคงเหลือต้องจ่ายเปลี่ยนทันที (ถ้าหมวด BOQ เกินงบ จะรอเจ้าของอนุมัติใบ AP ก่อน)
            </span>
          </label>
        )}

        {/* The same boxes the printed PO carries */}
        <SignatureRow roles={formText.signatureLabels} noDate />
      </DocPaper>
    </div>
  );
}
