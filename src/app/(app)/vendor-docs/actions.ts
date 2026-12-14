'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { getDb } from '@/db/client';
import { returnOnRefusal } from '@/lib/action-outcome';
import { requireWriter } from '@/server/auth/current-user';
import {
  acceptVendorBill,
  cancelVendorBill,
  closePoDocFollow,
  markPaymentProofSent,
  markPoDocsCollected,
  recordVendorBill,
  reopenPoDocFollow,
  sendPoDocsToAdmin,
  sendVendorBill,
} from '@/server/services/vendor-docs';

const text = (fd: FormData, key: string) => String(fd.get(key) ?? '');
const files = (fd: FormData) => fd.getAll('files').filter((f): f is File => f instanceof File && f.size > 0);

/** Back to the tab the form was on; a refusal comes back as ?error= */
function back(fd: FormData) {
  const tab = text(fd, 'tab');
  return `/vendor-docs${tab ? `?tab=${encodeURIComponent(tab)}` : ''}`;
}

async function run(fd: FormData, work: () => Promise<unknown>) {
  await returnOnRefusal(back(fd), work);
  revalidatePath('/vendor-docs');
  revalidatePath('/inbox');
}

/** จัดซื้อส่งเอกสาร PO ให้แอดมิน, from the PO page */
export async function sendPoDocsAction(fd: FormData) {
  const actor = await requireWriter();
  const db = await getDb();
  const poId = text(fd, 'poId');
  await returnOnRefusal(`/po/${poId}`, () => sendPoDocsToAdmin(db, actor, poId, { note: text(fd, 'note'), files: files(fd) }));
  revalidatePath(`/po/${poId}`);
  revalidatePath('/vendor-docs');
  revalidatePath('/inbox');
}

export async function collectPoDocsAction(fd: FormData) {
  const actor = await requireWriter();
  const db = await getDb();
  await run(fd, () => markPoDocsCollected(db, actor, text(fd, 'poId'), text(fd, 'note')));
}

export async function recordBillAction(fd: FormData) {
  const actor = await requireWriter();
  const db = await getDb();
  await run(fd, () =>
    recordVendorBill(db, actor, text(fd, 'poId'), {
      billNo: text(fd, 'billNo'),
      billDate: text(fd, 'billDate'),
      dueDate: text(fd, 'dueDate') || null,
      amount: text(fd, 'amount'),
      note: text(fd, 'note'),
      send: text(fd, 'send') === '1',
      files: files(fd),
    }),
  );
  revalidatePath(`/po/${text(fd, 'poId')}`);
}

export async function sendBillAction(fd: FormData) {
  const actor = await requireWriter();
  const db = await getDb();
  await run(fd, () => sendVendorBill(db, actor, text(fd, 'billId')));
}

export async function acceptBillAction(fd: FormData) {
  const actor = await requireWriter();
  const db = await getDb();
  const billId = text(fd, 'billId');
  let next: { poId: string; recordInvoiceNext: boolean } | undefined;
  await run(fd, async () => {
    next = await acceptVendorBill(db, actor, billId);
  });
  // Straight on to the ใบแจ้งหนี้ form, filled in from the bill: this is where the debt is set up
  if (next?.recordInvoiceNext) redirect(`/invoices/new?poId=${next.poId}&billId=${billId}`);
}

export async function cancelBillAction(fd: FormData) {
  const actor = await requireWriter();
  const db = await getDb();
  await run(fd, () => cancelVendorBill(db, actor, text(fd, 'billId')));
}

export async function closePoFollowAction(fd: FormData) {
  const actor = await requireWriter();
  const db = await getDb();
  await run(fd, () => closePoDocFollow(db, actor, fd.getAll('poId').map(String)));
}

export async function reopenPoFollowAction(fd: FormData) {
  const actor = await requireWriter();
  const db = await getDb();
  await run(fd, () => reopenPoDocFollow(db, actor, text(fd, 'poId')));
}

export async function proofSentAction(fd: FormData) {
  const actor = await requireWriter();
  const db = await getDb();
  await run(fd, () => markPaymentProofSent(db, actor, text(fd, 'pvId'), { channel: text(fd, 'channel'), note: text(fd, 'note'), files: files(fd) }));
  revalidatePath(`/pv/${text(fd, 'pvId')}`);
}
