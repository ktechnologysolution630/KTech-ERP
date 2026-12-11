import fs from 'fs';
import path from 'path';
import fontkit from '@pdf-lib/fontkit';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { type Db } from '@/db/client';
import { attachments, poLines, prLines, prs, type EntityType } from '@/db/schema';
import { readStoredFile } from './attachments';

/**
 * Printing a PR or PO puts every file attached to it after the document, in one PDF: photos one per
 * page (scaled to fit A4), and the pages of attached PDFs as they are. A PO also carries the files of
 * the PRs it was opened from. A file that cannot be read or turned into a page gets a page saying so,
 * so nothing goes missing without notice.
 *
 * Size is kept in check: photos are shrunk, and once the attachments reach ATTACHMENT_LIMITS the rest
 * are not added; a last page lists them so the reader knows to open them in the system instead.
 */
export interface PdfAttachment {
  name: string;
  url: string;
  contentType: string;
  /** Where the file came from, printed above it (e.g. "ไฟล์แนบ PO-6912-0001") */
  source: string;
}

const A4: [number, number] = [595.28, 841.89];
const MARGIN = 28;
const CAPTION = 22;
/** Beyond these the PDF gets slow to build and too big to send in LINE or e-mail */
export const ATTACHMENT_LIMITS = { bytes: 25 * 1024 * 1024, pages: 100 };
/** Files read at the same time, so a PO with many photos does not wait on each download in turn */
const READ_AHEAD = 4;
const STORED_FILE_URL = /^\/api\/upload\?id=([0-9a-f-]{36})$/;

/** Files attached to a document, oldest first */
async function attachmentsOf(db: Db, entityType: EntityType, entityIds: string[], source: (id: string) => string): Promise<PdfAttachment[]> {
  if (entityIds.length === 0) return [];
  const rows = await db
    .select({ entityId: attachments.entityId, name: attachments.name, url: attachments.url, contentType: attachments.contentType })
    .from(attachments)
    .where(and(eq(attachments.entityType, entityType), inArray(attachments.entityId, entityIds)))
    .orderBy(asc(attachments.createdAt));
  return rows.map((r) => ({ name: r.name, url: r.url, contentType: r.contentType, source: source(r.entityId) }));
}

export async function prPdfAttachments(db: Db, pr: { id: string; number: string }): Promise<PdfAttachment[]> {
  return attachmentsOf(db, 'PR', [pr.id], () => `ไฟล์แนบ ${pr.number}`);
}

/** The PO's own files, then those of the PRs its lines were opened from */
export async function poPdfAttachments(db: Db, po: { id: string; number: string }): Promise<PdfAttachment[]> {
  const prRows = await db
    .selectDistinct({ id: prs.id, number: prs.number })
    .from(poLines)
    .innerJoin(prLines, eq(prLines.id, poLines.prLineId))
    .innerJoin(prs, eq(prs.id, prLines.prId))
    .where(eq(poLines.poId, po.id));
  const prNumber = new Map(prRows.map((p) => [p.id, p.number]));
  return [
    ...(await attachmentsOf(db, 'PO', [po.id], () => `ไฟล์แนบ ${po.number}`)),
    ...(await attachmentsOf(db, 'PR', [...prNumber.keys()], (id) => `ไฟล์แนบใบขอซื้อ ${prNumber.get(id) ?? ''}`)),
  ];
}

async function readBytes(db: Db, url: string): Promise<Uint8Array | null> {
  const stored = STORED_FILE_URL.exec(url);
  if (stored) return (await readStoredFile(db, stored[1]!))?.content ?? null;
  if (!/^https:\/\//.test(url)) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

const isPdf = (a: PdfAttachment, bytes: Uint8Array) =>
  a.contentType === 'application/pdf' || /\.pdf$/i.test(a.name) || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46);
const isJpeg = (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8;
const isPng = (b: Uint8Array) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;

/**
 * A photo ready to place: turned upright from its EXIF orientation (phone photos), shrunk to at most
 * 1600 px (sharp enough for A4) and re-saved as JPEG through sharp where the server has it, which also reads WebP, GIF and
 * HEIC. Without sharp, JPEG and PNG go in as they are; other kinds cannot.
 */
async function photoFor(bytes: Uint8Array): Promise<{ kind: 'jpg' | 'png'; bytes: Uint8Array } | null> {
  try {
    const sharp = (await import('sharp')).default;
    const out = await sharp(bytes).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 75 }).toBuffer();
    return { kind: 'jpg', bytes: new Uint8Array(out) };
  } catch {
    if (isJpeg(bytes)) return { kind: 'jpg', bytes };
    if (isPng(bytes)) return { kind: 'png', bytes };
    return null;
  }
}

function caption(page: PDFPage, font: PDFFont | null, text: string) {
  if (!font) return;
  const size = 10;
  let shown = text;
  // Long file names are cut to the line
  while (shown.length > 8 && font.widthOfTextAtSize(shown, size) > A4[0] - MARGIN * 2) shown = `${shown.slice(0, -4)}…`;
  page.drawText(shown, { x: MARGIN, y: A4[1] - MARGIN - size, size, font, color: rgb(0.28, 0.33, 0.41) });
}

