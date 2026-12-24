'use client';

import React, { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Check, Copy, Download, ExternalLink, Facebook } from 'lucide-react';
import type { FacebookPostDto } from '@/server/services/facebook-posts';
import type { FacebookPostStatus } from '@/db/schema';
import { createDraftsNowAction, markFacebookPostPostedAction, saveFacebookPostAction, skipFacebookPostAction } from './actions';

const STATUS: Record<FacebookPostStatus, { label: string; cls: string }> = {
  DRAFT: { label: 'รออนุมัติ', cls: 'bg-amber-100 text-amber-800' },
  APPROVED: { label: 'อนุมัติแล้ว รอเวลาโพสต์', cls: 'bg-blue-100 text-blue-800' },
  POSTING: { label: 'กำลังโพสต์ขึ้นเพจ…', cls: 'bg-indigo-100 text-indigo-800' },
  POSTED: { label: 'โพสต์แล้ว', cls: 'bg-emerald-100 text-emerald-800' },
  SKIPPED: { label: 'ไม่โพสต์', cls: 'bg-slate-100 text-slate-600' },
  FAILED: { label: 'โพสต์ไม่สำเร็จ', cls: 'bg-rose-100 text-rose-700' },
};

/** A photo of a post with the company watermark, as it goes to Facebook */
const watermarkedUrl = (postId: string, photoId: string) =>
  `/api/facebook-posts/photo?post=${encodeURIComponent(postId)}&id=${encodeURIComponent(photoId)}`;

const when = (iso: string) =>
  new Date(iso).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' });

