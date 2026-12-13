/**
 * POST /api/ozzie/cron/analyst  (header X-Cron-Secret)
 * Autonomous analyst cycle, MIND-native + owl-powered (owl free, MIND is the KG):
 *   1. ask MIND for the most significant recent entities worth a dossier
 *   2. for each, pull everything MIND knows (graph + semantic RAG)
 *   3. owl writes/refreshes a LIVING DOSSIER (published to @ozzie only when ANALYST_PUBLISH_DOSSIERS=1)
 *   4. cross-domain entities become SIGNALS → emailed to the owner (Discord only when publishing)
 *
 * Dec 13 2026 (to-do a11fbeb7): publishing is OFF by default. Each dossier is LLM output that went
 * back into the same public graph the next cycle reads, so one unsupported join ("Karman Holdings
 * sanctioned by Australia over West Bank settler farms", "exploitation deliberately synchronized
 * with Australia's sanctions") was re-asserted every 30 minutes, with real but unrelated Tier-1
 * citations attached. Dossiers are not Tier-1 source records; they stay out of @ozzie and Discord.
 */
import { NextRequest, NextResponse, after } from 'next/server';
import { postDocResult } from '@/lib/ingest';
import { citeSources, sourcesSection, dossierConfidence } from '@/lib/provenance-cite';
import { sendEmail, alertDestination } from '@/lib/notify';
import { logRun } from '@/lib/runlog';
import { broadcastDiscord } from '@/lib/discord-broadcast';

export const dynamic = 'force-dynamic';
export const maxDuration = 240;

const MIND_BASE = process.env.OSIRIS_MIND_BASE_URL || 'https://mindapp.onrender.com';
const MIND_KEY = process.env.OSIRIS_MIND_API_KEY || '';
const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY || '';
const MODEL = process.env.OZZIE_MODEL || 'openrouter/owl-alpha';
const FALLBACK = process.env.OZZIE_FALLBACK_MODEL || 'anthropic/claude-3.5-haiku';
const CYCLE = Number(process.env.ANALYST_CYCLE || 2);  // entities/cycle — keep run < maxDuration (MIND queries are slow)
const MIN_CONFIDENCE = Number(process.env.ANALYST_MIN_CONFIDENCE || 0.3);  // thinner dossiers are not published
// Opt-in only: dossiers written into the public @ozzie graph feed the next cycle's retrieval (see header).
const PUBLISH = process.env.ANALYST_PUBLISH_DOSSIERS === '1';

async function mindQuery(query: string, opts: { mode?: string; retrieveOnly?: boolean; timeoutMs?: number } = {}): Promise<string> {
  try {
    const r = await fetch(`${MIND_BASE}/developer/v1/query`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': MIND_KEY },
      body: JSON.stringify({ query, mode: opts.mode || 'hybrid', ...(opts.retrieveOnly ? { retrieve_only: true } : {}) }), signal: AbortSignal.timeout(opts.timeoutMs || 45000),
    });
    return ((await r.json()) as { response?: string }).response || '';
  } catch { return ''; }
}
async function owl(prompt: string, max = 1000): Promise<string> {
  const call = async (model: string) => {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', headers: { 'Authorization': `Bearer ${OPENROUTER_KEY}`, 'Content-Type': 'application/json', 'HTTP-Referer': 'https://osiris.theastraway.com', 'X-Title': 'Osiris Ozzie' },
      // reasoning off: the deepseek-v4-flash fallback otherwise spends max_tokens on hidden reasoning
      // and returns EMPTY content, so no dossier was ever written (same fix as lib/sentinel.ts, Dec 12 2026).
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.25, max_tokens: max, reasoning: { enabled: false } }),
      signal: AbortSignal.timeout(45000),
    });
    if (!r.ok) throw new Error(String(r.status));
    return ((await r.json()).choices?.[0]?.message?.content || '').trim();
  };
  try { const t = await call(MODEL); if (t) return t; } catch { /* owl flaked */ }
  try { return await call(FALLBACK); } catch { return ''; }
}

