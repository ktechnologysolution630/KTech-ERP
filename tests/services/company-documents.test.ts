import { beforeEach, describe, expect, test } from 'vitest';
import { type Db } from '@/db/client';
import { storedFiles } from '@/db/schema';
import { DomainError } from '@/domain/errors';
import { DEFAULT_SITE_FORM, layoutSiteForm, roomLeft, SITE_FORM_GROUP_CODES } from '@/domain/site-material-form';
import { addCompanyDocument, deleteCompanyDocument, listCompanyDocuments, previewSiteForm, replaceCompanyDocument, saveSiteForm } from '@/server/services/company-documents';
import { seedBasics, type SeededBasics } from '../helpers/fixtures';
import { pdfText } from '../helpers/pdf-text';
import { createTestDb } from '../helpers/test-db';

const pdf = (body = 'x') => new File([`%PDF-1.7\n${body}`], 'form.pdf', { type: 'application/pdf' });

describe('company documents', () => {
  let db: Db;
  let f: SeededBasics;
  beforeEach(async () => {
    db = await createTestDb();
    f = await seedBasics(db);
  });

  test('starts with the site material request form as version 1', async () => {
    const docs = await listCompanyDocuments(db);
    expect(docs.map((d) => d.title)).toEqual(['ใบสั่งวัสดุหน้างาน']);
    expect(docs[0]!.versions).toMatchObject([{ version: 1, url: '/company-docs/ktech-material-request-form.pdf', uploaderName: null }]);
  });

  test('a new file is used in place of the old one, which stays in the history', async () => {
    const id = (await listCompanyDocuments(db))[0]!.id;
    expect(await replaceCompanyDocument(db, f.users.admin, id, { file: pdf(), note: ' เพิ่มรายการ ' })).toBe(2);
    expect(await replaceCompanyDocument(db, f.users.owner, id, { file: pdf() })).toBe(3);
    const [doc] = await listCompanyDocuments(db);
    expect(doc!.versions.map((v) => v.version)).toEqual([3, 2, 1]);
    expect(doc!.versions[1]).toMatchObject({ note: 'เพิ่มรายการ', uploaderName: f.users.admin.name });
    expect(doc!.versions[0]!.url).toMatch(/^\/api\/upload\?id=/);
  });

  test('other documents can be added and deleted with their files', async () => {
    const id = await addCompanyDocument(db, f.users.admin, { title: ' ใบลา ', file: pdf() });
    await replaceCompanyDocument(db, f.users.admin, id, { file: pdf('2') });
    expect((await listCompanyDocuments(db)).map((d) => d.title)).toEqual(['ใบสั่งวัสดุหน้างาน', 'ใบลา']);
    expect(await db.select().from(storedFiles)).toHaveLength(2);
    await deleteCompanyDocument(db, f.users.admin, id);
    expect(await listCompanyDocuments(db)).toHaveLength(1);
    expect(await db.select().from(storedFiles)).toHaveLength(0);
  });

  test('refuses other people, files that are not PDFs and a blank title', async () => {
    const id = (await listCompanyDocuments(db))[0]!.id;
    const fake = new File(['hello'], 'form.pdf', { type: 'application/pdf' });
    for (const u of [f.users.foreman, f.users.pm, f.users.finance]) {
      await expect(replaceCompanyDocument(db, u, id, { file: pdf() })).rejects.toThrow(DomainError);
      await expect(addCompanyDocument(db, u, { title: 'ก', file: pdf() })).rejects.toThrow(DomainError);
      await expect(deleteCompanyDocument(db, u, id)).rejects.toThrow(DomainError);
    }
    await expect(replaceCompanyDocument(db, f.users.admin, id, { file: fake })).rejects.toThrow('PDF');
    await expect(addCompanyDocument(db, f.users.admin, { title: ' ', file: pdf() })).rejects.toThrow('ชื่อเอกสาร');
    expect((await listCompanyDocuments(db))[0]!.versions).toHaveLength(1);
  });

  test('edited items make a new version of the form, and are what is edited next time', async () => {
    const before = (await listCompanyDocuments(db))[0]!;
    expect(before.siteForm).toEqual(DEFAULT_SITE_FORM);
    const edited = { ...DEFAULT_SITE_FORM, '90-07': [...DEFAULT_SITE_FORM['90-07']!, { name: ' ค้อนหงอน ', unit: 'อัน' }, { name: '', unit: '' }], '90-04': [] };
    expect(await saveSiteForm(db, f.users.owner, before.id, edited, 'เพิ่มค้อน')).toBe(2);
    const after = (await listCompanyDocuments(db))[0]!;
    expect(after.versions[0]).toMatchObject({ version: 2, note: 'เพิ่มค้อน', uploaderName: f.users.owner.name });
    expect(after.siteForm!['90-07']!.at(-1)).toEqual({ name: 'ค้อนหงอน', unit: 'อัน' });
    expect(after.currentIsUpload).toBe(false);
    const [file] = await db.select().from(storedFiles);
    const text = await pdfText(Buffer.from(file!.content));
    expect(text).toContain('ค้อนหงอน');
    expect(text).toContain('รถเข็นปูน');
    expect(text).not.toContain('กระดาษA4');
    // An upload on top keeps the items for the next edit, and says it is an upload
    await replaceCompanyDocument(db, f.users.admin, before.id, { file: pdf() });
    const uploaded = (await listCompanyDocuments(db))[0]!;
    expect(uploaded.currentIsUpload).toBe(true);
    expect(uploaded.siteForm!['90-07']!.at(-1)!.name).toBe('ค้อนหงอน');
  });

  test('refuses items the paper cannot hold, other people and other documents', async () => {
    const id = (await listCompanyDocuments(db))[0]!.id;
    const many = { ...DEFAULT_SITE_FORM, '90-07': Array.from({ length: 40 }, (_, i) => ({ name: `ของ ${i}`, unit: '' })) };
    await expect(saveSiteForm(db, f.users.admin, id, many)).rejects.toThrow('เกินหน้ากระดาษ');
    await expect(saveSiteForm(db, f.users.admin, id, { '90-07': [{ name: 'ก'.repeat(46), unit: '' }] })).rejects.toThrow('ยาวเกินช่อง');
    await expect(saveSiteForm(db, f.users.admin, id, { '90-07': [{ name: '', unit: 'อัน' }] })).rejects.toThrow('ยังไม่ได้ใส่ชื่อ');
    await expect(saveSiteForm(db, f.users.foreman, id, DEFAULT_SITE_FORM)).rejects.toThrow(DomainError);
    await expect(previewSiteForm(db, f.users.foreman, DEFAULT_SITE_FORM)).rejects.toThrow(DomainError);
    const other = await addCompanyDocument(db, f.users.admin, { title: 'ใบลา', file: pdf() });
    await expect(saveSiteForm(db, f.users.admin, other, DEFAULT_SITE_FORM)).rejects.toThrow('แก้รายการในเว็บไม่ได้');
  });

  test('a full page still prints on two sheets', async () => {
    const full = structuredClone(DEFAULT_SITE_FORM);
    while (roomLeft(full, 0) > 0) full['90-02']!.push({ name: 'ของ', unit: 'อัน' });
    while (roomLeft(full, 1) > 0) full['90-01']!.push({ name: 'ของ', unit: 'อัน' });
    for (const col of layoutSiteForm(full)) expect(col.rowHeight).toBeGreaterThanOrEqual(5.4);
    expect(layoutSiteForm(full).flatMap((c) => c.groups.map((g) => g.code))).toEqual(SITE_FORM_GROUP_CODES);
    const { PDFDocument } = await import('pdf-lib');
    for (const c of [full, DEFAULT_SITE_FORM]) expect((await PDFDocument.load(await previewSiteForm(db, f.users.admin, c))).getPageCount()).toBe(2);
  });
});
