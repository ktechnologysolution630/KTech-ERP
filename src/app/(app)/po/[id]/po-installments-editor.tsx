'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { InstallmentEditor, type InstallmentRowState } from '@/components/installment-editor';
import { setPoInstallmentsAction } from '../actions';

const STARTER: InstallmentRowState[] = [
  { name: 'งวดที่ 1', percent: '30', condition: 'AFTER_DELIVERY', conditionNote: '' },
  { name: 'งวดที่ 2', percent: '30', condition: 'AFTER_DELIVERY', conditionNote: '' },
  { name: 'งวดที่ 3', percent: '30', condition: 'AFTER_DELIVERY', conditionNote: '' },
  { name: 'งวดสุดท้าย', percent: '10', condition: 'AFTER_DELIVERY', conditionNote: '' },
];

/** Finance's button and form to split an installment PO by % */
export function PoInstallmentsEditor({ poId, gross, current }: { poId: string; gross: string; current: InstallmentRowState[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<InstallmentRowState[]>(current.length ? current : STARTER);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 text-xs font-semibold"
      >
        {current.length ? 'แก้งวด (%)' : 'แบ่งงวด (%)'}
      </button>
    );
  }
  return (
    <div className="space-y-2">
      <InstallmentEditor rows={rows} onChange={setRows} grossTotal={gross} />
      {error && (
        <p role="alert" className="text-xs font-medium text-red-600">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50">
          ยกเลิก
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              setError(null);
              const r = await setPoInstallmentsAction(poId, rows.map((r) => ({ ...r, percent: Number(r.percent) })));
              if (!r.ok) return setError(r.error);
              setOpen(false);
              router.refresh();
            })
          }
          className="rounded-lg bg-blue-600 hover:bg-blue-700 text-white px-4 py-1.5 text-xs font-semibold disabled:opacity-60"
        >
          {pending ? 'กำลังบันทึก...' : 'บันทึกงวด'}
        </button>
      </div>
    </div>
  );
}
