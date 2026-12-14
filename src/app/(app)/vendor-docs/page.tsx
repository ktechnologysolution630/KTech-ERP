import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ActionErrorBanner } from '@/components/action-error-banner';
import { ConfirmSubmitButton } from '@/components/confirm-submit-button';
import { getDb } from '@/db/client';
import { D, formatMoneyDisplay } from '@/domain/money';
import { formatThaiDate } from '@/domain/thai';
import { requireUser } from '@/server/auth/current-user';
import { can } from '@/server/policy';
import {
  BILL_STATUS_LABELS,
  canSeeVendorDocs,
  getVendorDocsBoard,
  PO_KIND_LABELS,
  type FollowedPo,
  type VendorBillRow,
} from '@/server/services/vendor-docs';
import {
  acceptBillAction,
  cancelBillAction,
  closePoFollowAction,
  collectPoDocsAction,
  proofSentAction,
  sendBillAction,
} from './actions';

type Tab = 'po' | 'invoice' | 'finance' | 'proof';

const PAY_METHOD_LABELS: Record<string, string> = { TRANSFER: 'โอน', CHEQUE: 'เช็ค', CASH: 'เงินสด' };

const field = 'w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs focus:border-blue-600 focus:outline-none';
const btn = 'rounded-lg px-3 py-1.5 text-xs font-medium';

function matches(q: string, ...values: (string | null | undefined)[]) {
  if (!q) return true;
  const needle = q.toLowerCase();
  return values.some((v) => (v ?? '').toLowerCase().includes(needle));
}

const BILL_TONE: Record<string, string> = {
  WITH_ADMIN: 'bg-amber-50 text-amber-800 border-amber-300',
  SENT: 'bg-blue-50 text-blue-800 border-blue-300',
  ACCEPTED: 'bg-emerald-50 text-emerald-800 border-emerald-300',
};

