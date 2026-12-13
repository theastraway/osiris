/**
 * POST /api/ozzie/cron/daily-brief  (header X-Cron-Secret)
 * Ozzie's morning intelligence brief: pull recent KG activity → owl synthesises
 * → email the brief (Resend) → persist to the @ozzie MIND graph.
 */
import { NextRequest, NextResponse, after } from 'next/server';
import { sendEmail } from '@/lib/notify';
import { logRun } from '@/lib/runlog';
import { broadcastDiscord } from '@/lib/discord-broadcast';
import { loadRefItems } from '@/lib/source-ledger';
import { itemsBlock, groundText } from '@/lib/source-items';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const MIND_BASE = process.env.OSIRIS_MIND_BASE_URL || 'https://mindapp.onrender.com';
const MIND_KEY = process.env.OSIRIS_MIND_API_KEY || '';
const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY || '';
const MODEL = process.env.OZZIE_MODEL || 'openrouter/owl-alpha';
const FALLBACK = process.env.OZZIE_FALLBACK_MODEL || 'anthropic/claude-3.5-haiku';
const BRIEF_EMAIL = process.env.OZZIE_BRIEF_EMAIL || 'anthony@theastraway.com';

async function mindQuery(q: string): Promise<string> {
  try {
    const r = await fetch(`${MIND_BASE}/developer/v1/query`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': MIND_KEY },
      body: JSON.stringify({ query: q }), signal: AbortSignal.timeout(30000),
    });
    return ((await r.json()) as { response?: string }).response || '';
  } catch { return ''; }
}

async function owl(prompt: string): Promise<string> {
  const call = async (model: string) => {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', headers: { 'Authorization': `Bearer ${OPENROUTER_KEY}`, 'Content-Type': 'application/json', 'HTTP-Referer': 'https://osiris.theastraway.com', 'X-Title': 'Osiris Ozzie' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.3, max_tokens: 900 }),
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
  const recent = await mindQuery('Summarize the most recent Ozzie OSINT investigations, dossiers, and intelligence findings. List targets and key facts.');
  // Primary-source records with their own links (to-do 045e3f51). Each finding that rests on one
  // cites it as [S#]; only findings whose record backs them reach public Discord.
  const items = (await loadRefItems()).slice(0, 60);
  const records = itemsBlock(items);
  const raw = await owl(`You are Ozzie, an OSINT analyst. Write a concise morning intelligence brief (markdown) from the recent activity below. Sections: ## Overnight Summary, ## Key Findings, ## Recommended Follow-ups. If there is little activity, say so briefly.${records ? '\nWrite Key Findings as one bullet per fact. End a bullet with the id of the PRIMARY SOURCE RECORD that states that exact fact, e.g. [S4]. Put ids only at the very end of a bullet, never inside a sentence, and never write the word "record" or an id in the prose. Only cite a record that names the same entity and the same event; never cite one for a fact it does not state. Facts with no record get no id.' : ''}\n\nRECENT ACTIVITY:\n${recent || '(no recent activity recorded)'}${records ? `\n\nPRIMARY SOURCE RECORDS:\n${records}` : ''}`);
  const g = groundText(raw, items);
  const brief = g.full;

  const date = new Date().toISOString().slice(0, 10);
  const html = `<div style="font-family:system-ui,sans-serif;max-width:640px"><h2>🛰️ Ozzie Daily Intelligence Brief — ${date}</h2><pre style="white-space:pre-wrap;font-family:inherit;line-height:1.6">${brief.replace(/</g, '&lt;')}</pre><hr/><small>Osiris · osiris.theastraway.com</small></div>`;
  const sent = await sendEmail(BRIEF_EMAIL, `🛰️ Ozzie Daily Brief — ${date}`, html, brief);

  // Not written back to the public @ozzie MIND: a brief is model synthesis with no
  // cited sources, so the provenance gate rejects it (to-do a11fbeb7).
  // Public Discord is grounding-gated (provenance-cite gatePublicPost): this model synthesis has no
  // Tier-1/2 sources, so it is held there unless OZZIE_DISCORD_ALLOW_UNSOURCED=1 (to-do 07f6e32b).
  // Only the findings backed by their own primary-source record go public, each with its link (to-do 045e3f51).
  if (g.kept) after(() => broadcastDiscord('daily_brief', `# 🛰️ Ozzie Daily Brief — ${date}\n\n${g.public}`, { sources: g.sources, inline: true }));

  await logRun('daily-brief', true, `brief ${brief.length} chars · emailed ${sent} · discord sourced ${g.kept} · held-unsourced ${g.held}`);
  return NextResponse.json({ ok: true, emailed: sent, date, brief_chars: brief.length });
}
