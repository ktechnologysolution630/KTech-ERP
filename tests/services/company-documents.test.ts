import { beforeEach, describe, expect, test } from 'vitest';
import { type Db } from '@/db/client';
import { storedFiles } from '@/db/schema';
import { DomainError } from '@/domain/errors';
import { addCompanyDocument, deleteCompanyDocument, listCompanyDocuments, replaceCompanyDocument } from '@/server/services/company-documents';
import { seedBasics, type SeededBasics } from '../helpers/fixtures';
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
});
