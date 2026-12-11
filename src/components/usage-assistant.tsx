'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ArrowUp, BookOpen, Loader2, MessageCircleQuestion, RotateCcw, X } from 'lucide-react';
import type { Role } from '@/db/schema';
import {
  buildGuideIndex,
  MAX_QUESTION_CHARS,
  ROLE_TITLES,
  searchGuide,
  starterQuestions,
  type GuideIndex,
  type GuideTopic,
} from '@/domain/usage-assistant';

/**
 * "ถามวิธีใช้งาน": a round button at the bottom-right of every page. The user types a question and
 * gets the matching steps from the user manual, searched in the browser (no AI service).
 */

type Entry =
  | { kind: 'question'; text: string }
  | { kind: 'answer'; topic: GuideTopic; others: GuideTopic[]; hits: number[]; sure: boolean }
  | { kind: 'none'; text: string };

/** **bold** → bold text, [[ปุ่ม]] → a button chip; nothing else is treated as markup */
function RichLine({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|\[\[[^\]]+\]\])/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith('**') && p.endsWith('**') ? (
          <b key={i} className="font-semibold text-slate-900">{p.slice(2, -2)}</b>
        ) : p.startsWith('[[') && p.endsWith(']]') ? (
          <span key={i} className="mx-0.5 inline-block rounded-md border border-slate-300 bg-white px-1.5 py-px text-[12px] font-semibold text-slate-900 shadow-[0_1px_0_rgba(15,23,42,0.08)]">
            {p.slice(2, -2)}
          </span>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </>
  );
}

function rolesText(roles: string[]): string {
  return roles.map((r) => ROLE_TITLES[r] ?? r).join(', ');
}

