/**
 * POST /api/ozzie/ingest?source=<name>  (header X-Cron-Secret)
 * Fetch new items → SENSE (owl: normalize/score/structure, drop noise) → write the
 * structured, entity-rich document to the @ozzie MIND knowledge graph. owl (free)
 * does the reasoning; MIND builds the real graph + semantic index. This is a MIND
 * project — the KG is the product. Volume is capped to keep credit burn sane.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getState, setCursor, postDocResult } from '@/lib/ingest';
import { sourceLines } from '@/lib/provenance-cite';
import { recordSourceItems } from '@/lib/source-ledger';
import { SOURCES, NO_TIER1_SOURCES } from '@/lib/ingest-sources';
import { parseSeen, nextSeen, selectNew, classifyWrite } from '@/lib/ingest-core';
import { sense } from '@/lib/preprocess';
import { logRun } from '@/lib/runlog';

export const dynamic = 'force-dynamic';
export const maxDuration = 240;

const CAP = Number(process.env.INGEST_CAP || 4);        // docs written to MIND/run
const PRE_CAP = Number(process.env.INGEST_PRE_CAP || 8); // raw items run through Sense/run

export async function POST(req: NextRequest) {
  const cronOk = !!process.env.CRON_SECRET && req.headers.get('x-cron-secret') === process.env.CRON_SECRET;
  const n8nOk = !!process.env.OZZIE_N8N_TOKEN && req.headers.get('x-ozzie-service') === process.env.OZZIE_N8N_TOKEN;
  if (!cronOk && !n8nOk) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  const source = req.nextUrl.searchParams.get('source') || '';
  const fetcher = SOURCES[source];
  if (!fetcher) return NextResponse.json({ error: 'unknown source', available: Object.keys(SOURCES) }, { status: 400 });

  // Featured-MIND standard: @ozzie only takes Tier-1/2 sourced documents. GDELT news has none,
  // so do not even fetch it (GDELT also 429s this droplet). who_don/reliefweb/gdacs replace it.
  if (NO_TIER1_SOURCES.has(source)) {
    await logRun(`ingest:${source}`, true, 'skipped · source has no Tier-1/2 provenance (public Featured MIND standard)');
    return NextResponse.json({ ok: true, source, skipped: 'no_tier1_provenance' });
  }

  try {
    const prev = parseSeen((await getState())[source]);
    const items = await fetcher();
    // Keep each item's own Tier-1/2 source on the box so the public Discord writers can cite it
    // item by item (source-items.ts, to-do 045e3f51). Never fails the ingest.
    await recordSourceItems(items);
    const fresh = selectNew(items, prev);

    // Only keys that were actually handled become "seen". Items past PRE_CAP, and items whose
    // write failed for a transient/account reason, stay unseen and are retried next run.
    const handled: string[] = [];
    let dropped = 0, written = 0, skipped = 0, rejected = 0, failed = 0, lastErr = '';
    for (const raw of fresh.slice(0, PRE_CAP)) {
      if (!raw.provenance.length) { skipped++; handled.push(raw.key); continue; }
      const s = await sense({ title: raw.title, content: raw.content, baseTags: raw.tags });
      if (!s) { dropped++; handled.push(raw.key); continue; }   // below significance → noise
      // Put the Tier-1/2 source URLs in the document text too, so later retrieval (analyst dossiers,
      // lib/provenance-cite.ts) can carry them through as provenance (to-do 1103f15e).
      const w = await postDocResult(s.title, s.content + sourceLines(raw.provenance), s.tags, raw.provenance);
      const kind = classifyWrite(w.status);
      if (kind === 'ok') { written++; handled.push(raw.key); }
      else if (kind === 'reject') { rejected++; lastErr = w.detail; handled.push(raw.key); }
      else { failed++; lastErr = w.detail; break; }               // quota/credits/5xx/network: stop, retry next run
      if (written >= CAP) break;
    }
    const next = nextSeen(prev, handled);
    if (next !== prev.join('|')) await setCursor(source, next);
    const ok = failed === 0 && !(rejected > 0 && written === 0);
    const summary = `found ${items.length} · new ${fresh.length} · written ${written} · dropped ${dropped}`
      + (skipped ? ` · no-provenance ${skipped}` : '') + (rejected ? ` · rejected ${rejected}` : '')
      + (failed ? ` · write failed` : '') + (lastErr ? ` · MIND: ${lastErr}` : '');
    await logRun(`ingest:${source}`, ok, summary);
    return NextResponse.json({ ok, source, found: items.length, new: fresh.length, written, dropped_as_noise: dropped, skipped_no_provenance: skipped, rejected, failed, last_error: lastErr || undefined });
  } catch (e) {
    await logRun(`ingest:${source}`, false, `error · ${(e as Error).message}`);
    return NextResponse.json({ ok: false, source, error: (e as Error).message }, { status: 502 });
  }
}

export async function GET() {
  return NextResponse.json({ sources: Object.keys(SOURCES) });
}
