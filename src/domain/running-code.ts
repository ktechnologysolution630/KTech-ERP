/**
 * Next running code for a master record (supplier V-001, customer C-001).
 * Follows the prefix most existing codes use, takes its highest number + 1
 * and keeps the same zero padding. Codes without a trailing number are ignored.
 */
export function nextRunningCode(existing: readonly string[], fallbackPrefix: string, width = 3): string {
  const groups = new Map<string, { count: number; max: number; width: number }>();
  for (const raw of existing) {
    const m = /^(.*?)(\d+)$/.exec(raw.trim());
    if (!m) continue;
    const [, prefix, digits] = m;
    const key = prefix.toUpperCase();
    const g = groups.get(key) ?? { count: 0, max: 0, width: 0 };
    g.count += 1;
    g.max = Math.max(g.max, Number(digits));
    g.width = Math.max(g.width, digits.length);
    groups.set(key, g);
  }
  let best: [string, { count: number; max: number; width: number }] | null = null;
  for (const entry of groups) {
    const fallbackWins = entry[0] === fallbackPrefix.toUpperCase();
    if (!best || entry[1].count > best[1].count || (entry[1].count === best[1].count && fallbackWins)) best = entry;
  }
  if (!best) return `${fallbackPrefix}${'1'.padStart(width, '0')}`;
  // Keep the prefix spelling of the existing codes (e.g. "V-" vs "v-")
  const sample = existing.map((c) => c.trim()).find((c) => c.toUpperCase().startsWith(best![0]) && /\d+$/.test(c))!;
  const prefix = sample.slice(0, best[0].length);
  const taken = new Set(existing.map((c) => c.trim().toUpperCase()));
  let n = best[1].max + 1;
  let code = `${prefix}${String(n).padStart(best[1].width, '0')}`;
  while (taken.has(code.toUpperCase())) code = `${prefix}${String(++n).padStart(best[1].width, '0')}`;
  return code;
}
