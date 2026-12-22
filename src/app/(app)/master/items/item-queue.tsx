'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { UNSORTED_CATEGORY, type DetectedItemType } from '@/domain/item-classify';
import { ITEM_GROUPS, groupOfItemCode, groupsOfCategory } from '@/domain/item-groups';
import { STOCK_CATEGORIES } from '@/domain/stock';
import { fileQueuedItemAction, moveAutoFiledItemAction, skipQueuedItemAction } from '../actions';

export interface QueueRow {
  lineId: string;
  name: string;
  unitName: string;
  /** Work category the requester put it under */
  category: string | null;
  prId: string;
  prNumbers: string[];
  /** Where the name might belong; only a starting point for the person choosing */
  guess: DetectedItemType | null;
}

export interface AutoFiledRow {
  id: string;
  code: string;
  name: string;
  unitName: string;
  prNumber: string | null;
}

const field = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-brand focus:outline-none';

/** Every group, under its category */
function GroupSelect({ value, onChange, label }: { value: string; onChange: (code: string) => void; label: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} className={field}>
      <option value="">— เลือกหมวด / กลุ่ม —</option>
      {STOCK_CATEGORIES.map((c) => {
        const groups = groupsOfCategory(c);
        return groups.length === 0 ? null : (
          <optgroup key={c} label={c}>
            {groups.map((g) => (
              <option key={g.code} value={g.code}>
                {g.code} {g.name}
              </option>
            ))}
          </optgroup>
        );
      })}
    </select>
  );
}

