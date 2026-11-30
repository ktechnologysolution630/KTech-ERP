'use client';

import React, { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Check, Copy, Eye, EyeOff, ExternalLink, KeyRound, Pencil, Plus, RefreshCw, Search, Trash2, UserMinus, X } from 'lucide-react';
import type { VaultEntryDto, VaultLogDto, VaultMemberDto } from '@/server/services/vault';
import { deleteVaultEntryAction, revealVaultEntryAction, saveVaultEntryAction, setVaultMemberAction } from './actions';
import { filterBySearch } from '@/lib/search-match';
import { SearchSelect } from '@/components/search-select';
import { StretchTabs } from '@/components/stretch-tabs';

type Tab = 'entries' | 'members' | 'log';

const dateTime = (iso: string) =>
  new Date(iso).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' });

const ACTION_LABEL: Record<string, string> = {
  CREATE: 'เพิ่มรายการ',
  UPDATE: 'แก้ไขรายการ',
  UPDATE_PASSWORD: 'เปลี่ยนรหัสผ่าน',
  DELETE: 'ลบรายการ',
  VIEW: 'เปิดดูรหัสผ่าน',
  COPY: 'คัดลอกรหัสผ่าน',
  GRANT: 'ให้สิทธิ์',
  REVOKE: 'ถอนสิทธิ์',
};

/** How long a revealed password stays on screen */
const HIDE_AFTER_MS = 30_000;

function generatePassword(length = 16): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%&*?';
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

/** A copy of the record without one key */
function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

/** Full href for a stored address typed without a scheme */
const hrefOf = (url: string) => (/^https?:\/\//i.test(url) ? url : `https://${url}`);

export function VaultClient({
  entries,
  manager,
  members,
  candidates,
  log,
}: {
  entries: VaultEntryDto[];
  manager: boolean;
  members: VaultMemberDto[];
  candidates: { id: string; label: string }[];
  log: VaultLogDto[];
}) {
  const [tab, setTab] = useState<Tab>('entries');
  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4 text-sm text-slate-800 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="flex items-center gap-2 text-lg font-bold text-slate-900">
          <KeyRound className="h-5 w-5 text-brand" /> คลังรหัสผ่าน
        </h1>
        {manager && (
          <StretchTabs<Tab>
            ariaLabel="มุมมองคลังรหัสผ่าน"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'entries', label: 'รายการ' },
              { value: 'members', label: 'ผู้มีสิทธิ์' },
              { value: 'log', label: 'ประวัติการใช้งาน' },
            ]}
          />
        )}
      </div>
      {tab === 'entries' && <EntryList entries={entries} />}
      {tab === 'members' && manager && <MemberPanel members={members} candidates={candidates} />}
      {tab === 'log' && manager && <LogPanel log={log} />}
    </div>
  );
}

interface FormState {
  id: string | null;
  title: string;
  category: string;
  url: string;
  username: string;
  password: string;
  notes: string;
}

const EMPTY: FormState = { id: null, title: '', category: '', url: '', username: '', password: '', notes: '' };