export async function POST(req: NextRequest) {
  const _cronOk = !!process.env.CRON_SECRET && req.headers.get('x-cron-secret') === process.env.CRON_SECRET;
  const _n8nOk = !!process.env.OZZIE_N8N_TOKEN && req.headers.get('x-ozzie-service') === process.env.OZZIE_N8N_TOKEN;
  if (!_cronOk && !_n8nOk) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  if (!MIND_KEY || !OPENROUTER_KEY) return NextResponse.json({ error: 'not configured' }, { status: 503 });

  // 1. ask the graph which entities deserve a dossier this cycle
  const recent = await mindQuery('List the most significant organizations, products, people, vendors, or entities recently added to the intelligence graph (vulnerabilities, sanctions, filings, contracts, events). Return just a comma-separated list of the entity names, most important first.', { timeoutMs: 100000 });  // MIND's LLM answer takes 60-90s
  const names = [...new Set(recent.replace(/\n/g, ',').split(/,|;/).map((s) => s.replace(/^[\s\d.\-*•]+/, '').trim()).filter((s) => s.length > 2 && s.length < 80))].slice(0, CYCLE);

  const signals: Array<{ entity: string; line: string; sources: ReturnType<typeof citeSources> }> = [];
  let dossiers = 0, uncited = 0, thin = 0, held = 0;
  const writes: Array<Promise<{ ok: boolean; detail: string }>> = [];
  for (const entity of names) {
    // Raw retrieved context (graph + source chunks, no MIND LLM call): it carries the source URLs
    // of the Tier-1/2 documents the dossier is built from, which become its provenance.
    const known = await mindQuery(`Everything known about "${entity}": identity, which intelligence domains/sources mention it (vulnerabilities, sanctions, filings, contracts, events), cross-source connections, and risk.`, { mode: 'mix', retrieveOnly: true });
    if (!known || known.length < 60) continue;
    const dossier = await owl(`You are Ozzie, a senior OSINT analyst. Write/refresh a LIVING DOSSIER (markdown) for "${entity}" from the graph intelligence below. Sections: ## Identity, ## What's Known, ## Cross-Source Connections (which domains link to it — the value), ## Risk Assessment, ## Confidence (0-1). Use only facts in the intelligence below. Be specific. If thin, say so.\n\nGRAPH INTELLIGENCE:\n${known.slice(0, 10000)}`, 1100);
    if (!dossier) continue;
    dossiers++;
    // A dossier that says the graph knows nothing (self-rated confidence < MIN_CONFIDENCE) is not
    // published to the public @ozzie MIND and raises no signal.
    const conf = dossierConfidence(dossier);
    if (conf !== null && conf < MIN_CONFIDENCE) { thin++; continue; }
    // @ozzie is a public Featured MIND: a dossier only enters it with the Tier-1/2 sources it rests on.
    const sources = citeSources(known, entity, 8, 3, undefined, dossier);
    if (!PUBLISH) held++;
    else if (sources.length) {
      writes.push(postDocResult(`Dossier: ${entity}`, dossier + sourcesSection(sources), ['ozzie', 'dossier', 'entity'], sources));
    } else uncited++;
    if (/cross-source|multiple (domains|sources)|appears in both|linked to/i.test(known + dossier)) {
      const line = (dossier.match(/##\s*Risk Assessment\s*([\s\S]*?)(?:\n##|$)/i)?.[1] || dossier).trim().replace(/\s+/g, ' ').slice(0, 220);
      signals.push({ entity, line, sources });
    }
  }

  let emailed = false;
  const to = await alertDestination();
  if (to && signals.length) {
    const date = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const rows = signals.map((s) => `<li><b>${s.entity}</b><br/>${s.line}</li>`).join('');
    const html = `<div style="font-family:system-ui,sans-serif;max-width:680px"><h2>🛰️ Ozzie Signal Digest — ${date}</h2><p>${signals.length} cross-domain entities surfaced:</p><ul style="line-height:1.6">${rows}</ul><hr/><small>Osiris</small></div>`;
    emailed = await sendEmail(to, `🛰️ Ozzie Signal Digest — ${signals.length} cross-domain leads`, html, signals.map((s) => `${s.entity}: ${s.line}`).join('\n\n'));
  }

  // Public #signals only carries leads that have their own Tier-1/2 sources (to-do 07f6e32b).
  const cited = signals.filter((s) => s.sources.length);
  if (PUBLISH && cited.length) {
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const body = `# ⚡ Signal Digest — ${cited.length} cross-domain lead${cited.length > 1 ? 's' : ''} · ${stamp} UTC\n\n` +
      cited.map((s) => `**${s.entity}**\n${s.line}`).join('\n\n');
    after(async () => { await broadcastDiscord('signals', body, { sources: cited.flatMap((s) => s.sources).slice(0, 8) }); });
  }

  const results = await Promise.all(writes);
  const written = results.filter((w) => w.ok).length;
  const refused = results.find((w) => !w.ok)?.detail || '';
  await logRun('analyst', !refused, `dossiers ${dossiers} · written ${written}${held ? ` · held (not published) ${held}` : ''}${thin ? ` · too thin ${thin}` : ''}${uncited ? ` · no Tier-1 citation ${uncited}` : ''}${refused ? ` · MIND: ${refused}` : ''} · signals ${signals.length}${signals.length ? ' (' + signals.map((s) => s.entity).join(', ') + ')' : ''}`);
  return NextResponse.json({ ok: !refused, evaluated: names.length, dossiers, written, held, thin, uncited, last_error: refused || undefined, signals: signals.length, emailed });
}
