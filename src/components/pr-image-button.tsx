'use client';

import { useRef, useState } from 'react';
import { ImageUp, Loader2 } from 'lucide-react';
import { readPrImagesAction } from '@/app/(app)/pr/actions';
import type { PrImageResult } from '@/domain/pr-image';
import { isPdfFile, pdfPageImages, photoImage } from '@/lib/page-images';

/** Pages read at once: the front and back of a few request sheets */
const MAX_PAGES = 8;

/** Insert ไฟล์ภาพ / PDF: picks photos or PDFs of a request and hands back what was read from them */
export function PrImageButton({
  disabled,
  onRead,
  onError,
  onBusy,
}: {
  disabled?: boolean;
  onRead: (result: PrImageResult) => void;
  onError: (message: string | null) => void;
  /** True while reading, so the form is not saved halfway */
  onBusy: (busy: boolean) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<string | null>(null);

  const read = async (files: File[]) => {
    onError(null);
    onBusy(true);
    setStatus('กำลังเตรียมไฟล์');
    try {
      const images: string[] = [];
      let skipped = false;
      for (const file of files) {
        const room = MAX_PAGES - images.length;
        if (room <= 0) {
          skipped = true;
          break;
        }
        try {
          if (isPdfFile(file)) {
            const r = await pdfPageImages(file, room, setStatus);
            images.push(...r.images);
            if (r.pages > r.images.length) skipped = true;
          } else {
            images.push(await photoImage(file));
          }
        } catch {
          onError(`เปิดไฟล์ "${file.name}" ไม่ได้ กรุณาใช้ไฟล์ JPG, PNG หรือ PDF`);
          return;
        }
      }
      setStatus('กำลังอ่านไฟล์ อาจใช้เวลาประมาณ 1 นาที');
      const r = await readPrImagesAction({ pages: Object.fromEntries(images.map((img, i) => [`p${i + 1}`, img])) });
      if (!r.ok) onError(r.error);
      else if (r.value.lines.length === 0) onError('ไม่พบรายการในไฟล์นี้ กรุณาใช้ไฟล์ที่ชัดขึ้น หรือกรอกรายการเอง');
      else onRead(skipped ? { ...r.value, warnings: [`อ่านได้ครั้งละ ${MAX_PAGES} หน้า หน้าที่เกินยังไม่ได้อ่าน`, ...r.value.warnings] } : r.value);
    } catch {
      onError('อ่านไฟล์ไม่สำเร็จ กรุณาตรวจอินเทอร์เน็ตแล้วลองใหม่');
    } finally {
      setStatus(null);
      onBusy(false);
    }
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept=".pdf,application/pdf,.jpg,.jpeg,.png,.webp,image/*"
        className="hidden"
        aria-label="เลือกไฟล์ภาพหรือ PDF"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length) void read(files);
        }}
      />
      <button
        type="button"
        disabled={disabled || status !== null}
        onClick={() => inputRef.current?.click()}
        title="เลือกไฟล์ PDF, JPG หรือ PNG ระบบอ่านรายการแล้วเติมลงใบขอซื้อให้"
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
      >
        {status ? <Loader2 className="h-4 w-4 animate-spin text-brand" /> : <ImageUp className="h-4 w-4 text-brand" />}
        <span aria-live="polite">{status ?? 'Insert ไฟล์ภาพ / PDF'}</span>
      </button>
    </>
  );
}
