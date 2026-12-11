/**
 * A change counter for live updates (อัปเดตเรียลไทม์). Every logged action, comment, attachment and
 * notification bumps it; open pages ask /api/live for it every few seconds and reload their data
 * (router.refresh, which keeps what is typed in forms) when it moves. Kept in the server's memory: the
 * app runs as one server process (Render, or one Docker container), so no database round trip is
 * needed. A restart starts a new boot id, which open pages also take as a change.
 */
const state = globalThis as typeof globalThis & { __ktecLive?: { boot: string; n: number } };

function live() {
  state.__ktecLive ??= { boot: Date.now().toString(36), n: 0 };
  return state.__ktecLive;
}

/** The current version, opaque to the page */
export function liveVersion(): string {
  const s = live();
  return `${s.boot}.${s.n}`;
}

/**
 * Marks that data changed. Called inside a transaction, so it bumps once now and once more shortly
 * after: a page that reloads before the transaction commits reloads again and sees the result.
 */
export function bumpLive(): void {
  live().n++;
  setTimeout(() => {
    live().n++;
  }, 1500).unref?.();
}
