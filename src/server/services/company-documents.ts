import { asc, desc, eq, max } from 'drizzle-orm';
import { type Db } from '@/db/client';
import { companyDocuments, companyDocumentVersions, users, type SessionUser } from '@/db/schema';
import { DomainError } from '@/domain/errors';
import { can } from '@/server/policy';
import { logActivity } from './activity';
import { removeStoredFile, storeFile } from './attachments';

export interface CompanyDocumentVersion {
  id: string;
  version: number;
  url: string;
  note: string;
  /** Null for the version that came with the system */
  uploaderName: string | null;
  createdAt: Date;
}

export interface CompanyDocument {
  id: string;
  title: string;
  description: string;
  /** Newest first; the first one is in use */
  versions: CompanyDocumentVersion[];
}

const MAX_TITLE = 100;
const MAX_TEXT = 300;

function assertManager(actor: SessionUser) {
  if (!can(actor, 'settings.manage')) {
    throw new DomainError('FORBIDDEN', 'อัปเดตเอกสารได้เฉพาะผู้ดูแลระบบหรือเจ้าของ', 403);
  }
}

/** Reads the file itself: the type a browser reports only follows the file's extension */
async function assertPdf(file: File) {
  const head = Buffer.from(await file.slice(0, 1024).arrayBuffer()).toString('latin1');
  if (!head.includes('%PDF-')) throw new DomainError('INVALID_FILE', 'ใช้ได้เฉพาะไฟล์ PDF', 400);
}

export async function listCompanyDocuments(db: Db): Promise<CompanyDocument[]> {
  const [docs, versions] = await Promise.all([
    db.select().from(companyDocuments).orderBy(asc(companyDocuments.createdAt), asc(companyDocuments.title)),
    db
      .select({
        id: companyDocumentVersions.id,
        documentId: companyDocumentVersions.documentId,
        version: companyDocumentVersions.version,
        url: companyDocumentVersions.url,
        note: companyDocumentVersions.note,
        uploaderName: users.name,
        createdAt: companyDocumentVersions.createdAt,
      })
      .from(companyDocumentVersions)
      .leftJoin(users, eq(users.id, companyDocumentVersions.uploadedBy))
      .orderBy(desc(companyDocumentVersions.version)),
  ]);
  return docs.map(({ id, title, description }) => ({
    id,
    title,
    description,
    versions: versions.filter((v) => v.documentId === id).map((v) => ({ id: v.id, version: v.version, url: v.url, note: v.note, uploaderName: v.uploaderName, createdAt: v.createdAt })),
  }));
}

export async function addCompanyDocument(
  db: Db,
  actor: SessionUser,
  input: { title: string; description?: string; file: File },
): Promise<string> {
  assertManager(actor);
  const title = input.title.trim();
  if (!title) throw new DomainError('VALIDATION', 'กรุณาใส่ชื่อเอกสาร', 400);
  if (title.length > MAX_TITLE) throw new DomainError('VALIDATION', `ชื่อเอกสารยาวเกิน ${MAX_TITLE} ตัวอักษร`, 400);
  await assertPdf(input.file);
  return db.transaction(async (tx) => {
    const [doc] = await tx
      .insert(companyDocuments)
      .values({ title, description: (input.description ?? '').trim().slice(0, MAX_TEXT) })
      .returning();
    const stored = await storeFile(tx as Db, input.file);
    await tx.insert(companyDocumentVersions).values({ documentId: doc.id, version: 1, url: stored.url, uploadedBy: actor.id });
    await logActivity(tx as Db, { entityType: 'COMPANY_DOC', entityId: doc.id, action: 'company_doc.add', userId: actor.id, note: title });
    return doc.id;
  });
}

/** Puts a new PDF in use in place of the current one, which stays in the history */
export async function replaceCompanyDocument(
  db: Db,
  actor: SessionUser,
  id: string,
  input: { file: File; note?: string },
): Promise<number> {
  assertManager(actor);
  await assertPdf(input.file);
  return db.transaction(async (tx) => {
    // Locked so two uploads at once get two version numbers
    const [doc] = await tx.select().from(companyDocuments).where(eq(companyDocuments.id, id)).for('update');
    if (!doc) throw new DomainError('NOT_FOUND', 'ไม่พบเอกสารนี้', 404);
    const [{ last }] = await tx
      .select({ last: max(companyDocumentVersions.version) })
      .from(companyDocumentVersions)
      .where(eq(companyDocumentVersions.documentId, id));
    const version = (last ?? 0) + 1;
    const stored = await storeFile(tx as Db, input.file);
    await tx.insert(companyDocumentVersions).values({
      documentId: id,
      version,
      url: stored.url,
      note: (input.note ?? '').trim().slice(0, MAX_TEXT),
      uploadedBy: actor.id,
    });
    await logActivity(tx as Db, {
      entityType: 'COMPANY_DOC',
      entityId: id,
      action: 'company_doc.replace',
      userId: actor.id,
      note: `${doc.title} ฉบับที่ ${version}`,
    });
    return version;
  });
}

/** Removes a document with every version it has had */
export async function deleteCompanyDocument(db: Db, actor: SessionUser, id: string): Promise<void> {
  assertManager(actor);
  await db.transaction(async (tx) => {
    const files = await tx
      .select({ url: companyDocumentVersions.url })
      .from(companyDocumentVersions)
      .where(eq(companyDocumentVersions.documentId, id));
    const [doc] = await tx.delete(companyDocuments).where(eq(companyDocuments.id, id)).returning();
    if (!doc) throw new DomainError('NOT_FOUND', 'ไม่พบเอกสารนี้', 404);
    for (const f of files) await removeStoredFile(tx as Db, f.url);
    await logActivity(tx as Db, { entityType: 'COMPANY_DOC', entityId: id, action: 'company_doc.delete', userId: actor.id, note: doc.title });
  });
}
