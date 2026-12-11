'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';

const POLL_MS = 5_000;

/**
 * อัปเดตข้อมูลเรียลไทม์: asks the server every few seconds whether anything changed (an approval, a new
 * document, a comment, an attachment) and reloads the page's data when it did, without pressing reload.
 * router.refresh re-renders the server parts only, so what is typed in a form stays. Paused while the
 * tab is hidden; checks at once when it comes back.
 */
export function LiveRefresh() {
  const router = useRouter();
  const last = useRef<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let busy = false;
    const check = async () => {
      if (busy || stopped || document.visibilityState !== 'visible') return;
      busy = true;
      try {
        const res = await fetch('/api/live', { cache: 'no-store' });
        if (!res.ok) return;
        const { v } = (await res.json()) as { v: string };
        if (last.current !== null && v !== last.current) router.refresh();
        last.current = v;
      } catch {
        // offline or the server is waking up: try again on the next tick
      } finally {
        busy = false;
      }
    };
    void check();
    const timer = setInterval(check, POLL_MS);
    const onVisible = () => void check();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [router]);

  return null;
}
