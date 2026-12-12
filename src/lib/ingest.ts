/**
 * Continuous OSINT ingestion → Ozzie's MIND knowledge graph.
 * Each source fetches new public-record items, dedups against a cursor, and POSTs
 * well-structured documents to the @ozzie tenant — MIND's KG does the entity
 * extraction + linking. Volume is capped per run so we never flood ingestion.
 */
import fs from 'fs/promises';
import { errorSummary, type ProvSource } from './ingest-core';

const DIR = process.env.OSIRIS_DATA_DIR || '/data';
const STATE_PATH = `${DIR}/ingest_state.json`;
const MIND_BASE = process.env.OSIRIS_MIND_BASE_URL || 'https://mindapp.onrender.com';
const MIND_KEY = process.env.OSIRIS_MIND_API_KEY || '';

export async function getState(): Promise<Record<string, string>> {
  try { return JSON.parse(await fs.readFile(STATE_PATH, 'utf8')); } catch { return {}; }
}
export async function setCursor(source: string, cursor: string): Promise<void> {
  const s = await getState(); s[source] = cursor;
  try { await fs.mkdir(DIR, { recursive: true }); } catch { /* exists */ }
  await fs.writeFile(STATE_PATH, JSON.stringify(s));
}

export interface WriteResult { ok: boolean; status: number; detail: string }

/**
 * POST one structured document into the @ozzie knowledge graph and report what MIND said.
 * Dec 12 2026 (to-do bff4e24d): this used to return a bare boolean and swallow the status, which
 * hid four months of 402 storage_limit_reached / usage_limit_reached and 422 provenance_rejected.
 * @ozzie is a public Featured MIND, so every document must carry Tier-1/2 `provenance`.
 */
export async function postDocResult(title: string, content: string, tags: string[], provenance?: ProvSource[]): Promise<WriteResult> {
  if (!MIND_KEY) return { ok: false, status: 0, detail: 'OSIRIS_MIND_API_KEY not set' };
  try {
    const body: Record<string, unknown> = { title, content, source: 'Ozzie ingestion', tags };
    if (provenance && provenance.length) body.provenance = provenance;
    const r = await fetch(`${MIND_BASE}/developer/v1/documents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': MIND_KEY },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120000),
    });
    if (r.ok) return { ok: true, status: r.status, detail: '' };
    const detail = errorSummary(r.status, await r.text().catch(() => ''));
    console.warn(`[ingest] MIND write refused: ${detail} · "${title.slice(0, 80)}"`);
    return { ok: false, status: r.status, detail };
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    const detail = `0 ${err.name}: ${err.cause?.code || err.message}`.slice(0, 160);
    console.warn(`[ingest] MIND write failed: ${detail} · "${title.slice(0, 80)}"`);
    return { ok: false, status: 0, detail };
  }
}

/** Boolean form kept for existing callers (analyst dossiers). */
export async function postDoc(title: string, content: string, tags: string[], provenance?: ProvSource[]): Promise<boolean> {
  return (await postDocResult(title, content, tags, provenance)).ok;
}

/** Ingest a capped batch sequentially; returns how many landed. */
export async function ingestBatch(items: Array<{ title: string; content: string; tags: string[] }>, cap = 10): Promise<number> {
  let n = 0;
  for (const it of items.slice(0, cap)) {
    if (await postDoc(it.title, it.content, it.tags)) n++;
  }
  return n;
}
