import { renderToBuffer } from '@react-pdf/renderer';
import { asc, desc, eq, max } from 'drizzle-orm';
import type React from 'react';
import { z } from 'zod';
import { type Db } from '@/db/client';
import { companyDocuments, companyDocumentVersions, users, type SessionUser } from '@/db/schema';
import { DomainError } from '@/domain/errors';
import {
  COLUMN_NAMES,
  DEFAULT_SITE_FORM,
  groupName,
  MAX_ITEM_NAME,
  MAX_ITEM_UNIT,
  roomLeft,
  SITE_FORM_COLUMNS,
  SITE_FORM_GROUP_CODES,
  type SiteFormContent,
} from '@/domain/site-material-form';
import { ensureFontsRegistered } from '@/pdf/layout';
import { SiteItemListPdf, SiteOrderFormPdf } from '@/pdf/site-material-form';
import { can } from '@/server/policy';
import { logActivity } from './activity';
import { removeStoredFile, storeFile } from './attachments';
import { getFormTemplates } from './form-templates';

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
  /** The items to edit in the app, for ลิสต์รายการและรหัสกลุ่ม; null for other documents */
  siteForm: SiteFormContent | null;
  /** The version in use is an uploaded file, so saving edited items replaces it with the system's own form */
  currentIsUpload: boolean;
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
        uploadedBy: companyDocumentVersions.uploadedBy,
        content: companyDocumentVersions.content,
      })
      .from(companyDocumentVersions)
      .leftJoin(users, eq(users.id, companyDocumentVersions.uploadedBy))
      .orderBy(desc(companyDocumentVersions.version)),
  ]);
  return docs.map(({ id, title, description, template }) => {
    const own = versions.filter((v) => v.documentId === id);
    return {
      id,
      title,
      description,
      siteForm: template === 'SITE_ITEM_LIST' ? (own.find((v) => v.content)?.content ?? DEFAULT_SITE_FORM) : null,
      currentIsUpload: !!own[0]?.uploadedBy && !own[0].content,
      versions: own.map((v) => ({ id: v.id, version: v.version, url: v.url, note: v.note, uploaderName: v.uploaderName, createdAt: v.createdAt })),
    };
  });
}

const siteFormInput = z.record(z.array(z.object({ name: z.string(), unit: z.string() })).max(200));

/** Tidies the edited items: known groups only, rows without a name dropped. Refuses what the page cannot hold. */
function parseSiteForm(input: unknown): SiteFormContent {
  const parsed = siteFormInput.safeParse(input);
  if (!parsed.success) throw new DomainError('VALIDATION', 'รายการไม่ถูกต้อง', 400);
  const content: SiteFormContent = {};
  for (const code of SITE_FORM_GROUP_CODES) {
    const items = (parsed.data[code] ?? []).map((i) => ({ name: i.name.trim().replace(/\s+/g, ' '), unit: i.unit.trim() }));
    if (items.some((i) => !i.name && i.unit)) throw new DomainError('VALIDATION', `กลุ่ม ${groupName(code)} มีหน่วยที่ยังไม่ได้ใส่ชื่อรายการ`, 400);
    content[code] = items.filter((i) => i.name);
    const long = content[code].find((i) => i.name.length > MAX_ITEM_NAME || i.unit.length > MAX_ITEM_UNIT);
    if (long) {
      throw new DomainError('VALIDATION', `"${long.name.slice(0, 30)}" ยาวเกินช่อง (ชื่อไม่เกิน ${MAX_ITEM_NAME} หน่วยไม่เกิน ${MAX_ITEM_UNIT} ตัวอักษร)`, 400);
    }
  }
  SITE_FORM_COLUMNS.forEach((_, c) => {
    const room = roomLeft(content, c);
    if (room < 0) throw new DomainError('VALIDATION', `คอลัมน์${COLUMN_NAMES[c]}มีรายการเกินหน้ากระดาษ ${-room} รายการ`, 400);
  });
  return content;
}

async function drawItemList(db: Db, content: SiteFormContent): Promise<Buffer> {
  ensureFontsRegistered();
  const { header } = await getFormTemplates(db);
  return renderToBuffer(SiteItemListPdf({ content, companyName: header.companyNameEn }) as unknown as React.ReactElement<never>);
}

/** The PDF of a version that came with the system: its url leads here, as no file is stored for it */
export async function drawBuiltInVersion(db: Db, versionId: string): Promise<Buffer> {
  const [version] = z.string().uuid().safeParse(versionId).success
    ? await db
        .select({ template: companyDocuments.template, content: companyDocumentVersions.content })
        .from(companyDocumentVersions)
        .innerJoin(companyDocuments, eq(companyDocuments.id, companyDocumentVersions.documentId))
        .where(eq(companyDocumentVersions.id, versionId))
    : [];
  if (version?.template === 'SITE_ITEM_LIST') return drawItemList(db, version.content ?? DEFAULT_SITE_FORM);
  if (version?.template === 'SITE_ORDER_FORM') {
    ensureFontsRegistered();
    const { header } = await getFormTemplates(db);
    return renderToBuffer(SiteOrderFormPdf({ companyName: header.companyNameEn }) as unknown as React.ReactElement<never>);
  }
  throw new DomainError('NOT_FOUND', 'ไม่พบเอกสารนี้', 404);
}

/** The PDF the edited items would make, without saving it */
export async function previewSiteForm(db: Db, actor: SessionUser, input: unknown): Promise<Buffer> {
  assertManager(actor);
  return drawItemList(db, parseSiteForm(input));
}

/** Draws the list from the edited items and puts it in use as a new version */
export async function saveSiteForm(db: Db, actor: SessionUser, id: string, input: unknown, note?: string): Promise<number> {
  assertManager(actor);
  const [doc] = await db.select({ template: companyDocuments.template }).from(companyDocuments).where(eq(companyDocuments.id, id));
  if (!doc) throw new DomainError('NOT_FOUND', 'ไม่พบเอกสารนี้', 404);
  if (doc.template !== 'SITE_ITEM_LIST') throw new DomainError('VALIDATION', 'เอกสารนี้แก้รายการในเว็บไม่ได้ ให้อัปโหลดไฟล์ใหม่แทน', 400);
  const content = parseSiteForm(input);
  const pdf = await drawItemList(db, content);
  const file = new File([new Uint8Array(pdf)], 'site-item-list.pdf', { type: 'application/pdf' });
  return replaceCompanyDocument(db, actor, id, { file, note, content });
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
  input: { file: File; note?: string; content?: SiteFormContent },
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
      content: input.content ?? null,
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
