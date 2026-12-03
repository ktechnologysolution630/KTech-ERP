'use client';

import { useRef, useState } from 'react';
import { FileUp, Loader2, X } from 'lucide-react';
import type { PoPdfOrder, PoPdfResult } from '@/server/services/po-pdf-read';
import { readPoPdfAction } from './actions';

/** Pages read from one file; a PO with its quotation and request attached fits well within this */
const MAX_PAGES = 8;
/** Long edge of a page image: sharp enough for small table text on an A4 scan */
const IMAGE_LONG_EDGE = 2000;

function canvasToBase64(canvas: HTMLCanvasElement): string {
  const url = canvas.toDataURL('image/jpeg', 0.85);
  return url.slice(url.indexOf(',') + 1);
}

async function pdfPageImages(file: File, onStatus: (s: string) => void): Promise<{ images: string[]; pages: number }> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
  try {
    const images: string[] = [];
    const count = Math.min(doc.numPages, MAX_PAGES);
    for (let n = 1; n <= count; n++) {
      onStatus(`กำลังเตรียมหน้า ${n} / ${count}`);
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: IMAGE_LONG_EDGE / Math.max(base.width, base.height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      images.push(canvasToBase64(canvas));
      canvas.width = 0;
      page.cleanup();
    }
    return { images, pages: doc.numPages };
  } finally {
    void doc.destroy();
  }
}

async function photoImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, IMAGE_LONG_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvasToBase64(canvas);
}

const qty = (n: number) => n.toLocaleString('th-TH', { maximumFractionDigits: 3 });

/** นำเข้า PDF ใบสั่งซื้อเดิม: read an earlier PO file, then open the stock receipt form filled with its lines */
export function PoPdfImportDialog({ onPick, onClose }: { onPick: (order: PoPdfOrder, file: File) => void; onClose: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PoPdfResult | null>(null);
  const [skipped, setSkipped] = useState(0);
  const [file, setFile] = useState<File | null>(null);

  const read = async (file: File) => {
    setFileName(file.name);
    setFile(file);
    setError(null);
    setResult(null);
    setSkipped(0);
    try {
      let images: string[];
      if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
        const r = await pdfPageImages(file, setStatus);
        images = r.images;
        setSkipped(Math.max(0, r.pages - images.length));
      } else if (file.type.startsWith('image/')) {
        setStatus('กำลังเตรียมรูป');
        images = [await photoImage(file)];
      } else {
        setError('กรุณาเลือกไฟล์ PDF หรือรูปภาพใบสั่งซื้อ');
        return;
      }
      setStatus('กำลังอ่านรายการในใบสั่งซื้อ อาจใช้เวลาประมาณ 1 นาที');
      const pages = Object.fromEntries(images.map((img, i) => [`p${i + 1}`, img]));
      const r = await readPoPdfAction({ fileName: file.name, pages });
      if (!r.ok) setError(r.error);
      else if (r.value.orders.length === 0) setError('ไม่พบรายการวัสดุในไฟล์นี้ กรุณาตรวจว่าเป็นใบสั่งซื้อ หรือกรอกรายการเองที่ปุ่มสร้างรายการ');
      else setResult(r.value);
    } catch {
      setError('เปิดไฟล์ไม่สำเร็จ ไฟล์อาจเสียหรือมีรหัสผ่าน');
    } finally {
      setStatus(null);
    }
  };

  const busy = status !== null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 sm:p-10" role="dialog" aria-modal="true" aria-label="นำเข้า PDF ใบสั่งซื้อ">
      <div className="w-full max-w-3xl rounded-xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">นำเข้า PDF ใบสั่งซื้อ</h2>
            <p className="text-xs text-slate-500">สำหรับวัสดุที่ซื้อไปก่อนหน้านี้ ระบบอ่านรายการให้ แล้วเปิดฟอร์มรับเข้าให้ตรวจก่อนบันทึก</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600" title="ปิด">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 p-5 text-sm">
          <input
            ref={inputRef}
            type="file"
            accept="application/pdf,.pdf,image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void read(f);
            }}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
            className="flex w-full flex-col items-center gap-2 rounded-lg border-2 border-dashed border-slate-300 px-4 py-8 text-slate-600 hover:border-brand hover:bg-slate-50 disabled:opacity-60"
          >
            {busy ? <Loader2 className="h-7 w-7 animate-spin text-brand" /> : <FileUp className="h-7 w-7 text-brand" />}
            <span className="font-medium">{busy ? status : fileName ? 'เลือกไฟล์อื่น' : 'เลือกไฟล์ PDF ใบสั่งซื้อ'}</span>
            {fileName && <span className="text-xs text-slate-500">{fileName}</span>}
          </button>

          {skipped > 0 && <p className="text-xs text-amber-700">ไฟล์ยาวเกิน {MAX_PAGES} หน้า ระบบอ่านเฉพาะ {MAX_PAGES} หน้าแรก</p>}
          {error && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">{error}</p>}

          {result && (
            <div className="space-y-3">
              {result.warnings.length > 0 && (
                <ul className="list-disc space-y-0.5 rounded-lg border border-amber-200 bg-amber-50 py-2 pl-8 pr-3 text-xs text-amber-800">
                  {result.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
              {result.orders.map((o, i) => (
                <section key={i} className="rounded-lg border border-slate-200">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-4 py-2.5">
                    <div className="text-xs text-slate-600">
                      <span className="text-sm font-semibold text-slate-900">{o.poNumber || 'ไม่มีเลขที่ PO'}</span>
                      {o.vendor && <> · {o.vendor}</>}
                      {o.date && <> · {new Date(`${o.date}T00:00:00`).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' })}</>}
                      {o.project && <span className="block">โครงการ: {o.project}</span>}
                    </div>
                    <button
                      type="button"
                      onClick={() => file && onPick(o, file)}
                      className="rounded-lg bg-brand px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover"
                    >
                      นำเข้าสต็อก ({o.lines.length} รายการ)
                    </button>
                  </div>
                  <table className="w-full text-xs">
                    <thead className="text-slate-500">
                      <tr>
                        <th className="px-4 py-1.5 text-left font-medium">รายการ</th>
                        <th className="px-4 py-1.5 text-right font-medium">จำนวน</th>
                        <th className="px-4 py-1.5 text-left font-medium">หน่วย</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {o.lines.map((l, j) => (
                        <tr key={j}>
                          <td className="px-4 py-1.5 text-slate-800">{l.name}</td>
                          <td className="px-4 py-1.5 text-right tabular-nums">{qty(l.quantity)}</td>
                          <td className="px-4 py-1.5">{l.unit}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
