import Link from 'next/link';
import { getDb } from '@/db/client';
import { formatThaiDate } from '@/domain/thai';
import { requireUser } from '@/server/auth/current-user';
import { listPvs } from '@/server/services/pv';
import { DeptFilterLinks, DeptStageBadge } from '@/components/dept-stage-badge';
import { resolveDeptParam } from '@/domain/dept-stage';
import { pvStagesFor } from '@/server/services/dept-stage';
import { formatMoneyDisplay } from '@/domain/money';
import { can } from '@/server/policy';
import { BulkDeleteBar, BulkDeleteProvider, SelectAllBox, SelectBox } from '@/components/bulk-delete';
import { deletePvsAction } from '@/app/(app)/accounting/delete-actions';
import { returnOnRefusal } from '@/lib/action-outcome';
import { ActionErrorBanner } from '@/components/action-error-banner';
import { listCreditBillsToPay, listGoodsPosToPay } from '@/server/services/po-pay-route';
import { listOpenPayables } from '@/server/services/payable';
import { payGoodsPoAction } from './actions';

export default async function PvListPage({ searchParams }: { searchParams: Promise<{ error?: string | string[]; dept?: string | string[] }> }) {
  const sp = await searchParams;
  const actor = await requireUser();
  const db = await getDb();
  const canPay = can(actor, 'pv.manage');
  const [allPvs, goodsPos, openPayables, creditBills] = await Promise.all([
    listPvs(db, actor),
    listGoodsPosToPay(db, actor),
    canPay ? listOpenPayables(db, actor, {}) : Promise.resolve([]),
    listCreditBillsToPay(db, actor),
  ]);
  const stageMap = await pvStagesFor(db, allPvs.map((pv) => pv.id));
  const allStages = allPvs.map((pv) => stageMap.get(pv.id)!);
  const dept = resolveDeptParam(sp.dept, actor.roles, allStages.map((x) => x.dept));
  const items = allPvs.filter((pv) => dept === 'ALL' || stageMap.get(pv.id)!.dept === dept);
  // Approved PRVs (ขอจ้างช่าง / ขอจ้างแจ้งค่าแรง ค่าของ) whose debt is waiting for a PV
  const prvPayables = openPayables.filter((p) => p.prvId);
  // Owner and admin: a voucher not yet approved, or a cancelled one, can be removed for good
  const canDelete = can(actor, 'accounting.delete');

  const page = (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            ใบสำคัญจ่าย (Payment Vouchers)
          </h1>
          <p className="text-xs text-slate-600">
            รวบรวมรายการตั้งหนี้ คำนวณภาษีหัก ณ ที่จ่าย ส่งเจ้าของอนุมัติ และบันทึกการโอนเงิน
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canDelete && <BulkDeleteBar />}
          <Link
            href="/pv/new"
            className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 text-xs font-medium"
          >
            + สร้างใบสำคัญจ่าย (PV)
          </Link>
        </div>
      </div>

      <ActionErrorBanner message={sp.error} clearHref="/pv" />

      {canPay && (goodsPos.length > 0 || prvPayables.length > 0 || creditBills.due.length > 0 || creditBills.upcoming.length > 0) && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-4 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900">รายการรอทำจ่าย</h2>
          {goodsPos.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-700">PO ค่าของ / อุปกรณ์ (จากใบขอซื้อสินค้า)</h3>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-xs">
                  <thead className="text-slate-500">
                    <tr>
                      <th className="px-3 py-2 text-left">PO</th>
                      <th className="px-3 py-2 text-left">ผู้ขาย</th>
                      <th className="px-3 py-2 text-left">โครงการ</th>
                      <th className="px-3 py-2 text-left">รายการ</th>
                      <th className="px-3 py-2 text-right">ยอดรวม VAT</th>
                      <th className="px-3 py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-amber-100">
                    {goodsPos.map((g) => (
                      <tr key={`${g.poId}-${g.installmentId ?? 'po'}`}>
                        <td className="px-3 py-2 font-medium">
                          <Link href={`/po/${g.poId}`} className="text-blue-600 hover:underline">{g.poNumber}</Link>
                        </td>
                        <td className="px-3 py-2">{g.vendorName}</td>
                        <td className="px-3 py-2">{g.projectName ?? '-'}</td>
                        <td className="px-3 py-2">{g.label}</td>
                        <td className="px-3 py-2 text-right font-semibold">฿{formatMoneyDisplay(g.amount)}</td>
                        <td className="px-3 py-2 text-right">
                          <form
                            action={async () => {
                              'use server';
                              await returnOnRefusal('/pv', () => payGoodsPoAction(g.poId, g.installmentId));
                            }}
                          >
                            <button type="submit" className="rounded bg-blue-600 hover:bg-blue-700 text-white px-3 py-1 text-[11px] font-medium">
                              ทำจ่าย (PV)
                            </button>
                          </form>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {(creditBills.due.length > 0 || creditBills.upcoming.length > 0) && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-700">PO เครดิต: บิลผู้ขายครบกำหนดจ่าย</h3>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-xs">
                  <thead className="text-slate-500">
                    <tr>
                      <th className="px-3 py-2 text-left">PO</th>
                      <th className="px-3 py-2 text-left">ผู้ขาย</th>
                      <th className="px-3 py-2 text-left">โครงการ</th>
                      <th className="px-3 py-2 text-left">ใบแจ้งหนี้</th>
                      <th className="px-3 py-2 text-left">ครบกำหนด</th>
                      <th className="px-3 py-2 text-right">ยอดรวม VAT</th>
                      <th className="px-3 py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-amber-100">
                    {[...creditBills.due.map((b) => ({ ...b, isDue: true })), ...creditBills.upcoming.map((b) => ({ ...b, isDue: false }))].map((b) => (
                      <tr key={b.id} className={b.isDue ? '' : 'text-slate-500'}>
                        <td className="px-3 py-2 font-medium">
                          {b.poId ? <Link href={`/po/${b.poId}`} className="text-blue-600 hover:underline">{b.poNumber}</Link> : '-'}
                        </td>
                        <td className="px-3 py-2">{b.vendorName}</td>
                        <td className="px-3 py-2">{b.projectName ?? '-'}</td>
                        <td className="px-3 py-2">{b.invoiceNo ?? '-'}</td>
                        <td className="px-3 py-2">{formatThaiDate(b.dueDate)}</td>
                        <td className="px-3 py-2 text-right font-semibold">฿{formatMoneyDisplay(b.gross)}</td>
                        <td className="px-3 py-2 text-right">
                          {b.isDue ? (
                            <Link
                              href={`/pv/new?vendorId=${encodeURIComponent(b.vendorId)}&payableId=${encodeURIComponent(b.id)}`}
                              className="rounded bg-blue-600 hover:bg-blue-700 text-white px-3 py-1 text-[11px] font-medium"
                            >
                              ทำจ่าย (PV)
                            </Link>
                          ) : (
                            <span className="text-[11px]">ยังไม่ครบเครดิต</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {prvPayables.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-700">ใบขอเบิก (PRV) อนุมัติแล้ว: ค่าจ้างช่าง / ค่าแรง</h3>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-xs">
                  <thead className="text-slate-500">
                    <tr>
                      <th className="px-3 py-2 text-left">PRV</th>
                      <th className="px-3 py-2 text-left">ผู้รับเงิน</th>
                      <th className="px-3 py-2 text-left">PO</th>
                      <th className="px-3 py-2 text-right">หัก ณ ที่จ่ายที่ขอ</th>
                      <th className="px-3 py-2 text-right">ยอดรวม VAT</th>
                      <th className="px-3 py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-amber-100">
                    {prvPayables.map((p) => (
                      <tr key={p.id}>
                        <td className="px-3 py-2 font-medium">
                          <Link href={`/prv/${p.prvId}`} className="text-blue-600 hover:underline">{p.prvNumber ?? p.note}</Link>
                        </td>
                        <td className="px-3 py-2">{p.vendorName}</td>
                        <td className="px-3 py-2">{p.poNumber ?? '-'}</td>
                        <td className="px-3 py-2 text-right">{p.prvWhtRate ?? 0}%</td>
                        <td className="px-3 py-2 text-right font-semibold">฿{formatMoneyDisplay(p.gross)}</td>
                        <td className="px-3 py-2 text-right">
                          <Link
                            href={`/pv/new?vendorId=${encodeURIComponent(p.vendorId)}&payableId=${encodeURIComponent(p.id)}`}
                            className="rounded bg-blue-600 hover:bg-blue-700 text-white px-3 py-1 text-[11px] font-medium"
                          >
                            ทำจ่าย (PV)
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {allPvs.length > 0 && <DeptFilterLinks stages={allStages} selected={dept} basePath="/pv" />}

      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-600 text-xs">
            <tr>
              {canDelete && (
                <th className="w-8 px-4 py-3">
                  <SelectAllBox items={items.map((pv) => ({ id: pv.id, label: `${pv.number} · ${pv.vendorName}` }))} />
                </th>
              )}
              <th className="px-4 py-3 text-left">เลขที่ PV</th>
              <th className="px-4 py-3 text-left">ผู้ขาย</th>
              <th className="px-4 py-3 text-right">ยอดรวม</th>
              <th className="px-4 py-3 text-right">หัก ณ ที่จ่าย</th>
              <th className="px-4 py-3 text-right">ยอดจ่ายสุทธิ</th>
              <th className="px-4 py-3 text-left">อยู่ที่ฝ่าย</th>
              <th className="px-4 py-3 text-left">วันที่จ่าย</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.length === 0 ? (
              <tr>
                <td colSpan={canDelete ? 8 : 7} className="px-4 py-8 text-center text-slate-500">
                  {allPvs.length === 0 ? 'ยังไม่มีใบสำคัญจ่าย' : 'ไม่มีใบสำคัญจ่ายที่รอฝ่ายนี้'}
                </td>
              </tr>
            ) : (
              items.map((pv) => (
                <tr key={pv.id} className="hover:bg-slate-50">
                  {canDelete && (
                    <td className="px-4 py-3">
                      <SelectBox id={pv.id} label={`${pv.number} · ${pv.vendorName}`} />
                    </td>
                  )}
                  <td className="px-4 py-3 font-medium">
                    <Link
                      href={`/pv/${pv.id}`}
                      className="text-blue-600 hover:underline"
                    >
                      {pv.number}
                    </Link>
                  </td>
                  <td className="px-4 py-3">{pv.vendorName}</td>
                  <td className="px-4 py-3 text-right">
                    ฿{formatMoneyDisplay(pv.gross)}
                  </td>
                  <td className="px-4 py-3 text-right text-amber-700">
                    ฿{formatMoneyDisplay(pv.wht)}
                  </td>
                  <td className="px-4 py-3 text-right font-semibold text-slate-900">
                    ฿{formatMoneyDisplay(pv.net)}
                  </td>
                  <td className="px-4 py-3">
                    <DeptStageBadge stage={stageMap.get(pv.id)!} />
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">
                    {pv.paidAt ? pv.paidAt : formatThaiDate(pv.createdAt)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );

  if (!canDelete) return page;
  return (
    <BulkDeleteProvider
      action={deletePvsAction}
      noun="ใบสำคัญจ่าย"
      hint="ลบได้เฉพาะใบร่าง ใบรออนุมัติ ใบที่ถูกตีกลับ และใบที่ยกเลิกแล้ว รายการตั้งจ่ายในใบจะกลับไปรอตั้งจ่ายตามเดิม ใบที่อนุมัติหรือจ่ายเงินแล้วต้องยกเลิกก่อน"
    >
      {page}
    </BulkDeleteProvider>
  );
}
