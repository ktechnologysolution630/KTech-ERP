import { DeptStageBadge } from '@/components/dept-stage-badge';
import { pettyCashClaimStage } from '@/domain/dept-stage';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getDb } from '@/db/client';
import { EXPENSE_EVIDENCE_LABELS } from '@/domain/advance';
import { DomainError } from '@/domain/errors';
import { PETTY_CASH_CLAIM_STATUS_LABELS, PETTY_CASH_FUND_STATUS_LABELS, PETTY_CASH_PAY_METHOD_LABELS } from '@/domain/petty-cash';
import { requireUser } from '@/server/auth/current-user';
import { listUsableSubstitutes } from '@/server/services/advances';
import { listAttachments } from '@/server/services/attachments';
import { listProjects } from '@/server/services/master';
import { getPettyCashFund } from '@/server/services/petty-cash';
import { AttachmentsBox } from '@/components/attachments';
import { ClaimButtons, CloseFundForm, RemoveVoucherButton, RequestClaimButton, VoucherForm } from './fund-actions';

const baht = (n: number) => n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default async function PettyCashFundPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireUser();
  const db = await getDb();
  let fund: Awaited<ReturnType<typeof getPettyCashFund>>;
  try {
    fund = await getPettyCashFund(db, actor, id);
  } catch (err) {
    if (err instanceof DomainError && err.status === 404) notFound();
    throw err;
  }
  const [substitutes, projects, attachments] = await Promise.all([
    fund.canRecord ? listUsableSubstitutes(db, actor) : Promise.resolve([]),
    fund.canRecord ? listProjects(db, actor) : Promise.resolve([]),
    listAttachments(db, 'PETTY_CASH', id),
  ]);
  const unclaimed = fund.vouchers.filter((v) => !v.claimNumber);
  const unclaimedTotal = unclaimed.reduce((s, v) => s + v.amount, 0);

  return (
    <div className="space-y-4 text-xs">
      <Link href="/petty-cash" className="text-slate-500 hover:text-slate-800">
        ← เงินสดย่อยทั้งหมด
      </Link>

      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">{fund.name}</h1>
            <p className="text-slate-600">
              <span className="font-mono">{fund.number}</span> · ผู้ถือเงิน {fund.custodianName} · {fund.projectName ?? 'สำนักงาน'} · ตั้งวงเงินวันที่ {fund.openedOn}
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-lg bg-slate-100 font-semibold">{PETTY_CASH_FUND_STATUS_LABELS[fund.status]}</span>
        </div>
        <dl className="grid grid-cols-3 gap-2">
          {[
            ['วงเงิน', fund.amount],
            ['จ่ายแล้ว รอเบิกชดเชย', fund.unreimbursed],
            ['เงินสดคงเหลือ', fund.onHand],
          ].map(([k, v]) => (
            <div key={k as string} className="rounded-lg bg-slate-50 p-2">
              <dt className="text-slate-500">{k}</dt>
              <dd className="font-mono font-semibold text-sm">{baht(v as number)}</dd>
            </div>
          ))}
        </dl>
      </div>

      {fund.canRecord && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <VoucherForm
            fundId={fund.id}
            onHand={fund.onHand}
            defaultProjectId={fund.projectId ?? ''}
            projects={projects.map((p) => ({ id: p.id, label: `${p.code} - ${p.name}` }))}
            substitutes={substitutes}
          />
          <section className="bg-white rounded-xl border border-slate-200 p-4 space-y-2">
            <h2 className="font-bold text-sm">ขอเบิกชดเชย</h2>
            <p className="text-slate-600">
              รายการที่ยังไม่ได้เบิก {unclaimed.length} รายการ รวม <span className="font-mono font-semibold">{baht(unclaimedTotal)}</span> บาท
            </p>
            <p className="text-slate-500">กดปุ่มด้านล่างเพื่อรวมทุกรายการที่ยังไม่ได้เบิกเป็นใบเบิกชดเชย 1 ใบ ส่งให้ผู้บริหารอนุมัติ แล้วฝ่ายการเงินจะจ่ายคืนให้ครบวงเงิน</p>
            <RequestClaimButton fundId={fund.id} disabled={unclaimed.length === 0} />
          </section>
        </div>
      )}

      <section className="bg-white rounded-xl border border-slate-200 p-4 space-y-2">
        <h2 className="font-bold text-sm">ใบเบิกชดเชย</h2>
        {fund.claims.length === 0 && <p className="text-slate-400">ยังไม่มีใบเบิกชดเชย</p>}
        {fund.claims.map((c) => (
          <div key={c.id} id={`claim-${c.id}`} className="flex flex-wrap items-center gap-2 border-b border-slate-50 py-2 scroll-mt-20">
            <span className="font-mono font-semibold">{c.number}</span>
            <span className="text-slate-500">{c.requestDate} · {c.requestedByName}</span>
            <DeptStageBadge stage={pettyCashClaimStage(c.status)} />
            {c.paidOn && (
              <span className="text-slate-500">
                จ่ายคืน {c.paidOn} ({c.payMethod ? PETTY_CASH_PAY_METHOD_LABELS[c.payMethod] : ''})
              </span>
            )}
            {c.decisionNote && <span className="text-red-600">หมายเหตุ: {c.decisionNote}</span>}
            <span className="ml-auto font-mono">{baht(c.total)}</span>
            <ClaimButtons
              claimId={c.id}
              status={c.status}
              canDecide={fund.permissions.approve && c.requestedBy !== actor.id}
              canPay={fund.permissions.pay}
              canCancel={c.requestedBy === actor.id || fund.permissions.manage}
            />
          </div>
        ))}
      </section>

      <section className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
        <h2 className="font-bold text-sm px-4 pt-4 pb-2">รายการจ่ายเงินสดย่อย</h2>
        <table className="w-full min-w-[820px]">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="px-3 py-2 text-left">เลขที่ / วันที่</th>
              <th className="px-3 py-2 text-left">รายการ</th>
              <th className="px-3 py-2 text-left">จ่ายให้</th>
              <th className="px-3 py-2 text-left">หลักฐาน</th>
              <th className="px-3 py-2 text-right">VAT</th>
              <th className="px-3 py-2 text-right">จำนวนเงิน</th>
              <th className="px-3 py-2 text-left">เบิกชดเชย</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {fund.vouchers.length === 0 && (
              <tr>
                <td colSpan={8} className="py-8 text-center text-slate-400">ยังไม่มีรายการจ่าย</td>
              </tr>
            )}
            {fund.vouchers.map((v) => (
              <tr key={v.id}>
                <td className="px-3 py-2">
                  <div className="font-mono">{v.number}</div>
                  <div className="text-slate-400">{v.spentOn}</div>
                </td>
                <td className="px-3 py-2">
                  {v.description}
                  {v.projectName && v.projectName !== fund.projectName && <div className="text-slate-400">{v.projectName}</div>}
                </td>
                <td className="px-3 py-2">{v.paidTo || '-'}</td>
                <td className="px-3 py-2 text-slate-600">
                  {EXPENSE_EVIDENCE_LABELS[v.evidence]}
                  {v.substituteNumber && ` ${v.substituteNumber}`}
                  {v.reference && ` · ${v.reference}`}
                </td>
                <td className="px-3 py-2 text-right font-mono">{v.vat ? baht(v.vat) : '-'}</td>
                <td className="px-3 py-2 text-right font-mono">{baht(v.amount)}</td>
                <td className="px-3 py-2">
                  {v.claimNumber ? (
                    <span>
                      {v.claimNumber} · {v.claimStatus ? PETTY_CASH_CLAIM_STATUS_LABELS[v.claimStatus] : ''}
                    </span>
                  ) : (
                    <span className="text-amber-700">ยังไม่เบิก</span>
                  )}
                </td>
                <td className="px-3 py-2 text-right">{fund.canRecord && !v.claimNumber && <RemoveVoucherButton voucherId={v.id} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <AttachmentsBox entityType="PETTY_CASH" entityId={fund.id} items={attachments} />

      {fund.permissions.manage && fund.status === 'ACTIVE' && <CloseFundForm fundId={fund.id} canClose={fund.canClose} amount={fund.amount} />}
    </div>
  );
}