function PostCard({ post, maxPhotos, configured }: { post: FacebookPostDto; maxPhotos: number; configured: boolean }) {
  const router = useRouter();
  const [caption, setCaption] = useState(post.caption);
  const [chosen, setChosen] = useState<string[]>(post.photoIds);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [copied, setCopied] = useState(false);
  const editable = post.status !== 'POSTED' && post.status !== 'POSTING';
  const status = STATUS[post.status];

  const toggle = (id: string) => {
    setError(null);
    setChosen((c) => {
      if (c.includes(id)) return c.filter((x) => x !== id);
      if (c.length >= maxPhotos) {
        setError(`เลือกรูปได้ไม่เกิน ${maxPhotos} รูป`);
        return c;
      }
      return [...c, id];
    });
  };

  const act = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>) =>
    startTransition(async () => {
      setError(null);
      const r = await fn();
      if (!r.ok) return setError(r.error);
      router.refresh();
    });

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold bg-indigo-50 text-indigo-800 px-2 py-1 rounded">
          {post.projectCode} {post.projectName}
        </span>
        <span className={`text-xs font-semibold px-2 py-1 rounded ${status.cls}`}>{status.label}</span>
        <span className="text-xs text-slate-500">
          {post.status === 'POSTED' && post.postedAt ? `โพสต์เมื่อ ${when(post.postedAt)}` : `กำหนดโพสต์ ${when(post.scheduledAt)}`}
          {post.approvedByName ? ` · อนุมัติโดย ${post.approvedByName}` : ''}
        </span>
        {post.facebookPostId && (
          <a
            href={`https://www.facebook.com/${post.facebookPostId}`}
            target="_blank"
            rel="noopener noreferrer"
            className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline"
          >
            ดูบน Facebook <ExternalLink className="w-3 h-3" />
          </a>
        )}
      </div>
      {post.status === 'FAILED' && post.error && <p className="text-sm text-rose-600">สาเหตุ: {post.error}</p>}

      <div>
        <label htmlFor={`cap-${post.id}`} className="block text-xs font-semibold text-slate-600 mb-1">
          ข้อความโพสต์
        </label>
        <textarea
          id={`cap-${post.id}`}
          value={caption}
          onChange={(e) => setCaption(e.target.value)}
          readOnly={!editable}
          rows={9}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm leading-relaxed bg-white focus:border-blue-600 focus:outline-none read-only:bg-slate-50"
        />
      </div>

      <div>
        <div className="text-xs font-semibold text-slate-600 mb-2">
          รูปที่เลือก {chosen.length} จาก {post.photos.length} รูป {editable && <span className="font-normal text-slate-400">(แตะรูปเพื่อเลือกหรือเอาออก)</span>}
        </div>
        <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-8 gap-2">
          {post.photos.map((p) => {
            const on = chosen.includes(p.id);
            return (
              <button
                key={p.id}
                type="button"
                disabled={!editable}
                onClick={() => toggle(p.id)}
                aria-pressed={on}
                aria-label={`${on ? 'เอาออก' : 'เลือก'} รูป ${p.folder}`}
                className={`relative aspect-square rounded-lg overflow-hidden border-2 ${on ? 'border-blue-600' : 'border-transparent opacity-50'}`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.url} alt="" className="w-full h-full object-cover" loading="lazy" />
                {on && (
                  <span className="absolute top-1 right-1 bg-blue-600 text-white rounded-full p-0.5">
                    <Check className="w-3 h-3" />
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-slate-500">
          ทุกรูปที่โพสต์หรือดาวน์โหลดจะมีลายน้ำ: โลโก้บริษัทที่มุมซ้ายบน และชื่อ K Technology Solution สีขาวจาง ๆ เอียงซ้ำทั่วทั้งรูป
          {chosen[0] && (
            <>
              {' · '}
              <a
                href={watermarkedUrl(post.id, chosen[0])}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-brand hover:underline"
              >
                ดูตัวอย่างรูปที่มีลายน้ำ
              </a>
            </>
          )}
        </p>
      </div>

      {error && <p className="text-sm text-rose-600">{error}</p>}
      {editable && (
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          <span className="text-xs text-slate-500 mr-1">โพสต์เอง:</span>
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(caption);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              } catch {
                setError('คัดลอกไม่สำเร็จ กรุณาเลือกข้อความแล้วคัดลอกเอง');
              }
            }}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 text-sm text-slate-700 hover:bg-slate-50"
          >
            <Copy className="w-4 h-4" /> {copied ? 'คัดลอกแล้ว' : 'คัดลอกข้อความ'}
          </button>
          <button
            type="button"
            onClick={() => {
              // One link per chosen photo, each with the watermark; the browser may ask once to allow several downloads
              for (const p of post.photos.filter((x) => chosen.includes(x.id))) {
                const a = document.createElement('a');
                a.href = `${watermarkedUrl(post.id, p.id)}&download=1`;
                a.download = '';
                document.body.appendChild(a);
                a.click();
                a.remove();
              }
            }}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 text-sm text-slate-700 hover:bg-slate-50"
          >
            <Download className="w-4 h-4" /> ดาวน์โหลดรูปที่เลือก ({chosen.length})
          </button>
          <a
            href="https://business.facebook.com/latest/composer"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 text-sm text-slate-700 hover:bg-slate-50"
          >
            เปิด Meta Business Suite <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            type="button"
            disabled={isPending}
            onClick={() => {
              if (!confirm('ยืนยันว่าโพสต์นี้ขึ้นเพจแล้ว? ระบบจะไม่โพสต์ซ้ำ')) return;
              act(() => markFacebookPostPostedAction(post.id, { caption, photoIds: chosen }));
            }}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-emerald-300 text-sm text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
          >
            <Check className="w-4 h-4" /> โพสต์เองแล้ว
          </button>
        </div>
      )}
      {editable && (
        <div className="flex flex-wrap justify-end gap-2">
          {post.status !== 'SKIPPED' && (
            <button
              type="button"
              disabled={isPending}
              onClick={() => act(() => skipFacebookPostAction(post.id))}
              className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              ไม่โพสต์
            </button>
          )}
          <button
            type="button"
            disabled={isPending}
            onClick={() => act(() => saveFacebookPostAction(post.id, { caption, photoIds: chosen }, false))}
            className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            บันทึกร่าง
          </button>
          {configured && (
          <button
            type="button"
            disabled={isPending}
            onClick={() => act(() => saveFacebookPostAction(post.id, { caption, photoIds: chosen }, true))}
            className="px-4 py-2 rounded-lg bg-blue-700 text-white text-sm font-semibold hover:bg-blue-800 disabled:opacity-50"
          >
            {post.status === 'APPROVED' ? 'บันทึกและอนุมัติใหม่' : 'อนุมัติและตั้งเวลาโพสต์'}
          </button>
          )}
        </div>
      )}
    </section>
  );
}

export function FacebookPostsClient({ posts, configured, maxPhotos }: { posts: FacebookPostDto[]; configured: boolean; maxPhotos: number }) {
  const [filter, setFilter] = useState<'OPEN' | 'ALL'>('OPEN');
  const router = useRouter();
  const [drafting, startDrafting] = useTransition();
  const [note, setNote] = useState<string | null>(null);
  const shown = useMemo(
    () => (filter === 'ALL' ? posts : posts.filter((p) => p.status === 'DRAFT' || p.status === 'APPROVED' || p.status === 'POSTING' || p.status === 'FAILED')),
    [filter, posts],
  );
  return (
    <div className="max-w-6xl mx-auto p-4 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Facebook className="w-6 h-6 text-blue-700" />
        <h1 className="text-xl font-bold text-slate-900">โพสต์ Facebook</h1>
        <div className="ml-auto flex flex-wrap gap-2">
          <button
            type="button"
            disabled={drafting}
            onClick={() =>
              startDrafting(async () => {
                setNote(null);
                const r = await createDraftsNowAction();
                if (!r.ok) return setNote(r.error);
                setNote(r.made ? `ร่างใหม่ ${r.made} โพสต์` : 'ไม่มีรูปใหม่ หรือวันนี้ร่างไปแล้ว');
                router.refresh();
              })
            }
            className="px-3 py-1.5 rounded-full text-sm bg-blue-700 text-white font-semibold hover:bg-blue-800 disabled:opacity-50"
          >
            {drafting ? 'กำลังร่าง…' : 'ร่างโพสต์จากรูปใหม่ตอนนี้'}
          </button>
          {(['OPEN', 'ALL'] as const).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              aria-pressed={filter === f}
              className={`px-3 py-1.5 rounded-full text-sm border ${filter === f ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-slate-300 text-slate-600'}`}
            >
              {f === 'OPEN' ? 'รอดำเนินการ' : 'ทั้งหมด'}
            </button>
          ))}
        </div>
      </div>
      {note && <p className="text-sm text-slate-700 bg-blue-50 border border-blue-200 rounded-lg p-3">{note}</p>}
      <p className="text-sm text-slate-600">
        ระบบร่างโพสต์ให้แต่ละโครงการจากรูปที่อัปโหลดเข้าอัลบั้มใหม่ ทุกวันจันทร์และพฤหัส ตรวจข้อความและรูป แล้วกดอนุมัติ โพสต์จะขึ้นเพจตามเวลาที่กำหนด
      </p>
      {!configured && (
        <p className="text-sm bg-amber-50 border border-amber-200 text-amber-800 rounded-lg p-3">
          ยังไม่ได้เชื่อมเพจ Facebook ระหว่างนี้โพสต์เองได้: กด “คัดลอกข้อความ” และ “ดาวน์โหลดรูปที่เลือก” แล้วโพสต์หรือตั้งเวลาใน Meta Business Suite จากนั้นกด “โพสต์เองแล้ว” เพื่อไม่ให้รูปชุดนี้ถูกเสนอซ้ำ
        </p>
      )}
      {shown.length === 0 ? (
        <p className="text-sm text-slate-500 bg-white border border-slate-200 rounded-xl p-8 text-center">ยังไม่มีโพสต์ที่รอดำเนินการ</p>
      ) : (
        shown.map((p) => <PostCard key={p.id} post={p} maxPhotos={maxPhotos} configured={configured} />)
      )}
    </div>
  );
}
