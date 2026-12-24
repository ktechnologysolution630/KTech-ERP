import { getDb } from '@/db/client';
import { formatThaiDate } from '@/domain/thai';
import { requireUser } from '@/server/auth/current-user';
import { can } from '@/server/policy';
import { listCompanyDocuments } from '@/server/services/company-documents';
import { DocumentsClient } from './documents-client';

export const metadata = { title: 'อัปเดตเอกสาร' };

/** Blank paper documents. Everyone signed in may open and print them, since site staff fill them in. */
export default async function CompanyDocumentsPage() {
  const actor = await requireUser();
  const documents = await listCompanyDocuments(await getDb());
  return (
    <div className="max-w-4xl space-y-6">
      <h1 className="text-xl font-bold text-slate-900">อัปเดตเอกสาร</h1>
      <DocumentsClient
        canManage={can(actor, 'settings.manage')}
        documents={documents.map((d) => ({
          ...d,
          versions: d.versions.map(({ createdAt, ...v }) => ({ ...v, date: formatThaiDate(createdAt) })),
        }))}
      />
    </div>
  );
}
