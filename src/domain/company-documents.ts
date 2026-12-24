/**
 * Paper documents the company prints blank and fills in by hand (/settings/documents).
 * Not the forms the system prints from its own data: those are in form-templates.ts.
 */
export interface CompanyDocument {
  key: string;
  title: string;
  /** Who fills it in and what happens to it next */
  description: string;
  /** The current version, opened by every signed-in user */
  url: string;
  /** The name the file is saved under when downloaded */
  fileName: string;
}

export const COMPANY_DOCUMENTS: CompanyDocument[] = [
  {
    key: 'site-material-request',
    title: 'ใบสั่งวัสดุหน้างาน',
    description: 'โฟร์แมนเขียนสั่งของที่หน้างาน แล้วแอดมินนำไปคีย์เป็น PR (A4 หน้า-หลัง)',
    url: '/company-docs/ktech-material-request-form.pdf',
    fileName: 'ใบสั่งวัสดุหน้างาน.pdf',
  },
];