/** New materials from PRs: those waiting for a group, and those the system filed by itself lately */
export function ItemQueue({ queue, autoFiled }: { queue: QueueRow[]; autoFiled: AutoFiledRow[] }) {
  const router = useRouter();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  const run = (fn: () => Promise<{ ok: true; code: string | null; existing: boolean } | { ok: false; error: string }>, done: (code: string | null, existing: boolean) => string) => {
    setMessage(null);
    startTransition(async () => {
      try {
        const r = await fn();
        setMessage(r.ok ? { ok: true, text: done(r.code, r.existing) } : { ok: false, text: r.error });
        if (r.ok) router.refresh();
      } catch {
        setMessage({ ok: false, text: 'บันทึกไม่สำเร็จ กรุณาตรวจสอบการเชื่อมต่อแล้วลองใหม่' });
      }
    });
  };

  if (queue.length === 0 && autoFiled.length === 0 && !message) return null;

  return (
    <section id="item-queue" className="scroll-mt-20 rounded-xl border border-slate-200 bg-white" aria-label="วัสดุใหม่จาก PR">
      <h2 className="border-b border-slate-100 px-4 py-3 text-sm font-bold text-slate-900">
        วัสดุใหม่จาก PR รอจัดหมวด <span className={queue.length > 0 ? 'text-amber-700' : 'text-slate-500'}>({queue.length.toLocaleString('th-TH')})</span>
      </h2>
      {message && (
        <p role={message.ok ? 'status' : 'alert'} className={`px-4 pt-3 text-sm font-medium ${message.ok ? 'text-emerald-700' : 'text-red-600'}`}>
          {message.text}
        </p>
      )}
      {queue.length === 0 ? (
        <p className="px-4 py-3 text-sm text-slate-500">ไม่มีรายการรอจัดหมวด</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {queue.map((row) => (
            <QueueItem
              key={row.lineId}
              row={row}
              disabled={isPending}
              onFile={(input) =>
                run(
                  () => fileQueuedItemAction(row.lineId, input),
                  (code, existing) => (existing ? `"${input.name}" มีในทะเบียนแล้ว ผูก PR กับรหัส ${code} ให้แล้ว` : `เก็บ "${input.name}" เข้าทะเบียนแล้ว รหัส ${code}`),
                )
              }
              onSkip={() => {
                if (!window.confirm(`ไม่เก็บ "${row.name}" เข้าทะเบียนสินค้า?\n\nใบขอซื้อยังเดินต่อได้ตามปกติ`)) return;
                run(
                  () => skipQueuedItemAction(row.lineId),
                  () => `นำ "${row.name}" ออกจากคิวแล้ว`,
                );
              }}
            />
          ))}
        </ul>
      )}
      {autoFiled.length > 0 && (
        <details className="border-t border-slate-100">
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-slate-700 hover:text-brand">
            ระบบจัดเข้าทะเบียนให้แล้วใน 30 วัน ({autoFiled.length.toLocaleString('th-TH')})
          </summary>
          <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto border-t border-slate-100">
            {autoFiled.map((it) => (
              <AutoFiledItem
                key={`${it.id}:${it.code}`}
                item={it}
                disabled={isPending}
                onMove={(groupCode) =>
                  run(
                    () => moveAutoFiledItemAction(it.id, groupCode),
                    (code) => `ย้าย "${it.name}" แล้ว รหัสใหม่ ${code}`,
                  )
                }
              />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function QueueItem({
  row,
  disabled,
  onFile,
  onSkip,
}: {
  row: QueueRow;
  disabled: boolean;
  onFile: (input: { name: string; unitName: string; groupCode: string }) => void;
  onSkip: () => void;
}) {
  const guessed = ITEM_GROUPS.find((g) => g.category === row.guess?.category && g.name === row.guess?.group);
  const [name, setName] = useState(row.name);
  const [unitName, setUnitName] = useState(row.unitName);
  const [groupCode, setGroupCode] = useState(guessed?.code ?? '');

  return (
    <li className="grid grid-cols-1 gap-2 px-4 py-3 sm:grid-cols-[minmax(0,2fr)_7rem_minmax(0,2fr)_auto] sm:items-start">
      <div>
        <input value={name} onChange={(e) => setName(e.target.value)} aria-label="ชื่อสินค้า" className={field} />
        <p className="mt-1 text-xs text-slate-500">
          จาก{' '}
          <Link href={`/pr/${row.prId}`} className="font-medium text-brand hover:underline">
            {row.prNumbers[0]}
          </Link>
          {row.prNumbers.length > 1 && ` และอีก ${row.prNumbers.length - 1} ใบ`}
          {row.category && row.category !== UNSORTED_CATEGORY && ` · ผู้ขอเลือกหมวด ${row.category}`}
        </p>
      </div>
      <input value={unitName} onChange={(e) => setUnitName(e.target.value)} list="unit-options" aria-label={`หน่วยของ ${row.name}`} className={field} />
      <div>
        <GroupSelect value={groupCode} onChange={setGroupCode} label={`หมวดและกลุ่มของ ${row.name}`} />
        {guessed && groupCode === guessed.code && <p className="mt-1 text-xs text-amber-700">ระบบเดาจากชื่อ ตรวจก่อนบันทึก</p>}
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={disabled || !groupCode || !name.trim() || !unitName.trim()}
          onClick={() => onFile({ name: name.trim(), unitName: unitName.trim(), groupCode })}
          className="whitespace-nowrap rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          เก็บเข้าทะเบียน
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={onSkip}
          className="whitespace-nowrap rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-50"
        >
          ไม่เก็บ
        </button>
      </div>
    </li>
  );
}

function AutoFiledItem({ item, disabled, onMove }: { item: AutoFiledRow; disabled: boolean; onMove: (groupCode: string) => void }) {
  const current = groupOfItemCode(item.code)?.code ?? '';
  const [groupCode, setGroupCode] = useState(current);
  return (
    <li className="grid grid-cols-1 gap-2 px-4 py-2.5 text-sm sm:grid-cols-[6rem_minmax(0,2fr)_minmax(0,2fr)_auto] sm:items-center">
      <span className="font-medium">{item.code}</span>
      <span>
        {item.name} <span className="text-xs text-slate-500">({item.unitName}) จาก {item.prNumber}</span>
      </span>
      <GroupSelect value={groupCode} onChange={setGroupCode} label={`หมวดและกลุ่มของ ${item.name}`} />
      <button
        type="button"
        disabled={disabled || !groupCode || groupCode === current}
        onClick={() => onMove(groupCode)}
        className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-700 hover:border-brand hover:text-brand disabled:opacity-50"
      >
        ย้ายกลุ่ม
      </button>
    </li>
  );
}
