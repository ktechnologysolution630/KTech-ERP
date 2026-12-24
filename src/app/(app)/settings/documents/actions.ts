'use server';

import { revalidatePath } from 'next/cache';
import { getDb } from '@/db/client';
import { DomainError } from '@/domain/errors';
import { messageOnRefusal } from '@/lib/action-outcome';
import { requireWriter } from '@/server/auth/current-user';
import { addCompanyDocument, deleteCompanyDocument, replaceCompanyDocument } from '@/server/services/company-documents';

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
