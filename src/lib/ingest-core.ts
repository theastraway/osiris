/**
 * Pure helpers for the Ozzie ingest dispatcher (no I/O, no '@/' imports, so
 * `node --test tests/` can import them directly).
 *
 * Dec 12 2026, to-do bff4e24d. Why this exists:
 *  - cve/edgar used a STRING cursor (`id <= prev`), so "CVE-2026-9869" blocked every
 *    newer 5-6 digit id ("CVE-2026-140097" < "CVE-2026-9869" as strings) forever.
 *  - the list sources stored EVERY fetched key as seen, even the ones past PRE_CAP
 *    that were never sensed and the ones whose MIND write failed, so they were lost.
 * Now every source uses one seen-set, and a key is only marked seen once it was
 * actually handled (written, dropped as noise, skipped, or permanently rejected).
 */

/** One provenance source, the shape MIND's Featured-MIND gate requires. */
export interface ProvSource { source_url: string; title: string; publisher: string; publication_date?: string }

export interface IngestItem {
  key: string;            // stable dedupe key (CVE id, filing link, recall number, ...)
  title: string;
  content: string;
  tags: string[];
  provenance: ProvSource[]; // empty = no Tier-1/2 source → cannot enter the public @ozzie MIND
}

export const SEEN_MAX = 800;

/** Seen-set state string ("a|b|c", newest first) → keys. Old single-cursor values parse as one key. */
export function parseSeen(raw: string | undefined | null): string[] {
  return String(raw || '').split('|').map((s) => s.trim()).filter(Boolean);
}

/** New handled keys go first; dedupe; keep the newest `max`. */
export function nextSeen(prev: string[], handled: string[], max = SEEN_MAX): string {
  const out: string[] = []; const s = new Set<string>();
  for (const k of [...handled, ...prev]) { if (k && !s.has(k)) { s.add(k); out.push(k); } }
  return out.slice(0, max).join('|');
}

/** Items not yet seen, first occurrence of each key only. */
export function selectNew(items: IngestItem[], seen: Iterable<string>): IngestItem[] {
  const s = new Set(seen); const out: IngestItem[] = [];
  for (const it of items) { if (!it.key || s.has(it.key)) continue; s.add(it.key); out.push(it); }
  return out;
}

/**
 * How to treat a MIND write result.
 *  ok     → written
 *  retry  → transient or account-level (402 quota/credits, 408, 429, 5xx, network): stop the
 *           batch, leave the item unseen so the next run retries it
 *  reject → the document itself is refused (422 provenance, 400, 413...): mark seen, never loop
 */
export function classifyWrite(status: number): 'ok' | 'retry' | 'reject' {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 0 || status === 402 || status === 408 || status === 429 || status >= 500) return 'retry';
  return 'reject';
}

/** Short, secret-free error text from a MIND error body for the run log. */
export function errorSummary(status: number, body: string): string {
  let msg = '';
  try {
    const j = JSON.parse(body);
    const d = j?.detail ?? j;
    msg = typeof d === 'string' ? d : [d?.error || d?.code, d?.message].filter(Boolean).join(': ');
  } catch { msg = body; }
  return `${status} ${String(msg || '').replace(/\s+/g, ' ').trim()}`.slice(0, 160);
}

/**
 * True when every source carries what MIND's Featured-MIND provenance gate checks
 * (an http(s) source_url, a title and a publisher) and there is at least one.
 * postDocResult refuses locally when this is false, so a write that MIND would
 * reject with 422 never spends a request (to-do a11fbeb7, Dec 12 2026).
 */
export function hasProvenance(p: ProvSource[] | undefined | null): boolean {
  if (!Array.isArray(p) || !p.length) return false;
  return p.every((x) => !!x && /^https?:\/\/[^\s/]+/i.test(String(x.source_url || '')) && !!String(x.title || '').trim() && !!String(x.publisher || '').trim());
}