function AnswerCard({
  topic,
  others,
  hits,
  sure,
  next,
  onOpen,
}: {
  topic: GuideTopic;
  others: GuideTopic[];
  /** Lines that answer the question; shown first (long topics) or marked (short ones) */
  hits: number[];
  /** false: the closest topic, which may not be what was asked */
  sure: boolean;
  next?: GuideTopic;
  onOpen: (t: GuideTopic) => void;
}) {
  const numbered = topic.lines.length > 1;
  // A long topic opens on the lines that answer the question; the rest is one tap away
  const focused = hits.length > 0 && topic.lines.length > 4;
  const [showAll, setShowAll] = useState(!focused);
  const hitSet = new Set(hits);
  const shown = topic.lines.map((line, i) => ({ line, i })).filter(({ i }) => showAll || hitSet.has(i));
  return (
    <div className="space-y-2.5">
      {!sure && (
        <div className="text-[12px] text-amber-700">
          ไม่แน่ใจว่าตรงคำถาม หัวข้อที่ใกล้ที่สุดในคู่มือคือ
        </div>
      )}
      <div className="rounded-2xl rounded-tl-md bg-slate-100 px-3.5 py-3 text-[13.5px] leading-relaxed text-slate-700">
        <div className="text-[11px] font-medium text-slate-500">{topic.section}</div>
        <div className="mt-0.5 text-[15px] font-semibold text-slate-900">{topic.title}</div>
        {(topic.where || topic.roles.length > 0) && (
          <dl className="mt-2 space-y-1 text-[12.5px]">
            {topic.where && (
              <div className="flex gap-2">
                <dt className="shrink-0 text-slate-500">เมนู</dt>
                <dd className="font-medium text-slate-800">{topic.where}</dd>
              </div>
            )}
            {topic.roles.length > 0 && (
              <div className="flex gap-2">
                <dt className="shrink-0 text-slate-500">ใครทำ</dt>
                <dd className="text-slate-800">{rolesText(topic.roles)}</dd>
              </div>
            )}
          </dl>
        )}
        {numbered ? (
          <ol className="mt-2.5 space-y-2">
            {shown.map(({ line, i }) => (
              <li
                key={i}
                className={`flex gap-2.5 ${showAll && hitSet.has(i) && hits.length < topic.lines.length ? '-mx-1.5 rounded-lg bg-amber-50 px-1.5 py-1 ring-1 ring-amber-200' : ''}`}
              >
                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-semibold text-white">
                  {i + 1}
                </span>
                <span className="min-w-0">
                  <RichLine text={line} />
                </span>
              </li>
            ))}
          </ol>
        ) : null}
        {numbered && focused && (
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="mt-2.5 text-[12.5px] font-medium text-slate-900 underline decoration-slate-300 underline-offset-2 hover:decoration-slate-500"
          >
            {showAll ? 'ย่อเหลือข้อที่ตอบคำถาม' : `ดูทั้งหัวข้อ (${topic.lines.length} ข้อ)`}
          </button>
        )}
        {!numbered && (
          <p className="mt-2">
            <RichLine text={topic.lines[0] ?? ''} />
          </p>
        )}
      </div>
      {next && (
        <button
          type="button"
          onClick={() => onOpen(next)}
          className="flex w-full items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-left text-[12.5px] text-slate-700 transition hover:border-slate-300 hover:bg-slate-50"
        >
          <span className="shrink-0 text-slate-500">ขั้นต่อไป</span>
          <span className="min-w-0 flex-1 truncate font-medium text-slate-900">{next.title}</span>
          <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        </button>
      )}
      {others.length > 0 && (
        <div>
          <div className="mb-1.5 text-[11.5px] text-slate-500">หัวข้อใกล้เคียง</div>
          <div className="flex flex-wrap gap-1.5">
            {others.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => onOpen(t)}
                className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[12px] text-slate-700 transition hover:border-slate-300 hover:bg-slate-50"
              >
                {t.title}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function UsageAssistant({ roles, userName }: { roles: Role[]; userName: string }) {
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState<GuideIndex | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [input, setInput] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const starters = useMemo(() => starterQuestions(roles), [roles]);
  const byId = useMemo(() => new Map(index?.topics.map((t) => [t.id, t]) ?? []), [index]);

  // The manual is fetched the first time the chat opens, then searched here
  useEffect(() => {
    if (!open || index) return;
    let cancelled = false;
    fetch('/api/usage-guide')
      .then(async (res) => {
        const data = (await res.json()) as { topics?: GuideTopic[]; error?: string };
        if (!res.ok || !data.topics) throw new Error(data.error ?? 'ยังเปิดคู่มือไม่ได้ กรุณาลองใหม่อีกครั้ง');
        if (!cancelled) setIndex(buildGuideIndex(data.topics));
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : 'ยังเปิดคู่มือไม่ได้');
      });
    return () => {
      cancelled = true;
    };
  }, [open, index]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    // Show the newest question at the top, so a long answer is read from its first step
    const box = scrollRef.current;
    const last = box?.querySelectorAll<HTMLElement>('[data-question]');
    const q = last?.[last.length - 1];
    if (box && q) box.scrollTo({ top: q.offsetTop - 12, behavior: 'smooth' });
  }, [entries]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  function ask(raw: string) {
    const text = raw.trim().slice(0, MAX_QUESTION_CHARS);
    if (!text || !index) return;
    const matches = searchGuide(index, text, roles);
    const best = matches[0];
    const answer: Entry = best
      ? { kind: 'answer', topic: best.topic, others: matches.slice(1).map((m) => m.topic), hits: best.hits, sure: best.sure }
      : { kind: 'none', text };
    setEntries((e) => [...e, { kind: 'question', text }, answer]);
    setInput('');
  }

  function openTopic(topic: GuideTopic) {
    setEntries((e) => [...e, { kind: 'question', text: topic.title }, { kind: 'answer', topic, others: [], hits: [], sure: true }]);
  }

  const firstName = userName.split(' ')[0];

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => {
            setLoadError(null);
            setOpen(true);
          }}
          aria-label="ถามวิธีใช้งาน"
          title="ถามวิธีใช้งาน"
          className="fixed bottom-5 right-5 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-slate-900 text-white shadow-[0_8px_24px_rgba(15,23,42,0.28)] transition hover:scale-105 hover:bg-slate-800 active:scale-95 print:hidden md:bottom-6 md:right-6"
        >
          <MessageCircleQuestion className="h-6 w-6" />
        </button>
      )}

      {open && (
        <div
          role="dialog"
          aria-label="ถามวิธีใช้งาน"
          className="fixed inset-x-0 bottom-0 z-50 flex h-[85dvh] flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-[0_20px_60px_rgba(15,23,42,0.25)] print:hidden sm:inset-x-auto sm:bottom-6 sm:right-6 sm:h-[min(620px,calc(100dvh-48px))] sm:w-[400px] sm:rounded-3xl"
        >
          <div className="flex items-center gap-3 border-b border-slate-100 px-4 py-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-900 text-white">
              <MessageCircleQuestion className="h-[18px] w-[18px]" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[15px] font-semibold text-slate-900">ถามวิธีใช้งาน</div>
              <div className="text-[11.5px] text-slate-500">ตอบจากคู่มือการใช้งาน K Tec ERP</div>
            </div>
            {entries.length > 0 && (
              <button
                type="button"
                onClick={() => setEntries([])}
                title="เริ่มใหม่"
                aria-label="เริ่มใหม่"
                className="rounded-full p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              title="ปิด"
              aria-label="ปิด"
              className="rounded-full p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div ref={scrollRef} className="relative flex-1 space-y-4 overflow-y-auto px-4 py-4">
            <div className="rounded-2xl rounded-tl-md bg-slate-100 px-3.5 py-3 text-[13.5px] leading-relaxed text-slate-700">
              สวัสดีครับคุณ{firstName} พิมพ์สิ่งที่อยากทำได้เลย เช่น “เปิดใบสั่งซื้อยังไง” แล้วจะได้ขั้นตอนจากคู่มือ ว่ากดเมนูไหน ปุ่มไหน และใครเป็นคนทำ
            </div>

            {entries.length === 0 && (
              <div className="flex flex-wrap gap-1.5">
                {starters.map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={!index}
                    onClick={() => ask(q)}
                    className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-[12.5px] text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}

            {entries.map((entry, i) =>
              entry.kind === 'question' ? (
                <div key={i} data-question className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-tr-md bg-slate-900 px-3.5 py-2 text-[13.5px] text-white">{entry.text}</div>
                </div>
              ) : entry.kind === 'answer' ? (
                <AnswerCard
                  key={i}
                  topic={entry.topic}
                  others={entry.others}
                  hits={entry.hits}
                  sure={entry.sure}
                  next={entry.topic.nextId ? byId.get(entry.topic.nextId) : undefined}
                  onOpen={openTopic}
                />
              ) : (
                <div key={i} className="space-y-2.5">
                  <div className="rounded-2xl rounded-tl-md bg-slate-100 px-3.5 py-3 text-[13.5px] leading-relaxed text-slate-700">
                    ยังไม่พบเรื่องนี้ในคู่มือ จึงไม่ตอบเดาให้ ลองพิมพ์ชื่อเมนู ชื่อปุ่ม หรือชื่อเอกสาร เช่น “ใบขอซื้อ” “รับของ” “ใบสำคัญจ่าย” ถ้ายังไม่เจอ ให้ถามผู้ดูแลระบบ
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {starters.slice(0, 4).map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => ask(q)}
                        className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-[12.5px] text-slate-700 transition hover:border-slate-300 hover:bg-slate-50"
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                </div>
              ),
            )}

            {!index && !loadError && (
              <div className="flex items-center gap-2 text-[12.5px] text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin" /> กำลังเปิดคู่มือ…
              </div>
            )}
            {loadError && <div className="rounded-xl bg-rose-50 px-3 py-2 text-[12.5px] text-rose-700">{loadError}</div>}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              ask(input);
            }}
            className="flex items-end gap-2 border-t border-slate-100 px-3 py-3"
          >
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  ask(input);
                }
              }}
              rows={1}
              maxLength={MAX_QUESTION_CHARS}
              placeholder="พิมพ์คำถาม เช่น รับของหน้างานยังไง"
              className="max-h-28 min-h-[40px] flex-1 resize-none rounded-2xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[14px] text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-slate-400 focus:bg-white"
            />
            <button
              type="submit"
              disabled={!input.trim() || !index}
              aria-label="ถาม"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-900 text-white transition hover:bg-slate-800 disabled:bg-slate-300"
            >
              <ArrowUp className="h-[18px] w-[18px]" />
            </button>
          </form>
          <div className="flex items-center justify-center gap-1 pb-2 text-[11px] text-slate-400">
            <BookOpen className="h-3 w-3" /> ดูคู่มือฉบับเต็มที่ ตั้งค่า › คู่มือการใช้งาน
          </div>
        </div>
      )}
    </>
  );
}
