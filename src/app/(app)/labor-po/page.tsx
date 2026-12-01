import Link from 'next/link';
import { HardHat } from 'lucide-react';
import { getDb } from '@/db/client';
import { formatMoneyDisplay } from '@/domain/money';
import { requireUser } from '@/server/auth/current-user';
import { listHiredWorkPos, type HiredWorkPo } from '@/server/services/po-pay-route';

const btn = 'inline-flex items-center rounded-lg px-2.5 py-1 text-[11px] font-semibold text-white';

/** PO ค่าแรงช่าง: hired-work POs of the person's projects, to receive the work and claim payment by PRV */
export default async function LaborPoPage() {
  const actor = await requireUser();
  const db = await getDb();
  const list = await listHiredWorkPos(db, actor);
  const byProject = new Map<string, { code: string; name: string; pos: HiredWorkPo[] }>();
  for (const p of list) {
    if (!byProject.has(p.projectId)) byProject.set(p.projectId, { code: p.projectCode, name: p.projectName, pos: [] });
    byProject.get(p.projectId)!.pos.push(p);
  }

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500 text-white">
          <HardHat className="h-5 w-5" />
        </span>
        <div>
          <h1 className="text-xl font-bold text-slate-900">รับ PO ค่าแรงช่าง</h1>
          <p className="text-xs text-slate-500">PO จ้างช่างของโครงการที่คุณอยู่ในทีม กดรับงานเมื่อช่างทำเสร็จ แล้วขอเบิกเงินผ่านใบขอเบิก (PRV)</p>
        </div>
      </div>

      {byProject.size === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
          ไม่มี PO ค่าแรงช่างที่รอรับงานหรือรอขอเบิก ถ้าคาดว่าควรมี ให้ตรวจว่าคุณอยู่ในแท็บ ทีมงาน ของโครงการนั้น
        </div>
      ) : (
        [...byProject.values()].map((g) => (
          <div key={g.code} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-100 bg-slate-50 px-4 py-2.5">
              <span className="text-sm font-semibold text-slate-900">{g.name}</span>
              <span className="ml-2 text-[11px] text-slate-500">{g.code}</span>
            </div>
            <div className="divide-y divide-slate-100">
              {g.pos.map((p) => (
                <div key={p.poId} className="px-4 py-3 space-y-2">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                    <Link href={`/po/${p.poId}`} className="font-mono font-semibold text-blue-600 hover:underline">{p.poNumber}</Link>
                    <span className="font-medium text-slate-800">{p.vendorName}</span>
                    <span className="text-slate-500">ยอด PO ฿{formatMoneyDisplay(p.gross)}</span>
                    <span className="text-slate-500">เบิกแล้ว ฿{formatMoneyDisplay(p.claimed)}</span>
                    <span className="font-semibold text-slate-900">คงเหลือเบิกได้ ฿{formatMoneyDisplay(p.remaining)}</span>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${p.workLeft ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'}`}>
                      {p.workLeft ? 'ยังรับงานไม่ครบ' : 'รับงานครบแล้ว'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {p.canReceive && (
                      <Link href={`/receive/${p.poId}`} className={`${btn} bg-blue-600 hover:bg-blue-700`}>
                        บันทึกรับงาน
                      </Link>
                    )}
                    {p.paymentType === 'INSTALLMENT'
                      ? p.pendingInstallments.map((i) => (
                          <Link key={i.seq} href={`/prv/new?poId=${p.poId}&installment=${i.seq}`} className={`${btn} bg-amber-600 hover:bg-amber-700`}>
                            ขอเบิกงวดที่ {i.seq}: {i.name} (฿{formatMoneyDisplay(i.amount)})
                          </Link>
                        ))
                      : Number(p.remaining) > 0 && (
                          <Link href={`/prv/new?poId=${p.poId}`} className={`${btn} bg-amber-600 hover:bg-amber-700`}>
                            {p.paymentType === 'PREPAID' ? 'ขอเบิกเงินล่วงหน้า (PRV)' : 'ขอเบิกเงิน (PRV)'}
                          </Link>
                        )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}
