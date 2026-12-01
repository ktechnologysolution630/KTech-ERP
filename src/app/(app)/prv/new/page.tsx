import Link from 'next/link';
import { getDb } from '@/db/client';
import { requireUser } from '@/server/auth/current-user';
import { can } from '@/server/policy';
import { listProjectOptions, listVendorOptions } from '@/server/services/lookups';
import { GOODS_PO_ON_PV, getPrvPoPrefill } from '@/server/services/prv';
import { isGoodsPo } from '@/server/services/po-pay-route';
import { PrvFormClient } from './prv-form-client';

export default async function NewPrvPage({
  searchParams,
}: {
  searchParams: Promise<{ projectId?: string; poId?: string; installment?: string }>;
}) {
  const [actor, sp] = await Promise.all([requireUser(), searchParams]);
  const db = await getDb();
  const installment = Number(sp.installment);
  const [allProjects, allVendors, prefill] = await Promise.all([
    listProjectOptions(db),
    listVendorOptions(db),
    sp.poId ? getPrvPoPrefill(db, actor, sp.poId, Number.isInteger(installment) && installment > 0 ? installment : undefined) : null,
  ]);
  const goodsPo = sp.poId && prefill ? await isGoodsPo(db, prefill.poId) : false;
  if (sp.poId && (!prefill || goodsPo)) {
    return (
      <div className="max-w-4xl mx-auto space-y-4">
        <Link href={`/po/${encodeURIComponent(sp.poId)}`} className="text-xs font-semibold text-slate-600 hover:text-slate-900">
          ← กลับไปหน้า PO
        </Link>
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">
          {goodsPo ? GOODS_PO_ON_PV : 'เปิดใบขอเบิกจาก PO นี้ไม่ได้ PO ต้องผูกกับโครงการ และคุณต้องมีสิทธิ์เปิดใบขอเบิกในโครงการนั้น'}
        </div>
      </div>
    );
  }
  const projects = allProjects.filter((p) => can(actor, 'prv.create', { projectId: p.id }));
  return (
    <PrvFormClient
      initialProjectId={projects.some((p) => p.id === sp.projectId) ? sp.projectId : undefined}
      projects={projects}
      vendors={allVendors.sort((a, b) => a.name.localeCompare(b.name, 'th'))}
      prefill={prefill ?? undefined}
    />
  );
}
