'use server';

import { revalidatePath } from 'next/cache';
import { getDb } from '@/db/client';
import { DomainError } from '@/domain/errors';
import type { SiteFormContent } from '@/domain/site-material-form';
import { messageOnRefusal } from '@/lib/action-outcome';
import { requireWriter } from '@/server/auth/current-user';
import { addCompanyDocument, deleteCompanyDocument, previewSiteForm, replaceCompanyDocument, saveSiteForm } from '@/server/services/company-documents';

const PATH = '/settings/documents';

function pickedFile(form: FormData): File {
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) throw new DomainError('VALIDATION', 'กรุณาเลือกไฟล์ PDF', 400);
  return file;
}

/** Each returns the refusal's message, or undefined when the work went through */
export async function addDocumentAction(form: FormData): Promise<string | undefined> {
  const actor = await requireWriter();
  const db = await getDb();
  const error = await messageOnRefusal(() =>
    addCompanyDocument(db, actor, {
      title: String(form.get('title') ?? ''),
      description: String(form.get('description') ?? ''),
      file: pickedFile(form),
    }),
  );
  if (!error) revalidatePath(PATH);
  return error;
}

export async function replaceDocumentAction(id: string, form: FormData): Promise<string | undefined> {
  const actor = await requireWriter();
  const db = await getDb();
  const error = await messageOnRefusal(() => replaceCompanyDocument(db, actor, id, { file: pickedFile(form), note: String(form.get('note') ?? '') }));
  if (!error) revalidatePath(PATH);
  return error;
}

export async function deleteDocumentAction(id: string): Promise<string | undefined> {
  const actor = await requireWriter();
  const db = await getDb();
  const error = await messageOnRefusal(() => deleteCompanyDocument(db, actor, id));
  if (!error) revalidatePath(PATH);
  return error;
}

export async function saveSiteFormAction(id: string, content: SiteFormContent, note: string): Promise<string | undefined> {
  const actor = await requireWriter();
  const db = await getDb();
  const error = await messageOnRefusal(() => saveSiteForm(db, actor, id, content, note));
  if (!error) revalidatePath(PATH);
  return error;
}

/** The PDF as base64, for the browser to show before anything is saved */
export async function previewSiteFormAction(content: SiteFormContent): Promise<{ pdf?: string; error?: string }> {
  const actor = await requireWriter();
  const db = await getDb();
  let pdf: string | undefined;
  const error = await messageOnRefusal(async () => {
    pdf = (await previewSiteForm(db, actor, content)).toString('base64');
  });
  return { pdf, error };
}
