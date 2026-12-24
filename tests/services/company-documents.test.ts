import { beforeEach, describe, expect, test } from 'vitest';
import { type Db } from '@/db/client';
import { storedFiles } from '@/db/schema';
import { DomainError } from '@/domain/errors';
import { DEFAULT_SITE_FORM, itemHeight, roomLeft, SITE_FORM_COLUMNS } from '@/domain/site-material-form';
import { addCompanyDocument, deleteCompanyDocument, drawBuiltInVersion, listCompanyDocuments, previewSiteForm, replaceCompanyDocument, saveSiteForm } from '@/server/services/company-documents';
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

  const LIST = 'ลิสต์รายการและรหัสกลุ่ม';
  const itemList = async () => (await listCompanyDocuments(db)).find((d) => d.title === LIST)!;
  const pages = async (file: Buffer) => (await (await import('pdf-lib')).PDFDocument.load(file)).getPageCount();

  test('starts with the one-page site form, its first version in the history, and the item list', async () => {
    const [form, list, ...rest] = await listCompanyDocuments(db);
    expect(rest).toEqual([]);
    expect(form).toMatchObject({ title: 'ใบสั่งวัสดุหน้างาน', siteForm: null });
    expect(form!.versions.map((v) => v.version)).toEqual([2, 1]);
    expect(form!.versions[1]!.url).toBe('/company-docs/ktech-material-request-form.pdf');
    expect(list).toMatchObject({ title: LIST, siteForm: DEFAULT_SITE_FORM, currentIsUpload: false });

    const draw = (url: string) => drawBuiltInVersion(db, url.split('/').at(-1)!);
    const formPdf = await draw(form!.versions[0]!.url);
    expect(await pages(formPdf)).toBe(1);
    expect(await pdfText(formPdf)).not.toContain('10-01');
    const listPdf = await draw(list!.versions[0]!.url);
    expect(await pages(listPdf)).toBe(1);
    const text = await pdfText(listPdf);
    for (const s of ['10-01', '50-06', '60-01', '80-04', '90-08', 'รถเข็นปูน']) expect(text).toContain(s);
    await expect(drawBuiltInVersion(db, 'nope')).rejects.toThrow('ไม่พบเอกสาร');
  });

  test('a new file is used in place of the old one, which stays in the history', async () => {
    const id = (await listCompanyDocuments(db))[0]!.id;
    expect(await replaceCompanyDocument(db, f.users.admin, id, { file: pdf(), note: ' เพิ่มรายการ ' })).toBe(3);
    expect(await replaceCompanyDocument(db, f.users.owner, id, { file: pdf() })).toBe(4);
    const [doc] = await listCompanyDocuments(db);
    expect(doc!.versions.map((v) => v.version)).toEqual([4, 3, 2, 1]);
    expect(doc!.versions[1]).toMatchObject({ note: 'เพิ่มรายการ', uploaderName: f.users.admin.name });
    expect(doc!.versions[0]!.url).toMatch(/^\/api\/upload\?id=/);
  });

  test('other documents can be added and deleted with their files', async () => {
    const id = await addCompanyDocument(db, f.users.admin, { title: ' ใบลา ', file: pdf() });
    await replaceCompanyDocument(db, f.users.admin, id, { file: pdf('2') });
    expect((await listCompanyDocuments(db)).map((d) => d.title)).toEqual(['ใบสั่งวัสดุหน้างาน', LIST, 'ใบลา']);
    expect(await db.select().from(storedFiles)).toHaveLength(2);
    await deleteCompanyDocument(db, f.users.admin, id);
    expect(await listCompanyDocuments(db)).toHaveLength(2);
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
    expect((await listCompanyDocuments(db))[0]!.versions).toHaveLength(2);
  });

  test('edited items make a new version of the list, and are what is edited next time', async () => {
    const before = await itemList();
    expect(before.siteForm).toEqual(DEFAULT_SITE_FORM);
    const edited = { ...DEFAULT_SITE_FORM, '90-07': [...DEFAULT_SITE_FORM['90-07']!, { name: ' ค้อนหงอน ', unit: 'อัน' }, { name: '', unit: '' }], '90-04': [] };
    expect(await saveSiteForm(db, f.users.owner, before.id, edited, 'เพิ่มค้อน')).toBe(2);
    const after = await itemList();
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
    const uploaded = await itemList();
    expect(uploaded.currentIsUpload).toBe(true);
    expect(uploaded.siteForm!['90-07']!.at(-1)!.name).toBe('ค้อนหงอน');
  });

  test('refuses items the paper cannot hold, other people and other documents', async () => {
    const id = (await itemList()).id;
    const many = { ...DEFAULT_SITE_FORM, '90-07': Array.from({ length: 40 }, (_, i) => ({ name: `ของ ${i}`, unit: '' })) };
    await expect(saveSiteForm(db, f.users.admin, id, many)).rejects.toThrow('เกินหน้ากระดาษ');
    await expect(saveSiteForm(db, f.users.admin, id, { '90-07': [{ name: 'ก'.repeat(46), unit: '' }] })).rejects.toThrow('ยาวเกินช่อง');
    await expect(saveSiteForm(db, f.users.admin, id, { '90-07': [{ name: '', unit: 'อัน' }] })).rejects.toThrow('ยังไม่ได้ใส่ชื่อ');
    await expect(saveSiteForm(db, f.users.foreman, id, DEFAULT_SITE_FORM)).rejects.toThrow(DomainError);
    await expect(previewSiteForm(db, f.users.foreman, DEFAULT_SITE_FORM)).rejects.toThrow(DomainError);
    const other = await addCompanyDocument(db, f.users.admin, { title: 'ใบลา', file: pdf() });
    await expect(saveSiteForm(db, f.users.admin, other, DEFAULT_SITE_FORM)).rejects.toThrow('แก้รายการในเว็บไม่ได้');
  });

  test('a full list still prints on one sheet', async () => {
    const full = structuredClone(DEFAULT_SITE_FORM);
    const long = { name: 'ก'.repeat(45), unit: 'ม้วนใหญ่' };
    SITE_FORM_COLUMNS.forEach((codes, c) => {
      while (roomLeft(full, c) > 0) full[codes[0]!]!.push(long);
      expect(itemHeight(full, c)).toBeGreaterThanOrEqual(3.7);
    });
    expect(await pages(await previewSiteForm(db, f.users.admin, full))).toBe(1);
  });
});
