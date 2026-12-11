import { describe, expect, test } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { type Db } from '@/db/client';
import { appendAttachmentsToPdf, type PdfAttachment } from '@/server/services/pdf-attachments';

async function pdfWithPages(n: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < n; i++) doc.addPage([200, 200]);
  return doc.save();
}

const file = (name: string): PdfAttachment => ({ name, url: name, contentType: 'application/pdf', source: 'ไฟล์แนบ PO-TEST' });
const db = null as unknown as Db; // never touched: files come from `read`

async function pageCount(bytes: Uint8Array) {
  return (await PDFDocument.load(bytes)).getPageCount();
}

describe('attachments in a PR/PO PDF stay within a size budget', () => {
  test('files past the page limit are left out and listed on one last page', async () => {
    const doc = await pdfWithPages(1);
    const three = await pdfWithPages(3);
    const out = await appendAttachmentsToPdf(db, doc, [file('a.pdf'), file('b.pdf'), file('c.pdf')], {
      limits: { bytes: 10 * 1024 * 1024, pages: 5 },
      read: async () => three,
    });
    // document 1 + a.pdf 3 + the "left out" page 1; b and c are not added
    expect(await pageCount(out)).toBe(5);
  });

  test('files past the byte limit are left out too', async () => {
    const doc = await pdfWithPages(1);
    const one = await pdfWithPages(1);
    const out = await appendAttachmentsToPdf(db, doc, [file('a.pdf'), file('b.pdf')], {
      limits: { bytes: one.length + 10, pages: 100 },
      read: async () => one,
    });
    expect(await pageCount(out)).toBe(1 + 1 + 1);
  });

  test('within the limits every file is added and there is no extra page', async () => {
    const doc = await pdfWithPages(1);
    const two = await pdfWithPages(2);
    const out = await appendAttachmentsToPdf(db, doc, [file('a.pdf'), file('b.pdf')], { read: async () => two });
    expect(await pageCount(out)).toBe(1 + 2 + 2);
  });

  test('a file that cannot be read gets a note page instead of breaking the PDF', async () => {
    const doc = await pdfWithPages(1);
    const out = await appendAttachmentsToPdf(db, doc, [file('gone.pdf')], {
      read: async () => {
        throw new Error('network down');
      },
    });
    expect(await pageCount(out)).toBe(2);
  });

  test('files are read ahead in parallel, not one after another', async () => {
    const doc = await pdfWithPages(1);
    const one = await pdfWithPages(1);
    let inFlight = 0;
    let most = 0;
    const read = async () => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 20));
      inFlight--;
      return one;
    };
    await appendAttachmentsToPdf(db, doc, Array.from({ length: 6 }, (_, i) => file(`${i}.pdf`)), { read });
    expect(most).toBeGreaterThan(1);
  });
});
