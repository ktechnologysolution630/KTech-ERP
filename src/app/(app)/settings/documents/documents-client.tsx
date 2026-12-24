'use client';

import { useRef, useState } from 'react';
import { Download, Eye, FileText, Printer } from 'lucide-react';
import { DocumentViewer } from '@/components/project-site/document-viewer';
import type { CompanyDocument } from '@/domain/company-documents';

const button =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50';

export function DocumentsClient({ documents }: { documents: CompanyDocument[] }) {
  const [viewing, setViewing] = useState<CompanyDocument | null>(null);
  /** `run` makes a second press of the same document load, and so print, again */
  const [printing, setPrinting] = useState<{ url: string; run: number } | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);

  const print = (doc: CompanyDocument) => {
    // Phones without a PDF viewer cannot print from a frame; their own PDF app can
    if (navigator.pdfViewerEnabled === false) {
      window.open(doc.url, '_blank', 'noopener');
      return;
    }
    setPrinting((p) => ({ url: doc.url, run: (p?.run ?? 0) + 1 }));
  };

  return (
    <>
      <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
        {documents.map((doc) => (
          <li key={doc.key} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-start gap-3">
              <FileText className="mt-0.5 h-5 w-5 shrink-0 text-blue-700" aria-hidden />
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-slate-900">{doc.title}</h2>
                <p className="mt-0.5 text-xs text-slate-600">{doc.description}</p>
              </div>
            </div>
            <div className="grid shrink-0 grid-cols-3 gap-2 sm:flex">
              <button type="button" onClick={() => setViewing(doc)} className={button} aria-label={`ดู ${doc.title}`}>
                <Eye className="h-4 w-4" /> ดู
              </button>
              <a href={doc.url} download={doc.fileName} className={button} aria-label={`ดาวน์โหลด ${doc.title}`}>
                <Download className="h-4 w-4" /> ดาวน์โหลด
              </a>
              <button type="button" onClick={() => print(doc)} className={button} aria-label={`พิมพ์ ${doc.title}`}>
                <Printer className="h-4 w-4" /> พิมพ์
              </button>
            </div>
          </li>
        ))}
      </ul>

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
      {viewing && <DocumentViewer name={viewing.fileName} url={viewing.url} onClose={() => setViewing(null)} />}
    </>
  );
}