function EntryList({ entries }: { entries: VaultEntryDto[] }) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [form, setForm] = useState<FormState | null>(null);
  const [revealed, setRevealed] = useState<Record<string, { password: string; notes: string }>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const categories = useMemo(() => [...new Set(entries.map((e) => e.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'th')), [entries]);
  const shown = useMemo(
    () => filterBySearch(category ? entries.filter((e) => e.category === category) : entries, query, (e) => `${e.title} ${e.category} ${e.url} ${e.username}`),
    [entries, query, category],
  );

  const flash = (key: string) => {
    setCopied(key);
    setTimeout(() => setCopied((c) => (c === key ? null : c)), 1500);
  };

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      flash(key);
    } catch {
      setError('คัดลอกไม่ได้ เบราว์เซอร์ไม่อนุญาตให้เข้าถึงคลิปบอร์ด');
    }
  };

  const toggleReveal = (e: VaultEntryDto) => {
    if (revealed[e.id]) {
      setRevealed((r) => without(r, e.id));
      return;
    }
    setError(null);
    startTransition(async () => {
      const res = await revealVaultEntryAction(e.id, 'VIEW');
      if (!res.ok) return setError(res.error);
      setRevealed((r) => ({ ...r, [e.id]: { password: res.password, notes: res.notes } }));
      setTimeout(() => setRevealed((r) => without(r, e.id)), HIDE_AFTER_MS);
    });
  };

  const copyPassword = (e: VaultEntryDto) => {
    setError(null);
    startTransition(async () => {
      const res = await revealVaultEntryAction(e.id, 'COPY');
      if (!res.ok) return setError(res.error);
      await copyText(res.password, `pw-${e.id}`);
    });
  };

  const startEdit = (e: VaultEntryDto) => {
    setError(null);
    startTransition(async () => {
      // Notes are encrypted, so they are fetched (and logged) only when the entry is opened for editing
      const res = e.hasNotes ? await revealVaultEntryAction(e.id, 'VIEW') : { ok: true as const, password: '', notes: '' };
      if (!res.ok) return setError(res.error);
      setForm({ id: e.id, title: e.title, category: e.category, url: e.url, username: e.username, password: '', notes: res.notes });
    });
  };

  const save = () => {
    if (!form) return;
    setError(null);
    startTransition(async () => {
      const { id, ...input } = form;
      const res = await saveVaultEntryAction(id, input);
      if (!res.ok) return setError(res.error);
      setForm(null);
      if (id) setRevealed((r) => without(r, id));
      router.refresh();
    });
  };

  const remove = (e: VaultEntryDto) => {
    if (!window.confirm(`ลบ "${e.title}" ออกจากคลังรหัสผ่านใช่หรือไม่? กู้คืนไม่ได้`)) return;
    startTransition(async () => {
      const res = await deleteVaultEntryAction(e.id);
      if (!res.ok) setError(res.error);
      else router.refresh();
    });
  };

  const field = (key: keyof Omit<FormState, 'id'>) => ({
    value: form?.[key] ?? '',
    onChange: (ev: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((f) => (f ? { ...f, [key]: ev.target.value } : f)),
  });

  return (
    <>
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setForm({ ...EMPTY })}
          className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-white hover:bg-brand-hover"
        >
          <Plus className="h-4 w-4" /> เพิ่มรหัสผ่าน
        </button>
      </div>

      {form && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">{form.id ? 'แก้ไขรายการ' : 'เพิ่มรหัสผ่าน'}</h2>
            <button type="button" onClick={() => setForm(null)} className="text-slate-400 hover:text-slate-600" title="ปิด">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="block text-xs">
              <span className="font-semibold text-slate-700">ชื่อระบบ / เว็บไซต์ *</span>
              <input autoFocus {...field('title')} placeholder="เช่น ธนาคารกสิกร K-Biz" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </label>
            <label className="block text-xs">
              <span className="font-semibold text-slate-700">หมวด</span>
              <input {...field('category')} list="vault-categories" placeholder="เช่น ธนาคาร, อีเมล, ภาษี" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <datalist id="vault-categories">
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </label>
            <label className="block text-xs">
              <span className="font-semibold text-slate-700">ลิงก์เข้าระบบ</span>
              <input {...field('url')} placeholder="https://" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </label>
            <label className="block text-xs">
              <span className="font-semibold text-slate-700">ชื่อผู้ใช้ / อีเมล</span>
              <input {...field('username')} autoComplete="off" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </label>
            <label className="block text-xs md:col-span-2">
              <span className="font-semibold text-slate-700">รหัสผ่าน {form.id ? '(เว้นว่างไว้ถ้าไม่เปลี่ยน)' : '*'}</span>
              <div className="mt-1 flex gap-2">
                <input {...field('password')} type="text" autoComplete="new-password" spellCheck={false} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm" />
                <button
                  type="button"
                  onClick={() => setForm((f) => (f ? { ...f, password: generatePassword() } : f))}
                  className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> สุ่มรหัส
                </button>
              </div>
            </label>
            <label className="block text-xs md:col-span-2">
              <span className="font-semibold text-slate-700">หมายเหตุ</span>
              <textarea {...field('notes')} rows={3} placeholder="เช่น คำถามกันลืม, เบอร์รับ OTP" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </label>
          </div>
          {error && <p className="mt-2 text-xs font-semibold text-red-600">{error}</p>}
          <div className="mt-3 flex justify-end">
            <button
              type="button"
              disabled={pending || !form.title.trim() || (!form.id && !form.password)}
              onClick={save}
              className="rounded-lg bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
            >
              {pending ? 'กำลังบันทึก...' : 'บันทึก'}
            </button>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-3">
          <Search className="h-4 w-4 text-slate-400" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ค้นหาชื่อระบบ ลิงก์ หรือชื่อผู้ใช้" className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
          {categories.length > 0 && (
            <select value={category} onChange={(e) => setCategory(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1 text-xs">
              <option value="">ทุกหมวด</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          )}
        </div>
        {!form && error && <p className="px-4 pt-2 text-xs font-semibold text-red-600">{error}</p>}
        {shown.length === 0 ? (
          <div className="px-4 py-12 text-center text-xs text-slate-500">{entries.length === 0 ? 'ยังไม่มีรหัสผ่าน กด "เพิ่มรหัสผ่าน" เพื่อเริ่ม' : 'ไม่พบรายการที่ค้นหา'}</div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {shown.map((e) => {
              const open = revealed[e.id];
              return (
                <li key={e.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-900">{e.title}</span>
                        {e.category && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">{e.category}</span>}
                      </div>
                      {e.url && (
                        <a href={hrefOf(e.url)} target="_blank" rel="noopener noreferrer" className="mt-0.5 flex max-w-full items-center gap-1 truncate text-xs text-brand hover:underline">
                          <ExternalLink className="h-3 w-3 shrink-0" /> <span className="truncate">{e.url}</span>
                        </a>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <button type="button" onClick={() => startEdit(e)} disabled={pending} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title="แก้ไข">
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button type="button" onClick={() => remove(e)} disabled={pending} className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600" title="ลบ">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    <div className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-1.5">
                      <span className="shrink-0 text-[11px] text-slate-500">ผู้ใช้</span>
                      <span className="min-w-0 flex-1 truncate font-mono text-xs">{e.username || '-'}</span>
                      {e.username && (
                        <button type="button" onClick={() => copyText(e.username, `u-${e.id}`)} className="rounded p-1 text-slate-400 hover:bg-white hover:text-slate-700" title="คัดลอกชื่อผู้ใช้">
                          {copied === `u-${e.id}` ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-1.5">
                      <span className="shrink-0 text-[11px] text-slate-500">รหัส</span>
                      <span className="min-w-0 flex-1 truncate font-mono text-xs">{open ? open.password : '••••••••••'}</span>
                      <button type="button" onClick={() => toggleReveal(e)} disabled={pending} className="rounded p-1 text-slate-400 hover:bg-white hover:text-slate-700" title={open ? 'ซ่อน' : 'แสดงรหัสผ่าน'}>
                        {open ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                      <button type="button" onClick={() => copyPassword(e)} disabled={pending} className="rounded p-1 text-slate-400 hover:bg-white hover:text-slate-700" title="คัดลอกรหัสผ่าน">
                        {copied === `pw-${e.id}` ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>
                  {open?.notes && <p className="mt-2 whitespace-pre-wrap rounded-lg bg-amber-50 px-3 py-2 text-xs text-slate-700">{open.notes}</p>}
                  <p className="mt-1.5 text-[11px] text-slate-400">
                    แก้ไขล่าสุด {dateTime(e.updatedAt)} · {e.updatedByName}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}

function MemberPanel({ members, candidates }: { members: VaultMemberDto[]; candidates: { id: string; label: string }[] }) {
  const router = useRouter();
  const [userId, setUserId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const set = (id: string, allowed: boolean) => {
    setError(null);
    startTransition(async () => {
      const res = await setVaultMemberAction(id, allowed);
      if (!res.ok) return setError(res.error);
      setUserId('');
      router.refresh();
    });
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="border-b border-slate-100 px-4 py-3">
        <p className="text-xs text-slate-600">ผู้ดูแลระบบ (Admin) เปิดคลังได้เสมอ คนอื่นต้องได้รับสิทธิ์จากรายการนี้</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <SearchSelect value={userId} onChange={(e) => setUserId(e.target.value)} className="min-w-[16rem] flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm">
            <option value="">เลือกผู้ใช้งาน</option>
            {candidates.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </SearchSelect>
          <button
            type="button"
            disabled={pending || !userId}
            onClick={() => set(userId, true)}
            className="flex items-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
          >
            <Plus className="h-4 w-4" /> ให้สิทธิ์
          </button>
        </div>
        {error && <p className="mt-2 text-xs font-semibold text-red-600">{error}</p>}
      </div>
      {members.length === 0 ? (
        <div className="px-4 py-10 text-center text-xs text-slate-500">ยังไม่ได้ให้สิทธิ์ใคร</div>
      ) : (
        <ul className="divide-y divide-slate-100">
          {members.map((m) => (
            <li key={m.userId} className="flex items-center justify-between gap-2 px-4 py-2.5">
              <div className="min-w-0">
                <div className="font-medium text-slate-900">{m.name}</div>
                <div className="truncate text-xs text-slate-500">
                  {m.email} · ได้สิทธิ์ {dateTime(m.grantedAt)}
                </div>
              </div>
              <button
                type="button"
                disabled={pending}
                onClick={() => window.confirm(`ถอนสิทธิ์ ${m.name} ใช่หรือไม่?`) && set(m.userId, false)}
                className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:border-red-200 hover:bg-red-50 hover:text-red-600"
              >
                <UserMinus className="h-3.5 w-3.5" /> ถอนสิทธิ์
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function LogPanel({ log }: { log: VaultLogDto[] }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
      {log.length === 0 ? (
        <div className="px-4 py-10 text-center text-xs text-slate-500">ยังไม่มีประวัติ</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-2 text-left font-medium">เวลา</th>
                <th className="px-4 py-2 text-left font-medium">ผู้ใช้</th>
                <th className="px-4 py-2 text-left font-medium">ทำอะไร</th>
                <th className="px-4 py-2 text-left font-medium">รายการ / ผู้ใช้ที่เกี่ยวข้อง</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {log.map((l) => (
                <tr key={l.id}>
                  <td className="whitespace-nowrap px-4 py-2 text-slate-500">{dateTime(l.at)}</td>
                  <td className="px-4 py-2">{l.userName}</td>
                  <td className="px-4 py-2">{ACTION_LABEL[l.action] ?? l.action}</td>
                  <td className="px-4 py-2 text-slate-600">{l.title}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
