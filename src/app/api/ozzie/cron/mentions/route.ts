/**
 * POST /api/ozzie/cron/mentions  (header X-Cron-Secret)
 * Social tag-watcher: find new tweets that tag Ozzie/Astra → owl drafts a sharp,
 * MIND-grounded reply → post it via Blotato (Astra AI · X). Ozzie answers its mentions.
 *
 * Safe by default: replies are only POSTED when OZZIE_MENTIONS_AUTOREPLY=1. Otherwise
 * it runs dry — drafts every reply and logs it so you can review before going live.
 * This is the endpoint the n8n "Ozzie · Social Tag Watcher" schedule trigger calls.
 */
import { NextRequest, NextResponse } from 'next/server';
import { newMentions, markSeen, listenerConfigured, watchedHandle } from '@/lib/social-listen';
import { channels, publish } from '@/lib/blotato';
import { logRun } from '@/lib/runlog';

export const dynamic = 'force-dynamic';
export const maxDuration = 240;

const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY || '';
const MODEL = process.env.OZZIE_MODEL || 'openrouter/owl-alpha';
const FALLBACK = process.env.OZZIE_FALLBACK_MODEL || 'anthropic/claude-3.5-haiku';
const MIND_BASE = process.env.OSIRIS_MIND_BASE_URL || 'https://mindapp.onrender.com';
const MIND_KEY = process.env.OSIRIS_MIND_API_KEY || '';
const CAP = Number(process.env.MENTIONS_CAP || 5);            // replies drafted per run
const AUTOREPLY = process.env.OZZIE_MENTIONS_AUTOREPLY === '1'; // dark by default

async function mindQuery(q: string): Promise<string> {
  try {
    const r = await fetch(`${MIND_BASE}/developer/v1/query`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': MIND_KEY },
      body: JSON.stringify({ query: q, mode: 'hybrid' }), signal: AbortSignal.timeout(45000),
    });
    return ((await r.json()) as { response?: string }).response || '';
  } catch { return ''; }
}
async function owl(prompt: string): Promise<string> {
  const call = async (model: string) => {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', headers: { 'Authorization': `Bearer ${OPENROUTER_KEY}`, 'Content-Type': 'application/json', 'HTTP-Referer': 'https://osiris.theastraway.com', 'X-Title': 'Osiris Ozzie' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.5, max_tokens: 220 }),
      signal: AbortSignal.timeout(40000),
    });
    if (!r.ok) throw new Error(String(r.status));
    return ((await r.json()).choices?.[0]?.message?.content || '').trim();
  };
  try { const t = await call(MODEL); if (t) return t; } catch { /* owl flaked */ }
  try { return await call(FALLBACK); } catch { return ''; }
}

export async function POST(req: NextRequest) {
  // Accept the internal cron secret (osiris-cron) OR the n8n service token (schedule trigger).
  const cronOk = !!process.env.CRON_SECRET && req.headers.get('x-cron-secret') === process.env.CRON_SECRET;
  const n8nOk = !!process.env.OZZIE_N8N_TOKEN && req.headers.get('x-ozzie-service') === process.env.OZZIE_N8N_TOKEN;
  if (!cronOk && !n8nOk) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  if (!listenerConfigured()) {
    return NextResponse.json({ ok: true, skipped: 'set OZZIE_X_HANDLE + APIFY_API_KEY to enable' });
  }

  const fresh = await newMentions(15);
  if (!fresh.length) { await logRun('mentions', true, `@${watchedHandle()} · no new mentions`); return NextResponse.json({ ok: true, new: 0, replied: 0 }); }

  const xChannel = channels().find((c) => c.platform === 'twitter');
  const drafts: Array<{ author: string; reply: string; posted: boolean }> = [];
  const handled: string[] = [];

  for (const m of fresh.slice(0, CAP)) {
    handled.push(m.id);
    const intel = await mindQuery(`Anything in the intelligence graph relevant to this mention: "${m.text.slice(0, 220)}"? Give one or two specific, citable facts if relevant; otherwise say nothing.`);
    const reply = await owl(`You are Ozzie, an autonomous OSINT analyst with a sharp, credible public voice. Someone tagged us on X:\n\n@${m.author}: ${m.text}\n\n${intel ? `Relevant intel from your graph:\n${intel.slice(0, 700)}\n\n` : ''}Write ONE reply tweet (max 270 chars) that starts with "@${m.author}". Be specific and genuinely useful, never generic. Light Ozzie/Osiris voice. Output ONLY the tweet text.`);
    if (!reply) continue;
    let posted = false;
    if (AUTOREPLY && xChannel) { const r = await publish(xChannel, reply.slice(0, 278)); posted = r.ok; }
    drafts.push({ author: m.author, reply, posted });
  }

  await markSeen(handled);
  const postedCount = drafts.filter((d) => d.posted).length;
  await logRun('mentions', true, `@${watchedHandle()} · new ${fresh.length} · ${AUTOREPLY ? `replied ${postedCount}` : `drafted ${drafts.length} (dry-run)`}`);
  return NextResponse.json({ ok: true, mode: AUTOREPLY ? 'live' : 'dry-run', new: fresh.length, drafts });
}
