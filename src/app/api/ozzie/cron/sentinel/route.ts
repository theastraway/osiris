/**
 * POST /api/ozzie/cron/sentinel  (X-Cron-Secret or x-ozzie-service)
 * One sweep of the Sentinel Network: pull a graph snapshot, ask owl per-category +
 * the fusion lens which of the 50 channels have a real graph-grounded pattern, dedupe
 * against cooldown, and fire alerts into their Discord channels. ~1 graph query +
 * ~9 free owl calls per tick. Every alert shows the pattern + entities + confidence.
 */
import { NextRequest, NextResponse } from 'next/server';
import { snapshot, lastSnapshotError, flushLedger, llmPreflight, isNetworkProblem, resetLlmStats, getLlmStats, evaluateCategory, evaluateFusion, analyzeFire, appendFeed, readFeed, dedupe, postFire, CATEGORIES, type Fire } from '@/lib/sentinel';
import { logRun } from '@/lib/runlog';
import { loadRefItems } from '@/lib/source-ledger';
import { itemsForDomain } from '@/lib/source-items';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const cronOk = !!process.env.CRON_SECRET && req.headers.get('x-cron-secret') === process.env.CRON_SECRET;
  const n8nOk = !!process.env.OZZIE_N8N_TOKEN && req.headers.get('x-ozzie-service') === process.env.OZZIE_N8N_TOKEN;
  if (!cronOk && !n8nOk) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  // Guard 1: detection can't run without a working LLM key. Say BROKEN, never a silent 0.
  // A network blip on preflight is NOT a dead key: run the sweep anyway (owl calls retry
  // per call) and let Guard 2 decide from real answers.
  const keyProblem = await llmPreflight();
  if (keyProblem && isNetworkProblem(keyProblem)) console.warn(`[sentinel] preflight: ${keyProblem}; sweeping anyway`);
  if (keyProblem && !isNetworkProblem(keyProblem)) {
    await logRun('sentinel', false, `BROKEN: detection offline · ${keyProblem}`);
    return NextResponse.json({ ok: false, broken: true, reason: keyProblem, candidates: 0, fired: 0 });
  }

  const snap = await snapshot();
  if (!snap.trim()) { const why = lastSnapshotError(); await logRun('sentinel', false, `BROKEN: empty snapshot — MIND graph query returned nothing (after retry + naive)${why ? ' · ' + why : ''}`); return NextResponse.json({ ok: false, broken: true, snapshot: false, fired: 0, reason: why }); }

  resetLlmStats();
  // Primary-source records with their own links (to-do 045e3f51): fires cite these item by item.
  const items = await loadRefItems();

  // Evaluate every category + the cross-domain fusion lens concurrently.
  const results = await Promise.all([
    ...CATEGORIES.map((c) => evaluateCategory(c.label, c.channels, snap, itemsForDomain(items, c.key).slice(0, 40)).catch(() => [] as Fire[])),
    evaluateFusion(snap, items.slice(0, 50)).then((f) => (f ? [f] : [])).catch(() => [] as Fire[]),
  ]);
  const candidates = results.flat();
  const { fires, suppressed } = await dedupe(candidates);

  // The leap: each surviving alert gets an analyst read BEFORE it posts (parallel).
  await Promise.all(fires.map(async (f) => { f.analysis = await analyzeFire(f, snap).catch(() => undefined); }));

  // History includes fires posted earlier in this same sweep, so one record never posts twice.
  let posted = 0;
  const history = await readFeed(300);
  for (const f of fires) { if (await postFire(f, snap, items, history)) { posted++; history.unshift({ ...f, at: Date.now() }); } }
  const held = fires.filter((f) => f.discord === 'held').length;
  const dupRecord = fires.filter((f) => f.discord === 'duplicate').length;

  // Persist to the feed (powers the web/console view). Alerts are not written back
  // into the public @ozzie MIND: they are model inference, not cited sources.
  if (fires.length) await appendFeed(fires);

  // Guard 2: no-signal vs broken-detection. Zero candidates only counts as a real
  // "no-signal" when the model actually answered; otherwise log the provider error.
  const h = getLlmStats();
  await flushLedger().catch(() => 0);
  const evals = CATEGORIES.length + 1;
  const broken = h.answered === 0;
  // Counts first (the run log truncates long lines; self-review parses these fields).
  const head = `candidates ${candidates.length} · fired ${posted} · held-unsourced ${held} · dup-record ${dupRecord} · records ${items.length} · proposed ${h.proposed} · below-floor ${h.belowFloor} · low-signal ${h.lowSignal} · suppressed ${suppressed} · llm ${h.answered}/${h.calls}`;
  const chans = fires.length ? ` · (${fires.map((f) => f.channel).join(', ')})` : '';
  const degraded = !broken && h.calls > 0 && h.answered / h.calls < 0.8 ? ` · DEGRADED: ${h.errors[0] || 'empty replies'}` : '';
  const why = broken
    ? `BROKEN: 0/${h.calls} LLM calls answered · ${h.errors[0] || 'no reply'} · ${head}`
    : `${head}${candidates.length === 0 ? ' · no-signal' : ''}${degraded}${chans}`;
  await logRun('sentinel', !broken, why);
  return NextResponse.json({ ok: !broken, broken, snapshot: true, evals, candidates: candidates.length, fired: posted, held, suppressed, channels: fires.map((f) => `${f.severity}:${f.channel}`), llm: h });
}
