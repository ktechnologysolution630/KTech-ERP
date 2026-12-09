import { DeptStageBadge } from '@/components/dept-stage-badge';
import { arInvoiceStage } from '@/domain/dept-stage';
import { bangkokDateString } from '@/domain/thai';
import Link from 'next/link';
import { listArInvoices } from '@/server/services/ar';
import { can } from '@/server/policy';
import { BulkDeleteBar, BulkDeleteProvider, SelectAllBox, SelectBox } from '@/components/bulk-delete';
import { deleteArInvoicesAction } from '@/app/(app)/accounting/delete-actions';
import { baht, requireArUser } from '../ar-guard';

export default async function ArInvoicesPage() {
  const { actor, db } = await requireArUser();
  const rows = await listArInvoices(db, actor);
  // Owner and admin: a draft, or a voided invoice, can be removed for good
  const canDelete = can(actor, 'accounting.delete');
  const label = (r: (typeof rows)[number]) => r.number ?? `ร่าง ${r.customerName}`;

  const page = (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">ใบแจ้งหนี้ / ใบวางบิล (ลูกค้า)</h1>
          <p className="text-xs text-slate-500">เรียกเก็บเงินลูกค้าตามงวดงาน · วางบิลจากงวดงานรับได้ที่หน้าค่าแรง/งวดงาน</p>
        </div>
        <div className="flex items-center gap-2">
          {canDelete && <BulkDeleteBar />}
          <Link
            href="/ar/invoices/new"
            className="px-3 py-2 rounded-lg bg-brand text-white text-xs font-medium hover:bg-blue-700"
          >
            + สร้างใบแจ้งหนี้
          </Link>
        </div>
      </div>
      <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto shadow-xs">
        <table className="w-full text-xs min-w-[900px]">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              {canDelete && (
                <th className="w-8 px-3 py-2">
                  <SelectAllBox items={rows.map((r) => ({ id: r.id, label: label(r) }))} />
                </th>
              )}
              <th className="px-3 py-2 text-left">เลขที่</th>
              <th className="px-3 py-2 text-left">วันที่</th>
              <th className="px-3 py-2 text-left">ครบกำหนด</th>
              <th className="px-3 py-2 text-left">ลูกค้า</th>
              <th className="px-3 py-2 text-left">โครงการ</th>
              <th className="px-3 py-2 text-right">ยอดรวม</th>
              <th className="px-3 py-2 text-right">คงค้าง</th>
              <th className="px-3 py-2 text-left">สถานะ</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.length === 0 && (
              <tr>
                <td colSpan={canDelete ? 9 : 8} className="py-12 text-center text-slate-400">ไม่มีรายการ</td>
              </tr>
            )}
            {rows.map((r) => (
              <tr key={r.id} className="hover:bg-slate-50">
                {canDelete && (
                  <td className="px-3 py-2">
                    <SelectBox id={r.id} label={label(r)} />
                  </td>
                )}
                <td className="px-3 py-2">
                  <Link href={`/ar/invoices/${r.id}`} className="font-mono text-brand hover:underline">
                    {r.number ?? '(ร่าง)'}
                  </Link>
                </td>
                <td className="px-3 py-2 font-mono">{r.docDate}</td>
                <td className="px-3 py-2 font-mono">{r.dueDate}</td>
                <td className="px-3 py-2">{r.customerName}</td>
                <td className="px-3 py-2">{r.projectName ?? '-'}</td>
                <td className="px-3 py-2 text-right font-mono">{baht(r.gross)}</td>
                <td className="px-3 py-2 text-right font-mono font-semibold">{baht(r.balance)}</td>
                <td className="px-3 py-2"><DeptStageBadge stage={arInvoiceStage(r.status, r.dueDate, bangkokDateString())} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );

  if (!canDelete) return page;
  return (
    <BulkDeleteProvider
      action={deleteArInvoicesAction}
      noun="ใบแจ้งหนี้"
      hint="ลบได้เฉพาะใบร่าง และใบที่ยกเลิกแล้ว (ใบเสร็จและใบลดหนี้ที่ยกเลิกแล้วของใบนั้นจะถูกลบด้วย) ใบที่ยังใช้งานต้องยกเลิกก่อน"
    >
      {page}
    </BulkDeleteProvider>
  );
}
