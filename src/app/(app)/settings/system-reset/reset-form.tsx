'use client';

import { useMemo, useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Trash2 } from 'lucide-react';
import { type SystemResetPreview } from '@/server/services/system-reset';
import { resetSystemAction } from './actions';

const n = (v: number) => v.toLocaleString('th-TH');

/**
 * The kinds to clear, each with a tick box. Ticking a kind ticks the kinds it cannot be left without; unticking one
 * unticks the kinds that need it. The words must be typed exactly before anything goes.
 */
export function ResetForm({ preview, confirmWords, children }: { preview: SystemResetPreview; confirmWords: string; children?: ReactNode }) {
  const router = useRouter();
  const groups = preview.groups;
  const byKey = useMemo(() => new Map(groups.map((g) => [g.key, g])), [groups]);
  const neededBy = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const g of groups) for (const r of g.requires) m.set(r, [...(m.get(r) ?? []), g.key]);
    return m;
  }, [groups]);

  const [checked, setChecked] = useState<Set<string>>(() => new Set(groups.map((g) => g.key)));
  const [resetNumbers, setResetNumbers] = useState(true);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  /** A kind and, followed through, the kinds along one direction of the links */
  const reach = (start: string, next: (k: string) => string[]) => {
    const out = new Set<string>();
    const visit = (k: string) => {
      if (out.has(k)) return;
      out.add(k);
      next(k).forEach(visit);
    };
    visit(start);
    return out;
  };
  const toggle = (key: string, on: boolean) =>
    setChecked((prev) => {
      const s = new Set(prev);
      if (on) reach(key, (k) => byKey.get(k)?.requires ?? []).forEach((k) => s.add(k));
      else reach(key, (k) => neededBy.get(k) ?? []).forEach((k) => s.delete(k));
      return s;
    });

  const all = groups.length > 0 && groups.every((g) => checked.has(g.key));
  const picked = groups.filter((g) => checked.has(g.key));
  const records = picked.reduce((s, g) => s + g.count, 0);
  const files = picked.reduce((s, g) => s + g.files, 0);
  const counters = all || groups.length === 0 ? preview.counters : picked.reduce((s, g) => s + g.counters, 0);
  const nothing = picked.length === 0 && !(resetNumbers && counters > 0);

  const reset = () => {
    setError(null);
    startTransition(async () => {
      const r = await resetSystemAction(typed, { keys: picked.map((g) => g.key), resetNumbers, all: all || groups.length === 0 });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      const total = r.result.documents.reduce((s, d) => s + d.count, 0);
      setDone(`ลบแล้ว ${n(total)} รายการ${r.result.counters > 0 ? ` และเลขที่เอกสาร ${n(r.result.counters)} ตัวนับเริ่มนับใหม่` : ''}`);
      setTyped('');
      router.refresh();
    });
  };

  return (
    <>
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-bold text-slate-900">สิ่งที่จะถูกลบ</h2>
          {groups.length > 0 && (
            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={all}
                onChange={(e) => setChecked(e.target.checked ? new Set(groups.map((g) => g.key)) : new Set())}
                disabled={pending}
                className="h-4 w-4 rounded"
              />
              เลือกทั้งหมด
            </label>
          )}
        </div>
        {groups.length === 0 ? (
          <p className="mt-2 text-xs text-slate-500">ไม่มีเอกสารในระบบ</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100 text-xs">
            {groups.map((g) => {
              const on = checked.has(g.key);
              const needs = g.requires.map((k) => byKey.get(k)?.label).filter(Boolean);
              return (
                <li key={g.key}>
                  <label className={`flex cursor-pointer items-start gap-2.5 py-2 ${on ? '' : 'text-slate-400'}`}>
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={(e) => toggle(g.key, e.target.checked)}
                      disabled={pending}
                      aria-label={g.label}
                      className="mt-0.5 h-4 w-4 shrink-0 rounded"
                    />
                    <span className="min-w-0 flex-1">
                      <span className={on ? 'text-slate-900' : ''}>{g.label}</span>
                      {g.hint && <span className="block text-[11px] text-slate-500">{g.hint}</span>}
                      {needs.length > 0 && <span className="block text-[11px] text-amber-700">ต้องลบพร้อมกับ: {needs.join(', ')}</span>}
                    </span>
                    <b className="shrink-0">{n(g.count)} รายการ</b>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        {files > 0 && <p className="mt-2 text-xs text-slate-500">ไฟล์แนบของเอกสารที่เลือก {n(files)} ไฟล์ และรายการบัญชีที่เกิดจากเอกสารเหล่านี้ จะถูกลบไปด้วย</p>}
        <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-lg bg-slate-50 p-2.5 text-xs">
          <input type="checkbox" checked={resetNumbers} onChange={(e) => setResetNumbers(e.target.checked)} disabled={pending} className="mt-0.5 h-4 w-4 shrink-0 rounded" />
          <span>
            <span className="font-medium text-slate-900">เริ่มเลขที่เอกสารใหม่</span>
            <span className="block text-slate-500">
              {all || groups.length === 0 ? 'เลขที่เอกสารทุกชนิด' : 'เฉพาะชนิดเอกสารที่ติ๊กไว้'} กลับไปเริ่มที่ 0001 ({n(counters)} ตัวนับ)
            </span>
          </span>
        </label>
      </section>

      {children}

      <section className="space-y-3 rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-800">
        <p className="text-sm font-bold">ลบถาวร กู้คืนไม่ได้</p>
        <p>ก่อนกดบนระบบจริง ควรสำรองฐานข้อมูลไว้ก่อน (เช่น สร้าง branch สำรองใน Neon)</p>
        {!nothing && (
          <p className="font-medium">
            จะลบ {n(picked.length)} ชนิด รวม {n(records)} รายการ{resetNumbers && counters > 0 ? ` และเริ่มเลขที่เอกสารใหม่ ${n(counters)} ตัวนับ` : ''}
          </p>
        )}
        <label className="block">
          <span className="mb-1 block font-medium">
            พิมพ์ <b>&quot;{confirmWords}&quot;</b> เพื่อยืนยัน
          </span>
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            disabled={pending || nothing}
            aria-label="ข้อความยืนยันการล้างข้อมูล"
            className="w-full rounded-lg border border-red-200 bg-white px-3 py-2 text-slate-900 focus:border-red-500 focus:outline-none"
          />
        </label>
        {error && (
          <p role="alert" className="font-medium text-red-700">
            {error}
          </p>
        )}
        {done && (
          <p role="status" className="font-semibold text-emerald-700">
            {done}
          </p>
        )}
        <button
          type="button"
          onClick={reset}
          disabled={pending || nothing || typed.trim() !== confirmWords}
          className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 font-semibold text-white hover:bg-red-700 disabled:opacity-50"
        >
          <Trash2 className="h-4 w-4" /> {pending ? 'กำลังลบ...' : all ? 'ล้างข้อมูลทั้งระบบ' : 'ลบรายการที่เลือก'}
        </button>
      </section>
    </>
  );
}
