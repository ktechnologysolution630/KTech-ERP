'use client';

import { useState, useTransition } from 'react';

export function ApprovalBar({
  canApprove,
  approverHint,
  onApprove,
  onReject,
  requireOverrideReason = false,
  overrideRequired = false,
  overrideLabel = 'เหตุผลอนุมัติกรณีเกินยอด PO (ถ้ามี)',
  overridePlaceholder = 'ระบุเหตุผลกรณีจ่ายเกินยอด PO...',
  approveLockedHint,
  approveNote,
}: {
  canApprove: boolean;
  approverHint?: string;
  /** A returned string is a refusal to show (see messageOnRefusal) */
  onApprove: (overrideReason?: string) => Promise<void | string>;
  onReject: (reason: string) => Promise<void | string>;
  requireOverrideReason?: boolean;
  /** The approve button stays off until the reason is typed */
  overrideRequired?: boolean;
  overrideLabel?: string;
  overridePlaceholder?: string;
  /** Approve stays off and this says what to do first (e.g. a reason in the comment box) */
  approveLockedHint?: string;
  /** Shown under the hint, e.g. the reason that approving will record */
  approveNote?: string;
}) {
  const [showReject, setShowReject] = useState(false);
  const [reason, setReason] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!canApprove) {
    return approverHint ? (
      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
        {approverHint}
      </div>
    ) : null;
  }

  return (
    <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-slate-900">รอการอนุมัติจากคุณ</p>
          {approverHint && <p className="text-xs text-slate-600">{approverHint}</p>}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={pending || !!approveLockedHint || (overrideRequired && !overrideReason.trim())}
            title={approveLockedHint ?? (overrideRequired && !overrideReason.trim() ? 'ใส่เหตุผลก่อนจึงจะกดอนุมัติได้' : undefined)}
            onClick={() => {
              setError(null);
              startTransition(async () => {
                try {
                  const refusal = await onApprove(overrideReason || undefined);
                  if (refusal) setError(refusal);
                } catch {
                  // Refusals come back as a returned message; a throw here is unexpected and its text is hidden in production
                  setError('ทำรายการไม่สำเร็จ กรุณาลองใหม่');
                }
              });
            }}
            className="rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 text-sm font-medium disabled:opacity-50"
          >
            อนุมัติ
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => setShowReject((v) => !v)}
            className="rounded-lg bg-red-600 hover:bg-red-700 text-white px-4 py-2 text-sm font-medium disabled:opacity-50"
          >
            ตีกลับ
          </button>
        </div>
      </div>

      {approveLockedHint && (
        <a href="#comments" className="block rounded-lg border border-orange-300 bg-orange-50 px-3 py-2 text-xs font-medium text-orange-800">
          {approveLockedHint}
        </a>
      )}
      {approveNote && <p className="text-xs text-slate-700 whitespace-pre-wrap">{approveNote}</p>}

      {requireOverrideReason && (
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            {overrideLabel}
          </label>
          <input
            type="text"
            value={overrideReason}
            onChange={(e) => setOverrideReason(e.target.value)}
            placeholder={overridePlaceholder}
            required={overrideRequired}
            maxLength={2000}
            className={`w-full rounded-lg border bg-white px-3 py-1.5 text-xs ${overrideRequired && !overrideReason.trim() ? 'border-orange-400' : 'border-slate-300'}`}
          />
        </div>
      )}

      {showReject && (
        <div className="flex gap-2 pt-1">
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="ระบุเหตุผลที่ตีกลับ (จำเป็น)..."
            className="flex-1 rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs"
          />
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              if (!reason.trim()) {
                setError('กรุณาระบุเหตุผลที่ตีกลับ');
                return;
              }
              setError(null);
              startTransition(async () => {
                try {
                  const refusal = await onReject(reason);
                  if (refusal) {
                    setError(refusal);
                    return;
                  }
                  setShowReject(false);
                  setReason('');
                } catch {
                  // Refusals come back as a returned message; a throw here is unexpected and its text is hidden in production
                  setError('ทำรายการไม่สำเร็จ กรุณาลองใหม่');
                }
              });
            }}
            className="rounded-lg bg-red-700 text-white px-3 py-1.5 text-xs font-medium"
          >
            ยืนยันตีกลับ
          </button>
        </div>
      )}

      {error && <p className="text-xs text-red-600 font-medium">{error}</p>}
    </div>
  );
}
