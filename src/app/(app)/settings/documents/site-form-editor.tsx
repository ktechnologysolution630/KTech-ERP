'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { Eye, Plus, Save, X } from 'lucide-react';
import { DocumentViewer } from '@/components/project-site/document-viewer';
import { groupName, MAX_ITEM_NAME, MAX_ITEM_UNIT, roomLeft, SITE_FORM_COLUMNS, type SiteFormContent, type SiteFormItem } from '@/domain/site-material-form';
import { previewSiteFormAction, saveSiteFormAction } from './actions';
import { button, input, labelCls, primary } from './styles';

/** Edits what ใบสั่งวัสดุหน้างาน prints for ticking, group by group as on the paper, and makes a new version of it */
export function SiteFormEditor({
  id,
  saved,
  replacesUpload,
  onDone,
  onCancel,
}: {
  id: string;
  saved: SiteFormContent;
  /** The version in use is an uploaded file these items were not taken from */
  replacesUpload: boolean;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const [content, setContent] = useState<SiteFormContent>(saved);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [saving, startSave] = useTransition();
  const [drawing, startDraw] = useTransition();
  /** The row just added, to put the cursor in */
  const added = useRef<string | null>(null);
  const busy = saving || drawing;

  // The preview is held in the browser's memory until it is closed
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  const change = (code: string, next: (items: SiteFormItem[]) => SiteFormItem[]) => {
    setError(null);
    setContent((c) => ({ ...c, [code]: next(c[code] ?? []) }));
  };
  const edit = (code: string, i: number, field: keyof SiteFormItem, value: string) =>
    change(code, (items) => items.map((item, n) => (n === i ? { ...item, [field]: value } : item)));
  const add = (code: string) => {
    added.current = `${code}-${content[code]?.length ?? 0}`;
    change(code, (items) => [...items, { name: '', unit: '' }]);
  };

  const save = () =>
    startSave(async () => {
      try {
        const refusal = await saveSiteFormAction(id, content, note);
        if (refusal) setError(refusal);
        else onDone('บันทึกรายการและสร้างฉบับใหม่แล้ว');
      } catch {
        setError('บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง');
      }
    });

  const show = () =>
    startDraw(async () => {
      try {
        const { pdf, error: refusal } = await previewSiteFormAction(content);
        if (!pdf) {
          setError(refusal ?? 'สร้างตัวอย่างไม่สำเร็จ');
          return;
        }
        setError(null);
        const bytes = Uint8Array.from(atob(pdf), (ch) => ch.charCodeAt(0));
        setPreview(URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })));
      } catch {
        setError('สร้างตัวอย่างไม่สำเร็จ ลองใหม่อีกครั้ง');
      }
    });

  return (
    <div className="space-y-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
      {replacesUpload && (
        <p className="text-xs text-amber-800">
          ฉบับที่ใช้อยู่เป็นไฟล์ที่อัปโหลดเอง ถ้าบันทึกรายการด้านล่าง ระบบจะสร้างฟอร์มของระบบขึ้นมาใช้แทนไฟล์นั้น
        </p>
      )}
      <div className="grid grid-cols-1 gap-x-6 gap-y-4 lg:grid-cols-2">
        {SITE_FORM_COLUMNS.map((column, c) => {
          const room = roomLeft(content, c);
          return (
            <div key={c} className="space-y-4">
              <p className={`text-xs font-medium ${room < 0 ? 'text-red-600' : 'text-slate-600'}`}>
                คอลัมน์{c === 0 ? 'ซ้าย' : 'ขวา'}ของกระดาษ: {room < 0 ? `เกินหน้า ${-room} รายการ` : `เพิ่มได้อีก ${room} รายการ`}
              </p>
              {column.map(({ code }) => {
                const items = content[code] ?? [];
                return (
                  <fieldset key={code} className="space-y-2">
                    <legend className="mb-2 text-xs font-semibold text-slate-900">
                      {code} {groupName(code)}
                    </legend>
                    {items.map((item, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <input
                          value={item.name}
                          onChange={(e) => edit(code, i, 'name', e.target.value)}
                          ref={(el) => {
                            if (el && added.current === `${code}-${i}`) {
                              added.current = null;
                              el.focus();
                            }
                          }}
                          maxLength={MAX_ITEM_NAME}
                          placeholder="ชื่อรายการ"
                          aria-label={`รายการที่ ${i + 1} กลุ่ม ${groupName(code)}`}
                          className={`${input} min-w-0 flex-1`}
                        />
                        <div className="w-20 shrink-0">
                          <input
                            value={item.unit}
                            onChange={(e) => edit(code, i, 'unit', e.target.value)}
                            maxLength={MAX_ITEM_UNIT}
                            placeholder="หน่วย"
                            aria-label={`หน่วยของรายการที่ ${i + 1} กลุ่ม ${groupName(code)}`}
                            className={input}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => change(code, (list) => list.filter((_, n) => n !== i))}
                          className="shrink-0 rounded-lg p-2 text-slate-500 hover:bg-slate-200 hover:text-red-600"
                          aria-label={`เอา ${item.name || `รายการที่ ${i + 1}`} ออก`}
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    ))}
                    <button type="button" onClick={() => add(code)} disabled={room <= 0 && items.length > 0} className={button} aria-label={`เพิ่มรายการในกลุ่ม ${groupName(code)}`}>
                      <Plus className="h-4 w-4" /> เพิ่มรายการ
                    </button>
                  </fieldset>
                );
              })}
            </div>
          );
        })}
      </div>

      <div>
        <label htmlFor={`form-note-${id}`} className={labelCls}>
          แก้อะไรในฉบับนี้ <span className="font-normal text-slate-500">(ไม่ใส่ก็ได้)</span>
        </label>
        <input id={`form-note-${id}`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} className={input} />
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {error && (
          <p role="alert" className="mr-auto text-xs font-medium text-red-600">
            {error}
          </p>
        )}
        <button type="button" onClick={onCancel} disabled={busy} className={button}>
          ยกเลิก
        </button>
        <button type="button" onClick={show} disabled={busy} className={button}>
          <Eye className="h-4 w-4" /> {drawing ? 'กำลังสร้าง...' : 'ดูตัวอย่าง'}
        </button>
        <button type="button" onClick={save} disabled={busy} className={primary}>
          <Save className="h-4 w-4" /> {saving ? 'กำลังบันทึก...' : 'บันทึกเป็นฉบับใหม่'}
        </button>
      </div>
      {preview && <DocumentViewer name="ตัวอย่างใบสั่งวัสดุหน้างาน.pdf" url={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}
