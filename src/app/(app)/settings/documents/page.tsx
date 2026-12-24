import { COMPANY_DOCUMENTS } from '@/domain/company-documents';
import { requireUser } from '@/server/auth/current-user';
import { DocumentsClient } from './documents-client';

export const metadata = { title: 'อัปเดตเอกสาร' };

/** Blank paper documents. Everyone signed in may open and print them, since site staff fill them in. */
export default async function CompanyDocumentsPage() {
  await requireUser();
  return (
    <div className="max-w-4xl space-y-6">
      <h1 className="text-xl font-bold text-slate-900">อัปเดตเอกสาร</h1>
      <DocumentsClient documents={COMPANY_DOCUMENTS} />
    </div>
  );
}
