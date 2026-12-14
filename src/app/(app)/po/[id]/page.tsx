import Link from 'next/link';
import { ActionErrorBanner } from '@/components/action-error-banner';
import { ConfirmSubmitButton } from '@/components/confirm-submit-button';
import { messageOnRefusal, returnOnRefusal } from '@/lib/action-outcome';
import { PAY_METHOD_LABEL } from '@/domain/payment-terms';
import { getDb } from '@/db/client';
import { computeDocTotals, D } from '@/domain/money';
import { formatThaiDate } from '@/domain/thai';
import { requireUser } from '@/server/auth/current-user';
import { can, isSiteScopedOnly } from '@/server/policy';
import { listActivity } from '@/server/services/activity';
import { listAttachments, listComments } from '@/server/services/attachments';
import { type SerializedPoRevisionPayload } from '@/server/services/po';
import { getCloseShortRequestsForPo } from '@/server/services/close-short';
import { getPoSummary } from '@/server/services/invoice';
import { listPrvsForPo } from '@/server/services/prv';
import { isGoodsPo } from '@/server/services/po-pay-route';
import { listPoReceipts } from '@/server/services/receipt';
import { ActivityFeed } from '@/components/activity-feed';
import { ApprovalBar } from '@/components/approval-bar';
import { AttachmentsBox } from '@/components/attachments';
import { BILL_STATUS_LABELS, canSeeVendorDocs, getPoDocFollow, listPoVendorBills, SENT_FOLDER } from '@/server/services/vendor-docs';
import { sendPoDocsAction } from '@/app/(app)/vendor-docs/actions';
import { SignedRow } from '@/components/signed-row';
import { poSigners } from '@/server/services/doc-signers';
import { PriceIncreasePanel } from '@/components/price-increase';
import { listPoPriceIncreases } from '@/server/services/price-history';
import { CommentBox } from '@/components/comment-box';
import { DocStatusBadge } from '@/components/doc-status-badge';
import { DeptStageBadge } from '@/components/dept-stage-badge';
import { poStagesFor } from '@/server/services/dept-stage';
import { formatMoneyDisplay } from '@/domain/money';
import { PoSummaryCard } from '@/components/po-summary-card';
import { BoqOverrunPanel } from '@/components/boq-overrun-panel';
import { BoqCategoryOverrunNote } from '@/components/boq-category-overrun';
import { getPoBoqCheck } from '@/server/services/boq-overrun';
import { previewPoDeletion } from '@/server/services/po-delete';
import { DeleteDocButton } from '@/components/bulk-delete';
import { deleteReceiptsAction } from '@/app/(app)/delete-actions';
import { getPoOrNotFound } from '../get-po-or-not-found';
import { PoDeleteButton } from './po-delete-button';
import { PoInstallmentsEditor } from './po-installments-editor';
import { CONDITION_LABELS } from '@/domain/installment';
import { canEditPoInstallments } from '@/server/services/po-installments';
import { PO_EDITABLE } from '../edit-rule';
import {
  addPoCommentAction,
  approveCloseShortAction,
  approvePoAction,
  cancelPoAction,
  markOrderedAction,
  rejectCloseShortAction,
  rejectPoAction,
  requestCloseShortAction,
  reviewPoAction,
  submitPoAction,
} from '../actions';
import {
  requestInstallmentAction,
  requestPrepaidAction,
} from '@/app/(app)/invoices/actions';

