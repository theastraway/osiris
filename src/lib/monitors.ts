/**
 * Ozzie Monitors — live-feed alert rules (fires, earthquakes, …).
 * File-backed on the /data volume (no DB). Each monitor watches a platform feed
 * for a condition; the cron scan evaluates them, emails on trigger, and dedups
 * via per-monitor state so you aren't spammed.
 */
import fs from 'fs/promises';
import type { ProvSource } from './ingest-core';

const SELF = process.env.OSIRIS_SELF_BASE || 'http://localhost:3000';
const DIR = process.env.OSIRIS_DATA_DIR || '/data';
const PATH = `${DIR}/monitors.json`;

export interface Monitor {
  id: string;
  label: string;
  type: 'fires' | 'earthquake';
  params: Record<string, number | string>;
  cooldownMin: number;
  lastAlert: number;        // epoch ms
  state: Record<string, unknown>;
}

export async function listMonitors(): Promise<Monitor[]> {
  try { return JSON.parse(await fs.readFile(PATH, 'utf8')); } catch { return []; }
}
export async function saveMonitors(m: Monitor[]): Promise<void> {
  try { await fs.mkdir(DIR, { recursive: true }); } catch { /* exists */ }
  await fs.writeFile(PATH, JSON.stringify(m.slice(0, 50)));
}

// US bounding boxes: CONUS, Alaska, Hawaii.
function isUS(lat: number, lng: number): boolean {
  return (
    (lat >= 24.5 && lat <= 49.5 && lng >= -125 && lng <= -66.5) ||
    (lat >= 51 && lat <= 71.5 && lng >= -170 && lng <= -129) ||
    (lat >= 18.5 && lat <= 22.5 && lng >= -160.5 && lng <= -154.5)
  );
}
const REGIONS: Record<string, (la: number, ln: number) => boolean> = {
  us: isUS,
  global: () => true,
};

async function feed(path: string): Promise<Record<string, unknown>> {
  const r = await fetch(`${SELF}${path}`, { signal: AbortSignal.timeout(20000) });
  return r.json();
}

/** sources: the primary records the alert states, each its own link (to-do 045e3f51). */
export interface EvalResult { triggered: boolean; message?: string; state: Record<string, unknown>; sources?: ProvSource[] }

/** The NASA FIRMS 24h VIIRS dataset /api/fires reads (app/api/fires/route.ts). */
export const FIRMS_VIIRS_URL = 'https://firms.modaps.eosdis.nasa.gov/data/active_fire/suomi-npp-viirs-c2/csv/SUOMI_VIIRS_C2_Global_24h.csv';
/** One USGS event page per quake; only https USGS links count. */
export function quakeSources(qs: Array<{ magnitude: number; place: string; url: string }>): ProvSource[] {
  return qs.filter((q) => /^https:\/\/earthquake\.usgs\.gov\//.test(String(q.url || '')))
    .slice(0, 5).map((q) => ({ source_url: q.url, title: `M${q.magnitude} - ${q.place}`.slice(0, 300), publisher: 'U.S. Geological Survey' }));
}

/** Evaluate one monitor against live data. Pure-ish: returns next state + optional alert. */
export async function evaluate(m: Monitor): Promise<EvalResult> {
  if (m.type === 'fires') {
    const region = String(m.params.region || 'us');
    const minFrp = Number(m.params.minFrp ?? 20);     // fire radiative power → "large" fire
    const inRegion = REGIONS[region] || isUS;
    const data = (await feed('/api/fires')) as { fires?: Array<{ lat: number; lng: number; frp: number; confidence: string }> };
    const fires = (data.fires || []).filter((f) => inRegion(f.lat, f.lng));
    const large = fires.filter((f) => f.frp >= minFrp);
    const prev = Number(m.state.largeCount ?? -1);
    const nextState = { largeCount: large.length, totalCount: fires.length };
    // Trigger when large-fire count rises vs last check (new significant activity).
    if (prev >= 0 && large.length > prev) {
      const top = [...large].sort((a, b) => b.frp - a.frp).slice(0, 5)
        .map((f) => `• ${f.lat.toFixed(2)}, ${f.lng.toFixed(2)} — FRP ${f.frp.toFixed(0)} (${f.confidence})`).join('\n');
      return { triggered: true, state: nextState,
        message: `🔥 ${large.length} large active fires detected in ${region.toUpperCase()} (was ${prev}; ${fires.length} total). Strongest:\n${top}`,
        sources: [{ source_url: FIRMS_VIIRS_URL, title: 'NASA FIRMS VIIRS active fires, last 24h', publisher: 'NASA FIRMS' }] };
    }
    return { triggered: false, state: nextState };
  }

  if (m.type === 'earthquake') {
    const minMag = Number(m.params.minMagnitude ?? 6);
    const region = String(m.params.region || 'global');
    const inRegion = REGIONS[region] || (() => true);
    const data = (await feed('/api/earthquakes')) as { earthquakes?: Array<{ id: string; magnitude: number; place: string; lat: number; lng: number; url: string }> };
    const seen: string[] = Array.isArray(m.state.seenIds) ? (m.state.seenIds as string[]) : [];
    const qualifying = (data.earthquakes || []).filter((q) => q.magnitude >= minMag && inRegion(q.lat, q.lng));
    const fresh = qualifying.filter((q) => !seen.includes(q.id));
    const nextState = { seenIds: [...seen, ...fresh.map((q) => q.id)].slice(-500) };
    if (fresh.length) {
      const lines = fresh.map((q) => `• M${q.magnitude} — ${q.place} (${q.url})`).join('\n');
      return { triggered: true, state: nextState, message: `🌎 ${fresh.length} new M≥${minMag} earthquake(s) in ${region.toUpperCase()}:\n${lines}`, sources: quakeSources(fresh) };
    }
    return { triggered: false, state: nextState };
  }

  return { triggered: false, state: m.state };
}

/** Map a natural-language phrase to a monitor config via owl-alpha. */
export async function parseMonitor(text: string): Promise<{ type: string; params: Record<string, unknown>; label: string } | null> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) return null;
  const prompt = `Map the user's alert request to ONE monitor config. Respond with ONLY compact JSON.
Supported types:
- "fires": params {region:"us"|"global", minFrp:number(default 20)} — active wildfires.
- "earthquake": params {minMagnitude:number(default 6), region:"us"|"global"} — earthquakes.
Pick the closest type, fill params, and write a short human label.
Output: {"type":"...","params":{...},"label":"..."}
User request: "${text}"`;
  try {
    const ask = async (model: string) => {
      const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json', 'HTTP-Referer': 'https://osiris.theastraway.com', 'X-Title': 'Osiris Ozzie' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0, max_tokens: 200 }),
        signal: AbortSignal.timeout(30000),
      });
      if (!r.ok) throw new Error(String(r.status));
      return ((await r.json()).choices?.[0]?.message?.content || '').trim();
    };
    // owl-alpha is a flaky stealth model — fall back so monitor parsing still works
    let s = '';
    try { s = await ask(process.env.OZZIE_MODEL || 'openrouter/owl-alpha'); } catch { /* fall back */ }
    if (!s) { try { s = await ask(process.env.OZZIE_FALLBACK_MODEL || 'anthropic/claude-3.5-haiku'); } catch { s = ''; } }
    const f = s.match(/```(?:json)?\s*([\s\S]*?)```/); if (f) s = f[1];
    s = s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1);
    const o = JSON.parse(s);
    if (o.type === 'fires' || o.type === 'earthquake') return { type: o.type, params: o.params || {}, label: o.label || text };
    return null;
  } catch { return null; }
}