function notePage(out: PDFDocument, font: PDFFont | null, head: string, why: string) {
  const page = out.addPage(A4);
  caption(page, font, head);
  if (font) page.drawText(why, { x: MARGIN, y: A4[1] / 2, size: 14, font, color: rgb(0.6, 0.1, 0.1) });
}

/** The last page: the files left out because the PDF was already big, so nobody thinks they are missing */
function skippedPage(out: PDFDocument, font: PDFFont | null, skipped: PdfAttachment[], total: number) {
  const page = out.addPage(A4);
  if (!font) return;
  const size = 11;
  let y = A4[1] - MARGIN - 14;
  const line = (text: string, color = rgb(0.2, 0.2, 0.2), s = size) => {
    let shown = text;
    while (shown.length > 8 && font.widthOfTextAtSize(shown, s) > A4[0] - MARGIN * 2) shown = `${shown.slice(0, -4)}…`;
    page.drawText(shown, { x: MARGIN, y, size: s, font, color });
    y -= s + 8;
  };
  line(`ไฟล์แนบอีก ${skipped.length} จาก ${total} ไฟล์ไม่ได้รวมใน PDF นี้ เพราะ PDF ใหญ่เกินไป`, rgb(0.6, 0.1, 0.1), 14);
  line('เปิดดูไฟล์เหล่านี้ได้ที่หน้าเอกสารในระบบ');
  y -= 6;
  for (const f of skipped) {
    if (y < MARGIN + size) {
      line('…');
      break;
    }
    line(`• ${f.source} · ${f.name}`);
  }
}

/**
 * The document PDF with its attachments added at the end. Returns the document unchanged when there is
 * nothing attached.
 */
export async function appendAttachmentsToPdf(
  db: Db,
  docPdf: Uint8Array,
  files: PdfAttachment[],
  opts: { limits?: { bytes: number; pages: number }; read?: (url: string) => Promise<Uint8Array | null> } = {},
): Promise<Uint8Array> {
  if (files.length === 0) return docPdf;
  const limits = opts.limits ?? ATTACHMENT_LIMITS;
  const read = opts.read ?? ((url: string) => readBytes(db, url));
  const out = await PDFDocument.load(docPdf);
  out.registerFontkit(fontkit);
  let font: PDFFont | null = null;
  try {
    font = await out.embedFont(fs.readFileSync(path.join(process.cwd(), 'src', 'pdf', 'fonts', 'Sarabun-Regular.ttf')), { subset: true });
  } catch {
    font = null;
  }

  // Downloads run a few files ahead of the one being placed
  const reads: Promise<Uint8Array | null>[] = [];
  const readAt = (i: number) => (reads[i] ??= files[i] ? read(files[i]!.url).catch(() => null) : Promise.resolve(null));
  let usedBytes = 0;
  let usedPages = 0;
  const skipped: PdfAttachment[] = [];

  for (const [i, file] of files.entries()) {
    const head = `${file.source} (${i + 1}/${files.length}) · ${file.name}`;
    if (skipped.length > 0) {
      skipped.push(file);
      continue;
    }
    for (let k = i; k < i + READ_AHEAD; k++) void readAt(k);
    const bytes = await readAt(i);
    // pdf-lib works synchronously; let other requests in between files
    await new Promise((r) => setImmediate(r));
    if (!bytes) {
      notePage(out, font, head, 'เปิดไฟล์นี้ไม่ได้ (ไม่พบไฟล์หรือดาวน์โหลดไม่สำเร็จ)');
      continue;
    }
    if (isPdf(file, bytes)) {
      try {
        const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
        if (usedBytes + bytes.length > limits.bytes || usedPages + src.getPageCount() > limits.pages) {
          skipped.push(file);
          continue;
        }
        usedBytes += bytes.length;
        usedPages += src.getPageCount();
        const pages = await out.copyPages(src, src.getPageIndices());
        pages.forEach((p) => out.addPage(p));
      } catch {
        notePage(out, font, head, 'ไฟล์ PDF นี้อ่านไม่ได้ (อาจเสียหรือติดรหัสผ่าน)');
      }
      continue;
    }
    const photo = await photoFor(bytes);
    if (!photo) {
      notePage(out, font, head, 'ไฟล์ชนิดนี้ใส่ใน PDF ไม่ได้ เปิดดูได้ที่หน้าเอกสารในระบบ');
      continue;
    }
    if (usedBytes + photo.bytes.length > limits.bytes || usedPages + 1 > limits.pages) {
      skipped.push(file);
      continue;
    }
    usedBytes += photo.bytes.length;
    usedPages += 1;
    try {
      const image = photo.kind === 'jpg' ? await out.embedJpg(photo.bytes) : await out.embedPng(photo.bytes);
      const page = out.addPage(A4);
      caption(page, font, head);
      const maxW = A4[0] - MARGIN * 2;
      const maxH = A4[1] - MARGIN * 2 - CAPTION;
      const scale = Math.min(maxW / image.width, maxH / image.height, 1.5);
      const w = image.width * scale;
      const h = image.height * scale;
      page.drawImage(image, { x: (A4[0] - w) / 2, y: MARGIN + (maxH - h) / 2, width: w, height: h });
    } catch {
      notePage(out, font, head, 'รูปนี้อ่านไม่ได้');
    }
  }
  if (skipped.length > 0) skippedPage(out, font, skipped, files.length);
  return out.save();
}