export default async function PoDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const { id } = await params;
  const { error: actionError } = await searchParams;
  const actor = await requireUser();
  const db = await getDb();
  const [po, activities, attachments, comments, receipts, closeShortReqs, summary, vendorBills, docFollow] =
    await Promise.all([
      getPoOrNotFound(db, actor, id),
      listActivity(db, 'PO', id),
      listAttachments(db, 'PO', id),
      listComments(db, 'PO', id),
      listPoReceipts(db, id),
      getCloseShortRequestsForPo(db, id),
      getPoSummary(db, id),
      listPoVendorBills(db, id),
      getPoDocFollow(db, id),
    ]);
  const prvsForPo = await listPrvsForPo(db, id);
  // Finance splits an installment PO by % while nothing has been claimed on it
  const canSplit =
    po.paymentType === 'INSTALLMENT' &&
    po.status !== 'CANCELLED' &&
    po.status !== 'REJECTED' &&
    can(actor, 'po.installments') &&
    (await canEditPoInstallments(db, id));
  // Payments asked for from a project PO go through a ใบขอเบิก (PRV): PM checks, the owner approves, then accounting pays by PV
  const poPayable = po.status === 'APPROVED' || po.status === 'ORDERED' || po.status === 'COMPLETED';
  // A PO from a ขอซื้อสินค้า PR skips the PRV: finance pays it straight on the PV menu
  const goodsPo = await isGoodsPo(db, id);
  const viaPrv = Boolean(po.projectId) && !goodsPo;
  const canOpenPrv = viaPrv && poPayable && can(actor, 'prv.create', { projectId: po.projectId! });
  const boqCheck = po.projectId ? await getPoBoqCheck(db, actor, id) : null;
  const signers = await poSigners(db, po);
  // Prices are the office's business: site staff see the order, not what other projects paid
  const priceIncreases = isSiteScopedOnly(actor) ? [] : await listPoPriceIncreases(db, po);
  const deletion = can(actor, 'po.delete') ? await previewPoDeletion(db, actor, id) : null;
  const canDeleteReceipt = can(actor, 'data.delete');
  const pendingCloseShort = closeShortReqs.find((r) => r.request.status === 'PENDING');
  const hasSomeReceipt = receipts.length > 0;
  const hasRemainingQty = po.lines.some((l) => l.remainingQty.gt(0));

  const pendingPayload = po.pendingRevision as SerializedPoRevisionPayload | null;
  const targetGross = pendingPayload
    ? computeDocTotals({
        vatMode: pendingPayload.vatMode,
        billDiscount: D(pendingPayload.billDiscount || 0),
        shipping: D(pendingPayload.shipping || 0),
        lines: pendingPayload.lines.map((l) => ({
          qty: D(l.qty),
          unitPrice: D(l.unitPrice),
          discount: D(l.discount),
        })),
      }).gross
    : D(po.gross);
  // A PO sent by purchasing waits for the purchasing head before it goes to the owner
  const canReview = po.status === 'PENDING_REVIEW' && can(actor, 'po.review', { createdBy: po.createdBy });
  const isWaitingApproval =
    po.status === 'PENDING_APPROVAL' || Boolean(pendingPayload?.submittedForApproval);
  const canApprove =
    isWaitingApproval &&
    can(actor, 'po.approve', { createdBy: po.createdBy });

  const deptStage = (await poStagesFor(db, [id])).get(id);
  return (
    <div className="space-y-6">
      <ActionErrorBanner message={actionError} clearHref={`/po/${id}`} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold text-slate-900">{po.number}</h1>
            <DocStatusBadge status={po.status} />
            {deptStage && <DeptStageBadge stage={deptStage} />}
            {po.closedShort && (
              <DocStatusBadge status="CLOSED" customLabel="ปิดยอดค้างรับแล้ว" />
            )}
            {pendingPayload && (
              <DocStatusBadge
                status="PENDING_APPROVAL"
                customLabel={`มีฉบับแก้ไขครั้งที่ ${po.currentRevision}`}
              />
            )}
          </div>
          <p className="text-xs text-slate-600 mt-1">
            โครงการ: {po.projectCode} - {po.projectName} · ผู้ขาย: {po.vendorName} · ผู้เปิด:{' '}
            {po.creatorName} · {formatThaiDate(po.docDate ?? po.createdAt)}
          </p>
          <p className="text-xs text-slate-600 mt-0.5">
            {[
              po.requesterName && `ผู้ขอซื้อ: ${po.requesterName}${po.department ? ` (${po.department})` : ''}`,
              po.deliveryAddress && `สถานที่จัดส่ง: ${po.deliveryAddress}`,
              `วิธีชำระเงิน: ${PAY_METHOD_LABEL[po.payMethod]}`,
              po.paymentTerms && `เงื่อนไข: ${po.paymentTerms}`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href={`/api/pdf/po/${po.id}`}
            target="_blank"
            rel="noreferrer"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            พิมพ์ PDF
          </a>
          {can(actor, 'po.manage') && PO_EDITABLE.includes(po.status) && (
              <Link
                href={`/po/${po.id}/edit`}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                แก้ไข PO
              </Link>
            )}
          {(po.status === 'APPROVED' || po.status === 'ORDERED') &&
            hasRemainingQty &&
            can(actor, 'receipt.create', { projectId: po.projectId }) && (
              <Link
                href={`/receive/${po.id}`}
                className="rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-2 text-xs font-medium"
              >
                รับของตาม PO นี้
              </Link>
            )}
        </div>
      </div>

      {po.rejectReason && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-800">
          <strong>เหตุผลที่ตีกลับ:</strong> {po.rejectReason}
        </div>
      )}

      {boqCheck && <BoqOverrunPanel poId={po.id} check={boqCheck} />}

      {boqCheck && <BoqCategoryOverrunNote overruns={boqCheck.categories} className="print:hidden" />}

      <PriceIncreasePanel increases={priceIncreases} />

      {po.status === 'PENDING_REVIEW' && (
        <ApprovalBar
          canApprove={canReview}
          approverHint="รอหัวหน้าจัดซื้อตรวจสอบ: เมื่ออนุมัติแล้วจะส่งต่อให้เจ้าของอนุมัติทุกใบ (ผู้เปิด PO ตรวจเองไม่ได้)"
          onApprove={async () => {
            'use server';
            return messageOnRefusal(() => reviewPoAction(id));
          }}
          onReject={async (reason) => {
            'use server';
            return messageOnRefusal(() => rejectPoAction(id, reason));
          }}
        />
      )}

      {isWaitingApproval && (
        <ApprovalBar
          canApprove={canApprove}
          approverHint="รอเจ้าของอนุมัติ: เจ้าของอนุมัติ PO ทุกใบหลังหัวหน้าจัดซื้อตรวจแล้ว ถ้าทำให้หมวด BOQ เกินงบ ต้องอนุมัติใบ AP ก่อน"
          onApprove={async () => {
            'use server';
            return messageOnRefusal(() => approvePoAction(id));
          }}
          onReject={async (reason) => {
            'use server';
            return messageOnRefusal(() => rejectPoAction(id, reason));
          }}
        />
      )}

      {pendingPayload && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <strong className="text-amber-900">
              ฉบับแก้ไขครั้งที่ {po.currentRevision} ({pendingPayload.reason})
            </strong>
            <span>ยอดใหม่: ฿{formatMoneyDisplay(targetGross.toFixed(2))}</span>
          </div>
          <p className="text-amber-800">
            {pendingPayload.submittedForApproval
              ? 'ฉบับนี้ทำให้หมวด BOQ เกินงบ จึงรออนุมัติ (ต้องมีใบ AP จากเจ้าของ) ยอด PO จะเปลี่ยนเมื่ออนุมัติแล้ว'
              : 'ยังไม่ได้ใช้ฉบับนี้ กด "ใช้ฉบับแก้ไขนี้" ท้ายหน้าเพื่ออัปเดตยอด PO งวดเงิน และยอดคงเหลือ'}
          </p>
          <ul className="list-disc pl-5 text-amber-800">
            {pendingPayload.lines.map((nl, idx) => (
              <li key={idx}>
                {nl.description}: จำนวน {Number(nl.qty)} {nl.unitName} × ฿
                {formatMoneyDisplay(nl.unitPrice)}
              </li>
            ))}
          </ul>
        </div>
      )}

      <PoSummaryCard summary={summary} />

      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-slate-600 text-xs">
            <tr>
              <th className="px-4 py-3 text-left">รายการ</th>
              <th className="px-4 py-3 text-right">จำนวนสั่ง</th>
              <th className="px-4 py-3 text-right">รับแล้ว</th>
              <th className="px-4 py-3 text-right">ค้างรับ</th>
              <th className="px-4 py-3 text-left">หน่วย</th>
              <th className="px-4 py-3 text-right">ราคา/หน่วย</th>
              <th className="px-4 py-3 text-right">ส่วนลด</th>
              <th className="px-4 py-3 text-right">รวม (รวม VAT)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {po.lines.map((l) => (
              <tr key={l.id}>
                <td className="px-4 py-3 font-medium">
                  {l.description}
                  {l.detail && <span className="block text-xs font-normal text-slate-500">{l.detail}</span>}
                </td>
                <td className="px-4 py-3 text-right">{Number(l.qty)}</td>
                <td className="px-4 py-3 text-right text-emerald-700">
                  {l.receivedQty.toNumber()}
                </td>
                <td className="px-4 py-3 text-right font-medium">
                  {l.remainingQty.toNumber()}
                </td>
                <td className="px-4 py-3">{l.unitName}</td>
                <td className="px-4 py-3 text-right">฿{formatMoneyDisplay(l.unitPrice)}</td>
                <td className="px-4 py-3 text-right">฿{formatMoneyDisplay(l.discount)}</td>
                <td className="px-4 py-3 text-right font-medium">
                  ฿{formatMoneyDisplay(l.gross)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {receipts.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
          <h3 className="text-sm font-semibold text-slate-900">ประวัติการรับของ</h3>
          <div className="divide-y divide-slate-100 text-xs">
            {receipts.map((r) => {
              // A cancelled receipt no longer counts as received, so it must not read like one
              const cancelled = r.status === 'CANCELLED';
              return (
                <div key={r.id} className="py-2 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <span className={`font-semibold ${cancelled ? 'text-slate-400 line-through' : 'text-slate-900'}`}>
                        ใบส่งของ: {r.deliveryNoteNo || '-'}
                      </span>
                      {cancelled ? (
                        <span className="inline-flex items-center rounded-full border border-red-300 bg-red-50 px-2.5 py-0.5 text-xs font-medium text-red-700">
                          ยกเลิก
                        </span>
                      ) : (
                        <DocStatusBadge status={r.status} />
                      )}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-slate-600">
                        รับเมื่อ {r.receivedAt} · โดย {r.receiverName}
                      </span>
                      {canDeleteReceipt && (
                        <DeleteDocButton
                          action={deleteReceiptsAction}
                          id={r.id}
                          label={`${po.number} รับวันที่ ${r.receivedAt}${r.deliveryNoteNo ? ` (${r.deliveryNoteNo})` : ''}`}
                          noun="ใบรับของ"
                          unit="ใบ"
                          hint="สินค้าที่รับเข้ามาจะถูกตัดออกจากสต็อก และใบสั่งซื้อจะกลับไปรอรับของส่วนนี้ (รับใหม่ได้) ถ้าของถูกเบิก/โอนไปแล้ว ใบสั่งซื้อปิดแล้ว หรือวางบิลไปแล้วเกินยอดที่จะเหลือ จะลบไม่ได้"
                          backTo={`/po/${po.id}`}
                        />
                      )}
                    </div>
                  </div>
                  {cancelled && r.cancelReason && <p className="text-red-700">เหตุผลที่ยกเลิก: {r.cancelReason}</p>}
                  <ul className={`list-disc pl-5 ${cancelled ? 'text-slate-400 line-through' : 'text-slate-700'}`}>
                    {r.lines.map((rl) => (
                      <li key={rl.id}>
                        {rl.description}: รับ {Number(rl.qty)} {rl.unitName}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {po.paymentType === 'INSTALLMENT' && po.installments.length === 0 && po.status !== 'CANCELLED' && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2">
          <h3 className="text-sm font-semibold text-amber-900">ตารางงวดการจ่ายเงิน: รอบัญชีแบ่งงวด (%)</h3>
          <p className="text-xs text-amber-800">PO นี้เลือกแบ่งจ่ายหลายงวด บัญชีเป็นคนกำหนดว่างวดละกี่ % เมื่อแบ่งแล้วหน้างานจึงขอเบิกทีละงวดได้</p>
          {canSplit && (
            <PoInstallmentsEditor poId={po.id} gross={po.gross} current={[]} />
          )}
        </div>
      )}

      {po.installments.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
          <h3 className="text-sm font-semibold text-slate-900">ตารางงวดการจ่ายเงิน</h3>
          {canSplit && (
            <PoInstallmentsEditor
              poId={po.id}
              gross={po.gross}
              current={po.installments.map((i) => ({ name: i.name, percent: i.percent ?? '', condition: i.condition, conditionNote: i.conditionNote }))}
            />
          )}
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-3 py-2 text-left">งวด</th>
                <th className="px-3 py-2 text-left">เงื่อนไข</th>
                <th className="px-3 py-2 text-right">สัดส่วน</th>
                <th className="px-3 py-2 text-right">จำนวนเงิน</th>
                <th className="px-3 py-2 text-left">สถานะ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {po.installments.map((inst) => (
                <tr key={inst.id}>
                  <td className="px-3 py-2 font-medium">{inst.name}</td>
                  <td className="px-3 py-2">{CONDITION_LABELS[inst.condition] ?? inst.condition}{inst.conditionNote ? ` · ${inst.conditionNote}` : ''}</td>
                  <td className="px-3 py-2 text-right">{inst.percent ? `${inst.percent}%` : '-'}</td>
                  <td className="px-3 py-2 text-right font-medium">
                    ฿{formatMoneyDisplay(inst.amount)}
                  </td>
                  <td className="px-3 py-2 flex items-center gap-2">
                    <DocStatusBadge status={inst.status} />
                    {inst.status === 'PENDING' && canOpenPrv && (
                      <Link
                        href={`/prv/new?poId=${po.id}&installment=${inst.seq}`}
                        className="rounded bg-amber-600 hover:bg-amber-700 text-white px-2 py-1 text-[11px] font-medium"
                      >
                        ขอเบิกงวดนี้ (PRV)
                      </Link>
                    )}
                    {inst.status === 'PENDING' &&
                      !viaPrv &&
                      !goodsPo &&
                      (po.status === 'APPROVED' || po.status === 'ORDERED') &&
                      can(actor, 'payable.request') && (
                        <form
                          action={async () => {
                            'use server';
                            await returnOnRefusal(`/po/${id}`, () => requestInstallmentAction(po.id, inst.id));
                          }}
                        >
                          <button
                            type="submit"
                            className="rounded bg-amber-600 hover:bg-amber-700 text-white px-2 py-1 text-[11px] font-medium"
                          >
                            ขอเบิกงวดนี้
                          </button>
                        </form>
                      )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {prvsForPo.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
          <h3 className="text-sm font-semibold text-slate-900">ใบขอเบิกเงิน (PRV) ของ PO นี้</h3>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2 text-left">เลขที่</th>
                  <th className="px-3 py-2 text-left">วันที่</th>
                  <th className="px-3 py-2 text-right">ขอเบิก (รวม VAT)</th>
                  <th className="px-3 py-2 text-right">จ่ายสุทธิ</th>
                  <th className="px-3 py-2 text-left">สถานะ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {prvsForPo.map((r) => (
                  <tr key={r.id}>
                    <td className="px-3 py-2">
                      <Link href={`/prv/${r.id}`} className="font-mono font-medium text-blue-700 hover:underline">
                        {r.prvNumber}
                      </Link>
                    </td>
                    <td className="px-3 py-2">{formatThaiDate(r.date)}</td>
                    <td className="px-3 py-2 text-right">฿{formatMoneyDisplay(D(r.totalAmount).plus(r.vatAmount).toFixed(2))}</td>
                    <td className="px-3 py-2 text-right font-medium">฿{formatMoneyDisplay(r.netAmount)}</td>
                    <td className="px-3 py-2">{prvStageLabel(r.status, r.payableStatus)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {pendingCloseShort && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 space-y-3 text-xs">
          <div>
            <strong className="text-amber-900">
              มีคำขอปิดยอดค้างรับ (โดย {pendingCloseShort.requesterName}):
            </strong>{' '}
            {pendingCloseShort.request.reason}
          </div>
          {can(actor, 'closeShort.approve') && (
            <div className="flex items-center gap-2">
              <form
                action={async () => {
                  'use server';
                  await returnOnRefusal(`/po/${id}`, () => approveCloseShortAction(po.id, pendingCloseShort.request.id));
                }}
              >
                <button
                  type="submit"
                  className="rounded-lg bg-emerald-600 text-white px-3 py-1.5 font-medium"
                >
                  อนุมัติปิดยอดค้างรับ
                </button>
              </form>
              <form
                action={async () => {
                  'use server';
                  await returnOnRefusal(`/po/${id}`, () => rejectCloseShortAction(
                    po.id,
                    pendingCloseShort.request.id,
                    'ไม่อนุมัติปิดยอด ให้ตามของต่อ',
                  ));
                }}
              >
                <button
                  type="submit"
                  className="rounded-lg border border-red-200 bg-white text-red-700 px-3 py-1.5 font-medium"
                >
                  ไม่อนุมัติ
                </button>
              </form>
            </div>
          )}
        </div>
      )}

      {po.status === 'ORDERED' &&
        !po.closedShort &&
        !pendingCloseShort &&
        hasSomeReceipt &&
        hasRemainingQty &&
        can(actor, 'po.manage') && (
          <form
            action={async (fd: FormData) => {
              'use server';
              await returnOnRefusal(`/po/${id}`, () => requestCloseShortAction(
                po.id,
                String(fd.get('closeShortReason') ?? ''),
              ));
            }}
            className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 text-xs"
          >
            <span className="font-medium text-slate-700">ขอปิดยอดค้างรับ:</span>
            <input
              type="text"
              name="closeShortReason"
              required
              placeholder="ระบุเหตุผล เช่น ร้านค้าส่งของได้ไม่ครบและขอยกเลิกส่วนที่เหลือ"
              className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5"
            />
            <button
              type="submit"
              className="rounded-lg bg-slate-800 text-white px-3 py-1.5 font-medium"
            >
              ส่งคำขอปิดยอดค้างรับ
            </button>
          </form>
        )}

      <div className="flex flex-wrap gap-2">
        {(po.status === 'DRAFT' ||
          po.status === 'REJECTED' ||
          (pendingPayload && !pendingPayload.submittedForApproval)) &&
          can(actor, 'po.manage') && (
            <form
              action={async () => {
                'use server';
                await returnOnRefusal(`/po/${id}`, () => submitPoAction(id));
              }}
            >
              <button
                type="submit"
                className="rounded-lg bg-blue-600 text-white px-4 py-2 text-xs font-medium"
              >
                {pendingPayload ? 'ใช้ฉบับแก้ไขนี้ (อัปเดตยอด PO)' : 'ส่งขออนุมัติ PO'}
              </button>
            </form>
          )}

        {goodsPo && poPayable && !can(actor, 'pv.manage') && (
          <span className="self-center text-xs text-slate-500">PO ค่าของ การเงินทำจ่ายที่เมนู PV ไม่ต้องเปิดใบขอเบิก (PRV)</span>
        )}

        {goodsPo && poPayable && can(actor, 'pv.manage') && (
          <Link
            href="/pv"
            className="rounded-lg bg-amber-600 hover:bg-amber-700 text-white px-4 py-2 text-xs font-medium"
          >
            ทำจ่ายที่เมนู PV
          </Link>
        )}

        {canOpenPrv && (
          <Link
            href={`/prv/new?poId=${po.id}`}
            className="rounded-lg bg-amber-600 hover:bg-amber-700 text-white px-4 py-2 text-xs font-medium"
          >
            {po.paymentType === 'PREPAID' ? 'ขอเบิกเงินล่วงหน้า (PRV)' : 'ขอเบิกเงิน (PRV)'}
          </Link>
        )}

        {po.paymentType === 'PREPAID' &&
          !viaPrv &&
                      !goodsPo &&
          (po.status === 'APPROVED' || po.status === 'ORDERED') &&
          can(actor, 'payable.request') && (
            <form
              action={async () => {
                'use server';
                await returnOnRefusal(`/po/${id}`, () => requestPrepaidAction(id));
              }}
            >
              <button
                type="submit"
                className="rounded-lg bg-amber-600 hover:bg-amber-700 text-white px-4 py-2 text-xs font-medium"
              >
                ขอเบิกเงินล่วงหน้า (Prepaid)
              </button>
            </form>
          )}

        {(po.status === 'APPROVED' || po.status === 'ORDERED') &&
          can(actor, 'invoice.manage') && (
            <Link
              href={`/invoices/new?poId=${po.id}`}
              className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 px-4 py-2 text-xs font-medium"
            >
              + บันทึกใบแจ้งหนี้ / ใบกำกับภาษี
            </Link>
          )}

        {po.status === 'APPROVED' && can(actor, 'po.manage') && (
          <form
            action={async () => {
              'use server';
              await returnOnRefusal(`/po/${id}`, () => markOrderedAction(id));
            }}
          >
            <button
              type="submit"
              className="rounded-lg bg-indigo-600 text-white px-4 py-2 text-xs font-medium"
            >
              บันทึกว่าสั่งของกับร้านแล้ว
            </button>
          </form>
        )}

        {po.status !== 'CANCELLED' &&
          po.status !== 'COMPLETED' &&
          can(actor, 'po.manage') && (
            <form
              action={async () => {
                'use server';
                await returnOnRefusal(`/po/${id}`, () => cancelPoAction(id, 'ยกเลิกโดยฝ่ายจัดซื้อ'));
              }}
            >
              <ConfirmSubmitButton
                message="ยืนยันยกเลิก PO นี้? ยกเลิกแล้วย้อนกลับไม่ได้"
                className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
              >
                ยกเลิก PO
              </ConfirmSubmitButton>
            </form>
          )}

        {deletion && (
          <PoDeleteButton
            id={po.id}
            number={po.number}
            vendorName={po.vendorName}
            approved={po.status === 'APPROVED' || po.status === 'ORDERED' || po.status === 'COMPLETED'}
            preview={deletion}
          />
        )}
      </div>

      {['APPROVED', 'ORDERED', 'COMPLETED'].includes(po.status) && (can(actor, 'po.manage') || docFollow?.sentAt) && (
        <section id="send-docs" className="rounded-xl border border-slate-200 bg-white p-4 print:hidden">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs font-semibold text-slate-600">เอกสาร PO ส่งให้แอดมินจัดซื้อ-บัญชี</h2>
            {docFollow?.collectedAt ? (
              <span className="rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-800">
                แอดมินรับเอกสารแล้ว {formatThaiDate(docFollow.collectedAt)}
              </span>
            ) : docFollow?.sentAt ? (
              <span className="rounded-full border border-blue-300 bg-blue-50 px-2 py-0.5 text-[11px] text-blue-800">
                ส่งแล้ว {formatThaiDate(docFollow.sentAt)} รอแอดมินรับ
              </span>
            ) : (
              <span className="rounded-full border border-yellow-300 bg-yellow-50 px-2 py-0.5 text-[11px] text-yellow-800">ยังไม่ได้ส่ง</span>
            )}
          </div>
          {docFollow?.sentAt && (
            <p className="pt-2 text-xs text-slate-600">
              ส่งโดย {docFollow.sentByName ?? '-'}
              {docFollow.sentNote && <> · {docFollow.sentNote}</>}
              {attachments.some((a) => a.folder === SENT_FOLDER) && <> · ไฟล์อยู่ในหัวข้อไฟล์แนบ โฟลเดอร์ “{SENT_FOLDER}”</>}
            </p>
          )}
          {can(actor, 'po.manage') && (
            <form action={sendPoDocsAction} className="mt-3 grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2">
              <input type="hidden" name="poId" value={po.id} />
              <label className="text-[11px] text-slate-600">
                แนบไฟล์ (ใบ PO ที่ผู้ขายเซ็น ใบเสนอราคา ฯลฯ)
                <input type="file" name="files" multiple accept="image/*,application/pdf" className="block w-full text-xs" />
              </label>
              <label className="text-[11px] text-slate-600">
                หมายเหตุถึงแอดมิน
                <input name="note" className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs" placeholder="เช่น ตัวจริงวางไว้ที่โต๊ะแล้ว" />
              </label>
              <div className="sm:col-span-2">
                <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700">
                  {docFollow?.sentAt ? 'ส่งเอกสารเพิ่มให้แอดมิน' : 'ส่งเอกสารให้แอดมิน'}
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {(vendorBills.length > 0 || canSeeVendorDocs(actor)) && ['APPROVED', 'ORDERED', 'COMPLETED'].includes(po.status) && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 print:hidden">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold text-slate-600">ใบแจ้งหนี้ / วางบิลจากซัพพลายเออร์</h2>
            {canSeeVendorDocs(actor) && (
              <Link href={`/vendor-docs?tab=po&q=${encodeURIComponent(po.number)}`} prefetch={false} className="text-xs text-blue-700 hover:underline">
                ไปหน้าติดตามเอกสาร
              </Link>
            )}
          </div>
          {vendorBills.length === 0 ? (
            <p className="pt-2 text-xs text-slate-500">ยังไม่มีบิลที่บันทึกไว้</p>
          ) : (
            <ul className="space-y-1 pt-2 text-xs text-slate-700">
              {vendorBills.map((b) => (
                <li key={b.id}>
                  {b.billNo || 'ไม่มีเลขที่'} · {formatThaiDate(b.billDate)} · ฿{formatMoneyDisplay(b.amount)} ·{' '}
                  <span className="text-slate-500">{BILL_STATUS_LABELS[b.status]}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="rounded-xl border border-slate-200 bg-white p-4 print:break-inside-avoid">
        <h2 className="text-xs font-semibold text-slate-600">การลงนาม</h2>
        <SignedRow signers={signers} className="pt-3" />
      </section>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <AttachmentsBox entityType="PO" entityId={po.id} items={attachments} />
        <CommentBox
          comments={comments}
          onAddComment={async (body) => {
            'use server';
            return messageOnRefusal(() => addPoCommentAction(id, body));
          }}
        />
        <ActivityFeed items={activities} />
      </div>
    </div>
  );
}

/** Where a claim from this PO stands, from asking to paid */
function prvStageLabel(status: string, payableStatus: string | null): string {
  if (payableStatus === 'PAID') return 'จ่ายแล้ว';
  if (payableStatus === 'IN_PV') return 'อยู่ในใบสำคัญจ่าย (PV)';
  const labels: Record<string, string> = {
    DRAFT: 'ร่าง',
    SUBMITTED: 'รอ PM ตรวจ',
    PM_VERIFIED: 'รอจัดซื้อตรวจ',
    PURCHASING_REVIEWED: 'รอเจ้าของอนุมัติ',
    APPROVED: 'อนุมัติแล้ว รอบัญชีทำ PV',
    PV_CREATED: 'ออก PV แล้ว',
    REJECTED: 'ไม่อนุมัติ',
  };
  return labels[status] ?? status;
}
