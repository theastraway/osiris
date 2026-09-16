/**
 * POST /api/ozzie/cron/sentinel  (X-Cron-Secret or x-ozzie-service)
 * One sweep of the Sentinel Network: pull a graph snapshot, ask owl per-category +
 * the fusion lens which of the 50 channels have a real graph-grounded pattern, dedupe
 * against cooldown, and fire alerts into their Discord channels. ~1 graph query +
 * ~9 free owl calls per tick. Every alert shows the pattern + entities + confidence.
 */
import { NextRequest, NextResponse, after } from 'next/server';
import { snapshot, evaluateCategory, evaluateFusion, analyzeFire, rememberFire, appendFeed, dedupe, postFire, CATEGORIES, type Fire } from '@/lib/sentinel';
import { logRun } from '@/lib/runlog';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const cronOk = !!process.env.CRON_SECRET && req.headers.get('x-cron-secret') === process.env.CRON_SECRET;
  const n8nOk = !!process.env.OZZIE_N8N_TOKEN && req.headers.get('x-ozzie-service') === process.env.OZZIE_N8N_TOKEN;
  if (!cronOk && !n8nOk) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

  const snap = await snapshot();
  if (!snap.trim()) { await logRun('sentinel', true, 'empty snapshot — graph not ready'); return NextResponse.json({ ok: true, snapshot: false, fired: 0 }); }

  // Evaluate every category + the cross-domain fusion lens concurrently.
  const results = await Promise.all([
    ...CATEGORIES.map((c) => evaluateCategory(c.label, c.channels, snap).catch(() => [] as Fire[])),
    evaluateFusion(snap).then((f) => (f ? [f] : [])).catch(() => [] as Fire[]),
  ]);
  const candidates = results.flat();
  const fires = await dedupe(candidates);

  // The leap: each surviving alert gets an analyst read BEFORE it posts (parallel).
  await Promise.all(fires.map(async (f) => { f.analysis = await analyzeFire(f, snap).catch(() => undefined); }));

  let posted = 0;
  for (const f of fires) { if (await postFire(f)) posted++; }

  // Persist to the feed (powers the web/console view) + compound the graph: every
  // analyzed alert ingests back into Ozzie's own MIND so it learns from its output.
  if (fires.length) {
    await appendFeed(fires);
    after(async () => { for (const f of fires) await rememberFire(f); });
  }

  await logRun('sentinel', true, `candidates ${candidates.length} · fired ${posted}${fires.length ? ' (' + fires.map((f) => f.channel).join(', ') + ')' : ''}`);
  return NextResponse.json({ ok: true, snapshot: true, candidates: candidates.length, fired: posted, channels: fires.map((f) => `${f.severity}:${f.channel}`) });
}