function BillChip({ bill }: { bill: VendorBillRow }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] ${BILL_TONE[bill.status] ?? ''}`}>
      {bill.billNo || 'ไม่มีเลขที่'} · ฿{formatMoneyDisplay(bill.amount)} · {BILL_STATUS_LABELS[bill.status]}
    </span>
  );
}

export default async function VendorDocsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; q?: string; error?: string | string[] }>;
}) {
  const actor = await requireUser();
  if (!canSeeVendorDocs(actor)) redirect('/no-access');
  const sp = await searchParams;
  const db = await getDb();
  const board = await getVendorDocsBoard(db, actor);
  const canManage = can(actor, 'vendorDocs.manage');
  const canAccept = can(actor, 'vendorDocs.accept');
  const canOpenPv = can(actor, 'pv.manage');
  const canRecordInvoice = can(actor, 'invoice.manage');
  const tab: Tab =
    sp.tab === 'finance' || sp.tab === 'proof' || sp.tab === 'po' || sp.tab === 'invoice' ? sp.tab : canManage ? 'po' : 'invoice';
  const q = (sp.q ?? '').trim();

  const pos = board.pos.filter((p) => matches(q, p.number, p.vendorName, p.projectName));
  const toInvoice = board.toInvoice.filter((p) => matches(q, p.number, p.vendorName, p.projectName));
  const waitingOnAccounting = new Set(board.toInvoice.map((p) => p.id));
  const sent = board.billsSent.filter((b) => matches(q, b.poNumber, b.vendorName, b.projectName, b.billNo));
  const proofs = board.proofs.filter((p) => matches(q, p.number, p.vendorName, ...p.poNumbers));

  // The admin no longer records bills; the ส่งบัญชีแล้ว tab only shows while older bills are still waiting
  const tabs: { key: Tab; label: string; count: number }[] = [
    { key: 'po', label: 'PO รอเอกสาร', count: board.pos.length },
    { key: 'invoice', label: 'รับเอกสารแล้ว รอบัญชีบันทึกใบแจ้งหนี้', count: board.toInvoice.length },
    ...(board.billsSent.length > 0 || tab === 'finance'
      ? [{ key: 'finance' as Tab, label: 'บิลเก่า ส่งบัญชีแล้ว รอบัญชีรับ', count: board.billsSent.length }]
      : []),
    { key: 'proof', label: 'จ่ายแล้ว รอส่งหลักฐานให้ซัพพลายเออร์', count: board.proofs.length },
  ];
  const errorPath = `/vendor-docs?tab=${tab}`;

  return (
    <div className="space-y-5">
      <ActionErrorBanner message={sp.error} clearHref={errorPath} />
      <div>
        <h1 className="text-xl font-bold text-slate-900">ติดตามเอกสาร / วางบิลผู้ขาย</h1>
        <p className="mt-1 text-xs text-slate-600">
          จัดซื้อส่งเอกสาร PO มาในระบบ → แอดมินกดรับเอกสาร งานไปรอที่บัญชีเอง → บัญชีบันทึกใบแจ้งหนี้ / วางบิล แล้วจ่ายเงิน → งานกลับมารอแอดมินส่งหลักฐานการชำระเงินให้ซัพพลายเออร์
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {tabs.map((t) => (
          <Link
            key={t.key}
            href={`/vendor-docs?tab=${t.key}${q ? `&q=${encodeURIComponent(q)}` : ''}`}
            prefetch={false}
            className={`rounded-full border px-3 py-1.5 text-xs font-medium ${
              tab === t.key ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            {t.label} <span className={tab === t.key ? 'text-slate-300' : 'text-slate-500'}>({t.count})</span>
          </Link>
        ))}
        <form className="ml-auto" action="/vendor-docs">
          <input type="hidden" name="tab" value={tab} />
          <input name="q" defaultValue={q} placeholder="ค้นหาเลข PO / PV / ผู้ขาย / โครงการ" className={`${field} w-64`} />
        </form>
      </div>

      {tab === 'po' && (
        <PoTab
          pos={pos}
          canManage={canManage}
          canAccept={canAccept}
          canRecordInvoice={false} /* accounting records from the รับเอกสารแล้ว tab only, after the admin takes the papers in */
          waitingOnAccounting={waitingOnAccounting}
          emptyText="ไม่มี PO ที่ต้องติดตามเอกสาร"
        />
      )}
      {tab === 'invoice' && (
        <PoTab
          pos={toInvoice}
          canManage={false}
          canAccept={canAccept}
          canRecordInvoice={canRecordInvoice}
          waitingOnAccounting={waitingOnAccounting}
          emptyText="ไม่มี PO ที่รอบัญชีบันทึกใบแจ้งหนี้"
        />
      )}
      {tab === 'finance' && <FinanceTab bills={sent} canAccept={canAccept} canManage={canManage} />}
      {tab === 'proof' && <ProofTab proofs={proofs} canManage={canManage} canOpenPv={canOpenPv} />}
    </div>
  );
}

