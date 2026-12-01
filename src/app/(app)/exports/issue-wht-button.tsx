'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { issueMissingWhtCertAction } from './actions';

/** ออก 50 ทวิ for a paid PV that has tax withheld but no certificate yet */
export function IssueWhtButton({ pvId }: { pvId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const r = await issueMissingWhtCertAction(pvId);
            if (!r.ok) setError(r.error);
            else router.refresh();
          })
        }
        className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
      >
        {pending ? 'กำลังออก…' : 'ออก 50 ทวิ'}
      </button>
      {error && <span className="text-[11px] text-red-600">{error}</span>}
    </span>
  );
}
