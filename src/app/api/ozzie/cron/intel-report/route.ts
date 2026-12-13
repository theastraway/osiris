/**
 * POST /api/ozzie/cron/intel-report  (header X-Cron-Secret)
 * The ANALYSIS layer. Mines the @ozzie knowledge graph (RAG over everything
 * ingested) across several analytical lenses, has owl synthesise an analyst-grade
 * intelligence report, saves it to the graph (tag ozzie/report), and emails it.
 * This is what turns the raw 24/7 ingestion into a sellable intelligence product.
 */
import { NextRequest, NextResponse, after } from 'next/server';
import { sendEmail, alertDestination } from '@/lib/notify';
import { logRun } from '@/lib/runlog';
import { broadcastDiscord } from '@/lib/discord-broadcast';
import { loadRefItems } from '@/lib/source-ledger';
import { itemsBlock, groundText } from '@/lib/source-items';

export const dynamic = 'force-dynamic';
export const maxDuration = 240;

const MIND_BASE = process.env.OSIRIS_MIND_BASE_URL || 'https://mindapp.onrender.com';
const MIND_KEY = process.env.OSIRIS_MIND_API_KEY || '';
const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY || '';
const MODEL = process.env.OZZIE_MODEL || 'openrouter/owl-alpha';
const FALLBACK = process.env.OZZIE_FALLBACK_MODEL || 'anthropic/claude-3.5-haiku';

async function mindQuery(query: string): Promise<string> {
  try {
    const r = await fetch(`${MIND_BASE}/developer/v1/query`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': MIND_KEY },
      body: JSON.stringify({ query, mode: 'hybrid' }), signal: AbortSignal.timeout(45000),
    });
    return ((await r.json()) as { response?: string }).response || '';
  } catch { return ''; }
}
async function owl(prompt: string, maxTokens = 1500): Promise<string> {
  const call = async (model: string) => {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', headers: { 'Authorization': `Bearer ${OPENROUTER_KEY}`, 'Content-Type': 'application/json', 'HTTP-Referer': 'https://osiris.theastraway.com', 'X-Title': 'Osiris Ozzie' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.3, max_tokens: maxTokens }),
      signal: AbortSignal.timeout(60000),
    });
    if (!r.ok) throw new Error(String(r.status));
    return ((await r.json()).choices?.[0]?.message?.content || '').trim();
  };
  try { const t = await call(MODEL); if (t) return t; } catch { /* owl flaked */ }
  try { return await call(FALLBACK); } catch { return ''; }
}

// The analytical lenses run against the accumulated graph.
const LENSES: Array<{ key: string; q: string }> = [
  { key: 'developments', q: 'Summarize the most significant intelligence from the last 24-48 hours across cyber vulnerabilities (CVE/CISA KEV), sanctions, SEC corporate filings, US federal contracts, and global events. What are the top developments an analyst must know?' },
  { key: 'connections', q: 'Identify organizations, people, products, or entities that appear across MORE THAN ONE intelligence domain — e.g. a company with both a newly exploited vulnerability and a federal contract, or an entity appearing in both a sanctions context and a news event. List these cross-source connections; they are the highest-value leads.' },
  { key: 'risks', q: 'Based on recent intelligence in the graph, what emerging risks, threat patterns, sectors under pressure, or notable trends are forming? What entities should be put on a watchlist and why?' },
];

export async function POST(req: NextRequest) {
  const _cronOk = !!process.env.CRON_SECRET && req.headers.get('x-cron-secret') === process.env.CRON_SECRET;
  const _n8nOk = !!process.env.OZZIE_N8N_TOKEN && req.headers.get('x-ozzie-service') === process.env.OZZIE_N8N_TOKEN;
  if (!_cronOk && !_n8nOk) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  if (!MIND_KEY || !OPENROUTER_KEY) return NextResponse.json({ error: 'not configured' }, { status: 503 });

  // 1. Pull each analytical lens from the graph (RAG).
  const findings: Record<string, string> = {};
  for (const l of LENSES) findings[l.key] = await mindQuery(l.q);

  // 2. owl synthesises an analyst-grade report.
  const date = new Date().toISOString().slice(0, 10);
  // Primary-source records with their own links (to-do 045e3f51): bullets cite them as [S#].
  const items = (await loadRefItems()).slice(0, 60);
  const records = itemsBlock(items, 4500);
  const raw = await owl(
    `You are Ozzie, a senior OSINT analyst. Write a concise, analyst-grade INTELLIGENCE REPORT (markdown) for ${date} from the graph findings below. Sections:\n## Executive Summary\n## Top Developments\n## Cross-Source Connections (the highest-value leads — be specific about which entities link which domains)\n## Emerging Risks\n## Recommended Watch Items\nBase everything strictly on the findings; if a lens is thin, say so briefly. No preamble.${records ? ' Write each development as one bullet per fact and end it with the id of the PRIMARY SOURCE RECORD that states that exact fact, e.g. [S4]. Put ids only at the very end of a bullet, never inside a sentence, and never write the word "record" or an id in the prose. Only cite a record that names the same entity and the same event; never cite one for a fact it does not state. Facts with no record get no id.' : ''}\n\n[DEVELOPMENTS]\n${findings.developments || '(none)'}\n\n[CROSS-SOURCE CONNECTIONS]\n${findings.connections || '(none)'}\n\n[EMERGING RISKS]\n${findings.risks || '(none)'}${records ? `\n\n[PRIMARY SOURCE RECORDS]\n${records}` : ''}`,
  );
  const g = groundText(raw, items);
  const report = g.full;

  // 3. Post the report to Discord + email it.
  const title = `Ozzie Intelligence Report — ${date}`;
  // Not written back to the public @ozzie MIND: a report is model synthesis with no
  // cited sources, so the provenance gate rejects it (to-do a11fbeb7).
  // Public Discord is grounding-gated (provenance-cite gatePublicPost): this model synthesis has no
  // Tier-1/2 sources, so it is held there unless OZZIE_DISCORD_ALLOW_UNSOURCED=1 (to-do 07f6e32b).
  // Only the bullets backed by their own primary-source record go public, each with its link (to-do 045e3f51).
  if (g.kept) after(() => broadcastDiscord('ozzie_intel', `# 🛰️ ${title}\n\n${g.public}`, { sources: g.sources, inline: true }));

  const to = await alertDestination();
  let emailed = false;
  if (to) {
    const html = `<div style="font-family:system-ui,sans-serif;max-width:680px"><h2>🛰️ ${title}</h2><pre style="white-space:pre-wrap;font-family:inherit;line-height:1.65">${report.replace(/</g, '&lt;')}</pre><hr/><small>Osiris · osiris.theastraway.com/ozzie</small></div>`;
    emailed = await sendEmail(to, `🛰️ ${title}`, html, report);
  }

  await logRun('intel-report', true, `report ${report.length} chars · emailed ${emailed} · discord sourced ${g.kept} · held-unsourced ${g.held}`);
  return NextResponse.json({ ok: true, date, emailed, report_chars: report.length, lenses: Object.fromEntries(Object.entries(findings).map(([k, v]) => [k, v.length])) });
}
