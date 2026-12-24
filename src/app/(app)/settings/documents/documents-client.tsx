'use client';

import { useRef, useState, useTransition } from 'react';
import { Download, Eye, FileText, History, ListPlus, Plus, Printer, Trash2, Upload } from 'lucide-react';
import { DocumentViewer } from '@/components/project-site/document-viewer';
import type { SiteFormContent } from '@/domain/site-material-form';
import { addDocumentAction, deleteDocumentAction, replaceDocumentAction } from './actions';
import { SiteFormEditor } from './site-form-editor';
import { button, input, labelCls, primary } from './styles';

const MAX_FILE_MB = 10;
interface VersionView {
  id: string;
  version: number;
  url: string;
  note: string;
  uploaderName: string | null;
  date: string;
}

interface DocumentView {
  id: string;
  title: string;
  description: string;
  siteForm: SiteFormContent | null;
  currentIsUpload: boolean;
  versions: VersionView[];
}

/** A file to open: which version of which document */
interface OpenFile {
  url: string;
  name: string;
}

const fileOf = (doc: DocumentView, v: VersionView): OpenFile => ({ url: v.url, name: `${doc.title} ฉบับที่ ${v.version}.pdf` });

/** The fields for a new document, or for a new file of an existing one */
function UploadForm({ doc, onDone, onCancel }: { doc?: DocumentView; onDone: (message: string) => void; onCancel: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const id = doc?.id ?? 'new';

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const file = form.get('file');
    if (file instanceof File && file.size > MAX_FILE_MB * 1024 * 1024) {
      setError(`ขนาดไฟล์ต้องไม่เกิน ${MAX_FILE_MB} MB`);
      return;
    }
    setError(null);
    startTransition(async () => {
      try {
        const refusal = doc ? await replaceDocumentAction(doc.id, form) : await addDocumentAction(form);
        if (refusal) setError(refusal);
        else onDone(doc ? `ใช้ไฟล์ใหม่ของ ${doc.title} แล้ว` : 'เพิ่มเอกสารแล้ว');
      } catch {
        setError('อัปโหลดไม่สำเร็จ ลองใหม่อีกครั้ง');
      }
    });
  };

  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
      {!doc && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="doc-title" className={labelCls}>
              ชื่อเอกสาร
            </label>
            <input id="doc-title" name="title" required maxLength={100} className={input} />
          </div>
          <div>
            <label htmlFor="doc-description" className={labelCls}>
              ใช้ทำอะไร <span className="font-normal text-slate-500">(ไม่ใส่ก็ได้)</span>
            </label>
            <input id="doc-description" name="description" maxLength={300} className={input} />
          </div>
        </div>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={`file-${id}`} className={labelCls}>
            ไฟล์ PDF (ไม่เกิน {MAX_FILE_MB} MB)
          </label>
          <input id={`file-${id}`} name="file" type="file" accept="application/pdf,.pdf" required className={input} />
        </div>
        {doc && (
          <div>
            <label htmlFor={`note-${id}`} className={labelCls}>
              แก้อะไรในฉบับนี้ <span className="font-normal text-slate-500">(ไม่ใส่ก็ได้)</span>
            </label>
            <input id={`note-${id}`} name="note" maxLength={300} className={input} />
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {error && (
          <p role="alert" className="mr-auto text-xs font-medium text-red-600">
            {error}
          </p>
        )}
        <button type="button" onClick={onCancel} disabled={pending} className={button}>
          ยกเลิก
        </button>
        <button type="submit" disabled={pending} className={primary}>
          <Upload className="h-4 w-4" /> {pending ? 'กำลังอัปโหลด...' : doc ? 'ใช้ไฟล์นี้แทน' : 'เพิ่มเอกสาร'}
        </button>
      </div>
    </form>
  );
}

export function DocumentsClient({ documents, canManage }: { documents: DocumentView[]; canManage: boolean }) {
  const [viewing, setViewing] = useState<OpenFile | null>(null);
  /** The document whose upload form is open; 'new' adds a document */
  const [uploading, setUploading] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [historyOf, setHistoryOf] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const [deleting, startDelete] = useTransition();
  /** `run` makes a second press of the same document load, and so print, again */
  const [printing, setPrinting] = useState<{ url: string; run: number } | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);

  const print = (url: string) => {
    // Phones without a PDF viewer cannot print from a frame; their own PDF app can. A file kept on another
    // site cannot be printed from here either.
    if (navigator.pdfViewerEnabled === false || !url.startsWith('/')) {
      window.open(url, '_blank', 'noopener');
      return;
    }
    setPrinting((p) => ({ url, run: (p?.run ?? 0) + 1 }));
  };

  const openForm = (key: string) => {
    setNotice(null);
    setEditing(null);
    setUploading((k) => (k === key ? null : key));
  };

  const openEditor = (id: string) => {
    setNotice(null);
    setUploading(null);
    setEditing((k) => (k === id ? null : id));
  };

  const done = (message: string) => {
    setUploading(null);
    setEditing(null);
    setNotice({ ok: true, message });
  };

  const remove = (doc: DocumentView) => {
    if (!window.confirm(`ลบ ${doc.title} พร้อมประวัติทั้งหมด ${doc.versions.length} ฉบับ? ลบแล้วกู้คืนไม่ได้`)) return;
    startDelete(async () => {
      try {
        const refusal = await deleteDocumentAction(doc.id);
        setNotice(refusal ? { ok: false, message: refusal } : { ok: true, message: `ลบ ${doc.title} แล้ว` });
      } catch {
        setNotice({ ok: false, message: 'ลบไม่สำเร็จ ลองใหม่อีกครั้ง' });
      }
    });
  };

  return (
    <div className="space-y-4">
      {(canManage || notice) && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="status" className={`text-xs font-medium ${notice?.ok === false ? 'text-red-600' : 'text-emerald-700'}`}>
            {notice?.message}
          </p>
          {canManage && (
            <button type="button" onClick={() => openForm('new')} aria-expanded={uploading === 'new'} className={primary}>
              <Plus className="h-4 w-4" /> เพิ่มเอกสารอื่น
            </button>
          )}
        </div>
      )}
      {uploading === 'new' && <UploadForm onDone={done} onCancel={() => setUploading(null)} />}

      {documents.length === 0 && (
        <p className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">ยังไม่มีเอกสาร</p>
      )}

      {documents.map((doc) => {
        const current = doc.versions[0];
        if (!current) return null;
        const file = fileOf(doc, current);
        return (
          <section key={doc.id} aria-labelledby={`doc-${doc.id}`} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-start gap-3">
                <FileText className="mt-0.5 h-5 w-5 shrink-0 text-blue-700" aria-hidden />
                <div className="min-w-0">
                  <h2 id={`doc-${doc.id}`} className="break-words text-sm font-semibold text-slate-900">
                    {doc.title}
                  </h2>
                  {doc.description && <p className="mt-0.5 break-words text-xs text-slate-600">{doc.description}</p>}
                  <p className="mt-1 text-xs text-slate-500">
                    ฉบับที่ {current.version} · {current.date}
                    {current.uploaderName && ` · ${current.uploaderName}`}
                  </p>
                </div>
              </div>
              <div className="grid shrink-0 grid-cols-3 gap-2 sm:flex">
                <button type="button" onClick={() => setViewing(file)} className={button} aria-label={`ดู ${doc.title}`}>
                  <Eye className="h-4 w-4" /> ดู
                </button>
                <a href={file.url} download={file.name} className={button} aria-label={`ดาวน์โหลด ${doc.title}`}>
                  <Download className="h-4 w-4" /> ดาวน์โหลด
                </a>
                <button type="button" onClick={() => print(file.url)} className={button} aria-label={`พิมพ์ ${doc.title}`}>
                  <Printer className="h-4 w-4" /> พิมพ์
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3">
              {canManage && doc.siteForm && (
                <button type="button" onClick={() => openEditor(doc.id)} aria-expanded={editing === doc.id} className={button}>
                  <ListPlus className="h-4 w-4" /> แก้รายการ
                </button>
              )}
              {canManage && (
                <button type="button" onClick={() => openForm(doc.id)} aria-expanded={uploading === doc.id} className={button}>
                  <Upload className="h-4 w-4" /> อัปโหลดไฟล์ใหม่แทน
                </button>
              )}
              <button
                type="button"
                onClick={() => setHistoryOf((h) => (h === doc.id ? null : doc.id))}
                aria-expanded={historyOf === doc.id}
                className={button}
              >
                <History className="h-4 w-4" /> ประวัติ ({doc.versions.length})
              </button>
              {canManage && (
                <button
                  type="button"
                  onClick={() => remove(doc)}
                  disabled={deleting}
                  className={`${button} ml-auto text-red-600`}
                  aria-label={`ลบ ${doc.title}`}
                >
                  <Trash2 className="h-4 w-4" /> ลบ
                </button>
              )}
            </div>

            {uploading === doc.id && <UploadForm doc={doc} onDone={done} onCancel={() => setUploading(null)} />}

            {editing === doc.id && doc.siteForm && (
              <SiteFormEditor id={doc.id} saved={doc.siteForm} replacesUpload={doc.currentIsUpload} onDone={done} onCancel={() => setEditing(null)} />
            )}

            {historyOf === doc.id && (
              <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                {doc.versions.map((v, i) => {
                  const old = fileOf(doc, v);
                  return (
                    <li key={v.id} className="flex items-center justify-between gap-3 px-3 py-2">
                      <div className="min-w-0 text-xs text-slate-600">
                        <p className="font-medium text-slate-900">
                          ฉบับที่ {v.version}
                          {i === 0 && <span className="ml-2 text-emerald-700">ใช้อยู่</span>}
                        </p>
                        <p className="break-words">{[v.date, v.uploaderName, v.note].filter(Boolean).join(' · ')}</p>
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <button type="button" onClick={() => setViewing(old)} className={button} aria-label={`ดู ${doc.title} ฉบับที่ ${v.version}`}>
                          <Eye className="h-4 w-4" />
                        </button>
                        <a href={old.url} download={old.name} className={button} aria-label={`ดาวน์โหลด ${doc.title} ฉบับที่ ${v.version}`}>
                          <Download className="h-4 w-4" />
                        </a>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}

      {printing && (
        <iframe
          key={printing.run}
          ref={frameRef}
          src={printing.url}
          title="พิมพ์เอกสาร"
          aria-hidden
          tabIndex={-1}
          className="pointer-events-none fixed bottom-0 right-0 h-px w-px opacity-0"
          onLoad={() => frameRef.current?.contentWindow?.print()}
        />
      )}
      {viewing && <DocumentViewer name={viewing.name} url={viewing.url} onClose={() => setViewing(null)} />}
    </div>
  );
}
