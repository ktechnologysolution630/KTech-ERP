'use client';

import { useState, useTransition } from 'react';
import { formatThaiDate } from '@/domain/thai';

export function CommentBox({
  id,
  comments,
  onAddComment,
  requiredHint,
  placeholder = 'พิมพ์ข้อความ...',
}: {
  id?: string;
  /** Something must be typed here before the next step (e.g. a reason before approving) */
  requiredHint?: string;
  placeholder?: string;
  comments: {
    id: string;
    body: string;
    userName: string;
    createdAt: Date;
  }[];
  /** A returned string is a refusal to show (see messageOnRefusal) */
  onAddComment: (body: string) => Promise<void | string>;
}) {
  const [body, setBody] = useState('');
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div id={id} className={`scroll-mt-20 rounded-xl border bg-white p-4 ${requiredHint ? 'border-orange-400 ring-2 ring-orange-200' : 'border-slate-200'}`}>
      <h3 className="text-sm font-semibold text-slate-900 mb-3">ความคิดเห็น</h3>
      {requiredHint && <p className="mb-2 text-xs font-medium text-orange-700">{requiredHint}</p>}
      <div className="space-y-2 mb-3">
        {comments.length === 0 ? (
          <p className="text-xs text-slate-500">ยังไม่มีความคิดเห็น</p>
        ) : (
          comments.map((c) => (
            <div key={c.id} className="rounded-lg bg-slate-50 p-2.5 text-xs">
              <div className="flex justify-between text-slate-500 mb-1">
                <span className="font-medium text-slate-800">{c.userName}</span>
                <span>{formatThaiDate(c.createdAt)}</span>
              </div>
              <p className="text-slate-700 whitespace-pre-wrap">{c.body}</p>
            </div>
          ))
        )}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!body.trim()) return;
          setError(null);
          startTransition(async () => {
            try {
              const refusal = await onAddComment(body);
              if (refusal) {
                setError(refusal);
                return;
              }
              setBody('');
            } catch {
              setError('ส่งความคิดเห็นไม่สำเร็จ กรุณาลองใหม่');
            }
          });
        }}
        className="flex gap-2"
      >
        <input
          type="text"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={placeholder}
          className={`flex-1 rounded-lg border ${requiredHint ? 'border-orange-400' : 'border-slate-300'} px-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none`}
        />
        <button
          type="submit"
          disabled={pending}
          className="rounded-lg bg-slate-800 hover:bg-slate-900 text-white px-3 py-1.5 text-xs font-medium disabled:opacity-50"
        >
          ส่ง
        </button>
      </form>
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
    </div>
  );
}
