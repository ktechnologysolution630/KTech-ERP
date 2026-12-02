'use client';

import { useId, useRef, useState } from 'react';
import { codeStartsWith, filterBySearch, looksLikeCode } from '@/lib/search-match';
import { useFloatingList } from './use-floating-list';

export interface SkuOption {
  id: string;
  sku: string;
  name: string;
  unit: string;
  /** Small label after the name, e.g. where the entry comes from */
  tag?: string;
}

const MAX_SHOWN = 100;

/**
 * SKU box that suggests items from the register as you type. A code is matched from its start,
 * so "10" lists only group 10 (10-003-274, 10-005-001 ...) and "10-003" narrows further; a name
 * typed instead searches names. Picking an entry calls `onPick`; any other text stays as typed.
 */
export function SkuCombobox({
  items,
  value,
  onType,
  onPick,
  placeholder = 'กรอกรหัส SKU',
  required,
  ariaLabel,
  className = '',
}: {
  items: SkuOption[];
  value: string;
  onType: (text: string) => void;
  onPick: (item: SkuOption) => void;
  placeholder?: string;
  required?: boolean;
  ariaLabel?: string;
  className?: string;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const listStyle = useFloatingList(boxRef, open, 280);

  const q = value.trim();
  const all = !q
    ? items
    : looksLikeCode(q)
      ? items.filter((it) => codeStartsWith(it.sku, q))
      : filterBySearch(items, q, (it) => `${it.sku} ${it.name}`);
  const sorted = [...all].sort((a, b) => a.sku.localeCompare(b.sku, 'en', { numeric: true }));
  const matches = sorted.slice(0, MAX_SHOWN);
  const exact = items.some((it) => it.sku.toLowerCase() === q.toLowerCase());

  const pick = (it: SkuOption) => {
    onPick(it);
    setOpen(false);
  };

  return (
    <div ref={boxRef} className={`relative ${className}`}>
      <input
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-label={ariaLabel}
        aria-activedescendant={open && matches[active] ? `${listId}-${active}` : undefined}
        value={value}
        required={required}
        placeholder={placeholder}
        autoComplete="off"
        onChange={(e) => {
          onType(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        // Let a click on an option land before the list closes
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setActive((a) => Math.min(a + 1, matches.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter' && open && matches[active]) {
            e.preventDefault();
            pick(matches[active]);
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
        className="w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs focus:border-brand focus:outline-none"
      />
      {open && !(exact && matches.length === 1) && (
        <ul id={listId} role="listbox" style={listStyle} className="z-[60] w-max overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 text-xs shadow-lg">
          {matches.length === 0 ? (
            <li className="px-3 py-2 text-slate-500">{items.length === 0 ? 'ยังไม่มีวัสดุในทะเบียน' : 'ไม่พบในทะเบียน — กรอกชื่อแล้วเลือกหมวด ระบบจะออกรหัสต่อท้ายหมวดให้'}</li>
          ) : (
            <>
              {q && (
                <li role="presentation" className="px-3 pb-1 pt-0.5 text-[11px] text-slate-400">
                  พบ {all.length.toLocaleString('th-TH')} รายการ{all.length > MAX_SHOWN ? ` (แสดง ${MAX_SHOWN} รายการแรก พิมพ์รหัสต่อเพื่อกรอง)` : ''}
                </li>
              )}
              {matches.map((it, i) => (
                <li
                  key={it.id}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={it.sku === value}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(it)}
                  onMouseEnter={() => setActive(i)}
                  className={`cursor-pointer px-3 py-1.5 ${i === active ? 'bg-blue-50' : ''} ${it.sku === value ? 'font-semibold text-brand' : 'text-slate-700'}`}
                >
                  <span className="font-mono text-[11px] text-slate-500">{it.sku}</span> {it.name} <span className="text-[11px] text-slate-400">({it.unit})</span>
                  {it.tag && <span className="ml-1 rounded bg-slate-100 px-1 text-[10px] text-slate-500">{it.tag}</span>}
                </li>
              ))}
            </>
          )}
        </ul>
      )}
    </div>
  );
}