function PoTab({
  pos,
  canManage,
  canAccept,
  canRecordInvoice,
  waitingOnAccounting,
  emptyText,
}: {
  pos: FollowedPo[];
  canManage: boolean;
  canAccept: boolean;
  canRecordInvoice: boolean;
  waitingOnAccounting: Set<string>;
  emptyText: string;
}) {
  if (pos.length === 0) return <Empty text={emptyText} />;
  return (
    <div className="space-y-3">
      {canManage && (
        <form id="close-follow" action={closePoFollowAction} className="flex items-center justify-end gap-2">
          <input type="hidden" name="tab" value="po" />
          <span className="text-xs text-slate-500">ติ๊กเลือก PO ที่เอกสารครบแล้ว</span>
          <ConfirmSubmitButton message="ปิดติดตาม PO ที่เลือก? จะหายจากรายการนี้" className={`${btn} border border-slate-300 bg-white text-slate-700`}>
            เอกสารครบ ปิดติดตาม
          </ConfirmSubmitButton>
        </form>
      )}
      {pos.map((po) => (
        <div key={po.id} className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              {canManage && (
                <input type="checkbox" name="poId" value={po.id} form="close-follow" aria-label={`เลือก ${po.number}`} className="mt-1 h-4 w-4" />
              )}
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/po/${po.id}`} prefetch={false} className="text-sm font-semibold text-blue-700 hover:underline">
                    {po.number}
                  </Link>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700">{PO_KIND_LABELS[po.kind]}</span>
                  {waitingOnAccounting.has(po.id) && (
                    <span className="rounded-full border border-violet-300 bg-violet-50 px-2 py-0.5 text-[11px] text-violet-800">
                      ส่งต่อบัญชีแล้ว รอบันทึกใบแจ้งหนี้
                    </span>
                  )}
                  {po.collectedAt && po.kind !== 'LABOR' && D(po.billed).gte(D(po.gross)) && (
                    <span className="rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-800">
                      บัญชีบันทึกใบแจ้งหนี้ครบแล้ว
                    </span>
                  )}
                  {po.collectedAt ? (
                    <span className="rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-800">
                      รับเอกสารจากจัดซื้อแล้ว {formatThaiDate(po.collectedAt)}
                    </span>
                  ) : po.sentAt ? (
                    <span className="rounded-full border border-blue-300 bg-blue-50 px-2 py-0.5 text-[11px] text-blue-800">
                      จัดซื้อส่งเอกสารแล้ว {formatThaiDate(po.sentAt)} รอแอดมินรับ
                    </span>
                  ) : (
                    <span className="rounded-full border border-yellow-300 bg-yellow-50 px-2 py-0.5 text-[11px] text-yellow-800">รอจัดซื้อส่งเอกสาร</span>
                  )}
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  {po.vendorName} · {po.projectName ?? 'ซื้อเข้าสำนักงาน'}
                  {po.approvedAt && <> · อนุมัติ {formatThaiDate(po.approvedAt)}</>}
                </p>
              </div>
            </div>
            <div className="text-right text-xs text-slate-600">
              <div>
                ยอด PO <span className="font-semibold text-slate-900">฿{formatMoneyDisplay(po.gross)}</span>
              </div>
              <div>
                บัญชีบันทึกใบแจ้งหนี้แล้ว <span className="font-semibold text-slate-900">฿{formatMoneyDisplay(po.billed)}</span>
              </div>
            </div>
          </div>

          {po.sentAt && (
            <div className="mt-3 rounded-lg border border-blue-100 bg-blue-50/50 px-3 py-2 text-xs text-slate-700">
              <span className="font-medium">เอกสารจากจัดซื้อ</span>
              {po.sentByName && <> · ส่งโดย {po.sentByName}</>}
              {po.sentNote && <> · {po.sentNote}</>}
              {po.sentFiles.length > 0 ? (
                <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                  {po.sentFiles.map((f) => (
                    <li key={f.id}>
                      <a href={f.url} target="_blank" rel="noreferrer" className="text-blue-700 hover:underline">
                        {f.name}
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="text-slate-500"> · ไม่มีไฟล์แนบ</span>
              )}
            </div>
          )}

          {po.bills.length > 0 && (
            <ul className="mt-3 space-y-1.5">
              {po.bills.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center gap-2 text-xs">
                  <BillChip bill={b} />
                  <span className="text-slate-500">
                    วันที่ {formatThaiDate(b.billDate)}
                    {b.dueDate && <> · ครบกำหนด {formatThaiDate(b.dueDate)}</>}
                  </span>
                  {canAccept && b.status === 'WITH_ADMIN' && (
                    <form action={sendBillAction}>
                      <input type="hidden" name="tab" value="po" />
                      <input type="hidden" name="billId" value={b.id} />
                      <button type="submit" className={`${btn} bg-blue-600 text-white`}>
                        ส่งบัญชี
                      </button>
                    </form>
                  )}
                  {(canManage || canAccept) && b.status !== 'ACCEPTED' && (
                    <form action={cancelBillAction}>
                      <input type="hidden" name="tab" value="po" />
                      <input type="hidden" name="billId" value={b.id} />
                      <ConfirmSubmitButton message="ยกเลิกบิลนี้?" className="text-[11px] text-red-600 hover:underline">
                        ยกเลิก
                      </ConfirmSubmitButton>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          )}

          {(canManage || canRecordInvoice) && (
            <div className="mt-3 flex flex-wrap items-start gap-2">
              {canManage && !po.collectedAt && (
                <form action={collectPoDocsAction}>
                  <input type="hidden" name="tab" value="po" />
                  <input type="hidden" name="poId" value={po.id} />
                  <button type="submit" className={`${btn} border border-emerald-300 bg-emerald-50 text-emerald-800`}>
                    {po.sentAt ? 'รับเอกสารแล้ว' : 'รับเอกสารจากจัดซื้อแล้ว (ได้ตัวจริงมา)'}
                  </button>
                </form>
              )}
              {canRecordInvoice && po.kind !== 'LABOR' && (
                <Link
                  href={`/invoices/new?poId=${po.id}`}
                  prefetch={false}
                  className={`${btn} border border-blue-300 bg-blue-50 text-blue-800`}
                >
                  + บันทึกใบแจ้งหนี้ (บัญชี)
                </Link>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function FinanceTab({ bills, canAccept, canManage }: { bills: VendorBillRow[]; canAccept: boolean; canManage: boolean }) {
  if (bills.length === 0) return <Empty text="ไม่มีบิลที่รอบัญชีรับ" />;
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
      <table className="w-full text-xs">
        <thead className="bg-slate-50 text-slate-600">
          <tr>
            <th className="px-3 py-2 text-left">PO</th>
            <th className="px-3 py-2 text-left">ผู้ขาย / โครงการ</th>
            <th className="px-3 py-2 text-left">เลขที่บิล</th>
            <th className="px-3 py-2 text-left">วันที่วางบิล</th>
            <th className="px-3 py-2 text-left">ครบกำหนด</th>
            <th className="px-3 py-2 text-right">ยอดเงิน</th>
            <th className="px-3 py-2 text-left">ส่งโดย</th>
            <th className="px-3 py-2" />
          </tr>
        </thead>
        <tbody>
          {bills.map((b) => (
            <tr key={b.id} className="border-t border-slate-100">
              <td className="px-3 py-2">
                <Link href={`/po/${b.poId}`} prefetch={false} className="font-medium text-blue-700 hover:underline">
                  {b.poNumber}
                </Link>
              </td>
              <td className="px-3 py-2">
                {b.vendorName}
                <div className="text-slate-500">{b.projectName ?? 'ซื้อเข้าสำนักงาน'}</div>
              </td>
              <td className="px-3 py-2">{b.billNo || '-'}</td>
              <td className="px-3 py-2">{formatThaiDate(b.billDate)}</td>
              <td className="px-3 py-2">{b.dueDate ? formatThaiDate(b.dueDate) : '-'}</td>
              <td className="px-3 py-2 text-right font-semibold">฿{formatMoneyDisplay(b.amount)}</td>
              <td className="px-3 py-2">
                {b.createdByName}
                {b.sentAt && <div className="text-slate-500">{formatThaiDate(b.sentAt)}</div>}
                {b.note && <div className="text-slate-500">{b.note}</div>}
              </td>
              <td className="px-3 py-2 text-right whitespace-nowrap">
                {canAccept && (
                  <form action={acceptBillAction} className="inline">
                    <input type="hidden" name="tab" value="finance" />
                    <input type="hidden" name="billId" value={b.id} />
                    <button type="submit" className={`${btn} bg-emerald-600 text-white`}>
                      รับบิลแล้ว
                    </button>
                  </form>
                )}
                {(canAccept || canManage) && (
                  <form action={cancelBillAction} className="ml-2 inline">
                    <input type="hidden" name="tab" value="finance" />
                    <input type="hidden" name="billId" value={b.id} />
                    <ConfirmSubmitButton message="ยกเลิกบิลนี้?" className="text-[11px] text-red-600 hover:underline">
                      ยกเลิก
                    </ConfirmSubmitButton>
                  </form>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="border-t border-slate-100 px-3 py-2 text-[11px] text-slate-500">ไฟล์บิลที่แอดมินแนบอยู่ในหน้า PO หัวข้อไฟล์แนบ</p>
    </div>
  );
}

function ProofTab({
  proofs,
  canManage,
  canOpenPv,
}: {
  proofs: Awaited<ReturnType<typeof getVendorDocsBoard>>['proofs'];
  canManage: boolean;
  canOpenPv: boolean;
}) {
  if (proofs.length === 0) return <Empty text="ไม่มีรายการจ่ายเงินที่รอส่งหลักฐาน" />;
  return (
    <div className="space-y-3">
      {proofs.map((pv) => (
        <div key={pv.id} className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              {canOpenPv ? (
                <Link href={`/pv/${pv.id}`} prefetch={false} className="text-sm font-semibold text-blue-700 hover:underline">
                  {pv.number}
                </Link>
              ) : (
                <span className="text-sm font-semibold text-slate-900">{pv.number}</span>
              )}
              <p className="mt-1 text-xs text-slate-600">
                {pv.vendorName}
                {pv.poNumbers.length > 0 && <> · PO {pv.poNumbers.join(', ')}</>}
              </p>
              <p className="text-xs text-slate-500">
                ติดต่อ: {[pv.vendorPhone, pv.vendorEmail].filter(Boolean).join(' · ') || 'ไม่มีข้อมูลติดต่อในทะเบียน'}
              </p>
            </div>
            <div className="text-right text-xs text-slate-600">
              <div>
                จ่ายแล้ว <span className="font-semibold text-emerald-700">฿{formatMoneyDisplay(pv.net)}</span>
              </div>
              <div>
                {pv.paidAt ? formatThaiDate(pv.paidAt) : ''} {pv.payMethod ? `· ${PAY_METHOD_LABELS[pv.payMethod] ?? pv.payMethod}` : ''}
              </div>
            </div>
          </div>
          <div className="mt-3 rounded-lg border border-emerald-100 bg-emerald-50/50 px-3 py-2 text-xs text-slate-700">
            <span className="font-medium">ไฟล์จากบัญชี (Pay-in / สลิปโอน)</span>
            {pv.pvFiles.length > 0 ? (
              <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                {pv.pvFiles.map((f) => (
                  <li key={f.id}>
                    <a href={f.url} target="_blank" rel="noreferrer" className="text-blue-700 hover:underline">
                      {f.name}
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <span className="text-slate-500"> · บัญชียังไม่ได้แนบไฟล์ที่ใบสำคัญจ่าย</span>
            )}
          </div>
          {canManage && (
            <form action={proofSentAction} className="mt-3 grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-3">
              <input type="hidden" name="tab" value="proof" />
              <input type="hidden" name="pvId" value={pv.id} />
              <label className="text-[11px] text-slate-600">
                ส่งทางไหน
                <input name="channel" list="proof-channels" className={field} placeholder="LINE / อีเมล / ส่งพร้อมเช็ค" />
              </label>
              <label className="text-[11px] text-slate-600">
                หมายเหตุ
                <input name="note" className={field} />
              </label>
              <label className="text-[11px] text-slate-600">
                แนบสลิป / หลักฐานเพิ่ม (ไม่ต้องแนบซ้ำถ้าใช้ไฟล์จากบัญชี)
                <input type="file" name="files" multiple accept="image/*,application/pdf" className="block w-full text-xs" />
              </label>
              <div className="sm:col-span-3">
                <button type="submit" className={`${btn} bg-emerald-600 text-white`}>
                  ส่งหลักฐานให้ซัพพลายเออร์แล้ว
                </button>
              </div>
            </form>
          )}
        </div>
      ))}
      <datalist id="proof-channels">
        <option value="LINE" />
        <option value="อีเมล" />
        <option value="ส่งพร้อมเช็ค" />
        <option value="ไปรษณีย์" />
      </datalist>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500">{text}</div>;
}
