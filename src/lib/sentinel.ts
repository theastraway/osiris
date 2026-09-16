/**
 * Ozzie Sentinel Network — 50 autonomous intelligence channels driven by ONE graph.
 *
 * Each tick: pull a broad MIND snapshot (1 graph query), then ask owl — per category —
 * which channels have a real, graph-grounded, cross-referenced pattern worth firing.
 * Every alert exposes the PATTERN + entities + confidence that triggered it, so the
 * feed is a living demonstration of what a knowledge graph sees that a flat feed can't.
 * Cheap (1 graph query + ~9 free owl calls per tick), fast, and covers all 50 channels.
 */
import fs from 'fs/promises';

const DIR = process.env.OSIRIS_DATA_DIR || '/data';
const STATE = `${DIR}/sentinel_state.json`;
const MIND_BASE = process.env.OSIRIS_MIND_BASE_URL || 'https://mindapp.onrender.com';
const MIND_KEY = process.env.OSIRIS_MIND_API_KEY || '';
const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY || '';
const MODEL = process.env.OZZIE_MODEL || 'openrouter/owl-alpha';
// owl-alpha is a stealth/alpha model and goes through provider flakes (intermittent
// 400s). Without a fallback, a flaky owl silently zeroes out the whole sweep (every
// category eval returns '' → no fires → empty feed). owl stays PRIMARY; this only
// catches it when the provider errors, so Ozzie keeps watching during owl outages.
const FALLBACK = process.env.OZZIE_FALLBACK_MODEL || 'anthropic/claude-3.5-haiku';
const COOLDOWN_MIN = Number(process.env.SENTINEL_COOLDOWN_MIN || 360); // don't repeat a headline for 6h
const MIN_CONFIDENCE = Number(process.env.SENTINEL_MIN_CONFIDENCE || 0.62);

export type Sev = 'low' | 'medium' | 'high' | 'critical';
const SEV_EMOJI: Record<Sev, string> = { low: '🟢', medium: '🟡', high: '🟠', critical: '🔴' };
const SEV_RANK: Record<Sev, number> = { low: 1, medium: 2, high: 3, critical: 4 };

/* ── The network: 8 categories, 50 channels, each with what it watches ── */
export const CATEGORIES: { key: string; label: string; channels: { id: string; watch: string }[] }[] = [
  { key: 'cyber', label: 'Cyber & Digital Threat', channels: [
    { id: 'cve-critical', watch: 'newly disclosed actively-exploited vulnerabilities (CISA KEV / NVD), especially in widely-used software or vendors with critical-infrastructure or government exposure' },
    { id: 'supply-chain-compromise', watch: 'compromised packages/dependencies or build-tooling (npm/PyPI/CI), poisoned developer ecosystems, vendor backdoors' },
    { id: 'ransomware-watch', watch: 'ransomware group activity, leak-site victim posts, sector-targeting waves' },
    { id: 'zero-day-chatter', watch: 'accelerating exploit chatter or PoC release for an unpatched flaw across multiple sources' },
    { id: 'data-breach', watch: 'disclosed breaches and the organizations/sectors affected' },
    { id: 'nation-state-apt', watch: 'APT campaigns, state-linked TTP/indicator clustering, attribution signals' },
    { id: 'cred-leak', watch: 'credential dumps, infostealer telemetry, exposed secrets tied to known orgs' },
    { id: 'ics-ot-threats', watch: 'industrial control / OT / SCADA advisories and incidents' },
    { id: 'cloud-saas-incident', watch: 'major cloud/SaaS provider incidents and whether attack-linked' },
    { id: 'lookalike-phishing', watch: 'newly registered look-alike domains or certificate anomalies impersonating notable brands' },
  ] },
  { key: 'geopolitical', label: 'Geopolitical & Military', channels: [
    { id: 'military-mobilization', watch: 'troop/asset movement, mobilization, basing changes (events + flight/vessel anomalies)' },
    { id: 'conflict-escalation', watch: 'rising escalation in a region — event density + hostile tone spikes' },
    { id: 'airspace-anomaly', watch: 'unusual military air activity, NOTAMs, airspace closures' },
    { id: 'naval-dark-ships', watch: 'notable naval movements or AIS-dark vessels near sensitive areas' },
    { id: 'border-tensions', watch: 'border incidents and clustering of cross-border friction' },
    { id: 'coup-instability', watch: 'government instability, coup signals, leadership crises' },
    { id: 'strike-launch', watch: 'missile launches, strikes, or kinetic events' },
    { id: 'sanctions-evasion', watch: 'sanctioned-entity networks — shell companies, vessels, and corporate links forming evasion structures' },
    { id: 'diplomatic-rupture', watch: 'embassy actions, recalls, treaty breaks, expulsions' },
    { id: 'civil-unrest', watch: 'large-scale protest or unrest emergence' },
  ] },
  { key: 'financial', label: 'Financial & Markets', channels: [
    { id: 'market-shock', watch: 'abnormal index/volatility moves cross-referenced with a causal news driver' },
    { id: 'insider-filing-anomaly', watch: 'SEC Form 4 clustering, unusual insider selling/buying' },
    { id: 'm-and-a-signals', watch: 'merger/acquisition leading indicators and rumors' },
    { id: 'bankruptcy-distress', watch: 'corporate distress signals — filings, credit, news converging' },
    { id: 'crypto-whale-moves', watch: 'large on-chain transfers and notable exchange flows' },
    { id: 'stablecoin-depeg', watch: 'stablecoin peg deviations and contagion risk' },
    { id: 'commodity-shock', watch: 'oil/gas/metals/grain shocks and the underlying cause' },
    { id: 'fraud-enforcement', watch: 'emerging fraud schemes and regulatory/enforcement actions' },
  ] },
  { key: 'infrastructure', label: 'Infrastructure & Energy', channels: [
    { id: 'grid-stress', watch: 'power-grid emergencies, large outages, capacity stress' },
    { id: 'pipeline-refinery', watch: 'pipeline/refinery incidents and energy-supply disruption' },
    { id: 'bgp-internet-outage', watch: 'BGP route leaks/hijacks or large-scale connectivity loss' },
    { id: 'gps-jamming', watch: 'GPS/GNSS jamming or spoofing clusters' },
    { id: 'undersea-cable', watch: 'submarine cable faults or suspicious activity near them' },
    { id: 'nuclear-facility', watch: 'nuclear facility events, IAEA signals, safety incidents' },
  ] },
  { key: 'disaster', label: 'Natural & Disaster', channels: [
    { id: 'major-earthquake', watch: 'M6+ earthquakes and cascading impact to population/infrastructure' },
    { id: 'wildfire-spread', watch: 'fast-growing wildfires threatening population or critical assets' },
    { id: 'severe-weather', watch: 'cyclones/hurricanes and high-impact severe weather with exposure' },
    { id: 'volcano-aviation', watch: 'eruptions and ash clouds with aviation/population impact' },
    { id: 'flood-tsunami', watch: 'major flood or tsunami warnings and exposure' },
    { id: 'space-weather', watch: 'solar storms with grid/satellite/comms impact' },
  ] },
  { key: 'corporate', label: 'Corporate & Supply Chain', channels: [
    { id: 'exec-departures', watch: 'clustering of C-suite departures signaling leadership/financial risk' },
    { id: 'port-factory-disruption', watch: 'port or manufacturing disruption with supply-chain ripple' },
    { id: 'recall-safety', watch: 'product recalls and the supply chains they implicate' },
    { id: 'labor-strike', watch: 'strike/labor-action emergence with operational impact' },
    { id: 'vendor-concentration', watch: 'single-point-of-failure vendor stress affecting many downstream firms' },
  ] },
  { key: 'biohealth', label: 'Bio, Health & Society', channels: [
    { id: 'outbreak-biothreat', watch: 'disease outbreak or biothreat signals and spread' },
    { id: 'drug-shortage', watch: 'pharmaceutical supply disruptions and shortages' },
    { id: 'food-security', watch: 'food-supply, crop-failure, or famine signals' },
  ] },
];

/* #black-swan + #daily-intel-digest are handled specially (cross-domain fusion + roll-up). */
export const FUSION_CHANNEL = 'black-swan';
export const DIGEST_CHANNEL = 'daily-intel-digest';

export interface Analysis { means: string; matters: string; watch: string; }
export interface Fire { channel: string; severity: Sev; headline: string; pattern: string; entities: string[]; confidence: number; analysis?: Analysis; }

/* ── helpers ── */
export async function snapshot(): Promise<string> {
  try {
    const r = await fetch(`${MIND_BASE}/developer/v1/query`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': MIND_KEY },
      body: JSON.stringify({ query: 'Summarize the most significant intelligence in the graph from the most recent ingestion: actively-exploited vulnerabilities, notable companies/organizations/people, geopolitical and disaster events, and — most importantly — any CROSS-SOURCE connections where one entity or event links to others across different domains. Be specific with names, counts, and the connections.', mode: 'hybrid' }),
      signal: AbortSignal.timeout(95000),
    });
    return ((await r.json()) as { response?: string }).response || '';
  } catch { return ''; }
}

async function owl(prompt: string, max = 900): Promise<string> {
  const call = async (model: string) => {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', headers: { 'Authorization': `Bearer ${OPENROUTER_KEY}`, 'Content-Type': 'application/json', 'HTTP-Referer': 'https://osiris.theastraway.com', 'X-Title': 'Osiris Ozzie' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.3, max_tokens: max }),
      signal: AbortSignal.timeout(45000),
    });
    if (!r.ok) throw new Error(`${model} ${r.status}`);
    return ((await r.json()).choices?.[0]?.message?.content || '').trim();
  };
  try { const t = await call(MODEL); if (t) return t; } catch { /* owl flaked — fall back */ }
  try { return await call(FALLBACK); } catch { return ''; }
}

/** Pull the first JSON array/object out of an owl reply (tolerates fences + longcat noise). */
function parseJson<T>(s: string): T | null {
  let t = s.replace(/<\/?longcat[^>]*>/g, '').trim();
  const f = t.match(/```(?:json)?\s*([\s\S]*?)```/); if (f) t = f[1].trim();
  const a = t.indexOf('['), b = t.lastIndexOf(']'), o = t.indexOf('{'), c = t.lastIndexOf('}');
  const slice = (a !== -1 && (a < o || o === -1)) ? t.slice(a, b + 1) : (o !== -1 ? t.slice(o, c + 1) : t);
  try { return JSON.parse(slice) as T; } catch { return null; }
}

const validSev = (s: string): Sev => (['low', 'medium', 'high', 'critical'].includes(s) ? s : 'medium') as Sev;

/** Ask owl which channels in a category have a fire-worthy, graph-grounded pattern. */
export async function evaluateCategory(label: string, channels: { id: string; watch: string }[], snap: string): Promise<Fire[]> {
  if (!snap.trim()) return [];
  const list = channels.map((c) => `- ${c.id}: ${c.watch}`).join('\n');
  const prompt = `You are Ozzie, an OSINT analyst monitoring the "${label}" domain. Below is the latest intelligence from your knowledge graph.

For EACH channel, decide if there is a REAL, currently-significant development WITHIN this domain that warrants an alert. Rules:
- Each alert is about ONE concrete fact/event in THIS domain (a vulnerability, a filing, a quake, a sanction). Report that fact.
- Do NOT connect it to unrelated events in OTHER domains just because they appear in the same snapshot. Cross-domain links are a different lens's job — not yours. Two things happening at the same time is a COINCIDENCE, not a connection. Never write "timed with", "amid", "coordinated with", or "linked to" another domain's event.
- Only fire when the graph actually supports it with named specifics. Do NOT invent. If a channel has nothing, omit it. Most channels will usually have nothing.

CHANNELS:
${list}

INTELLIGENCE SNAPSHOT:
${snap.slice(0, 6000)}

Return ONLY a JSON array (possibly empty) of fires:
[{"channel":"<id>","severity":"low|medium|high|critical","headline":"<=90 chars, specific","pattern":"the concrete evidence in the graph for THIS one event/development — named entities and what makes it significant","entities":["..."],"confidence":0.0-1.0}]`;
  const out = await owl(prompt, 1100);
  const arr = parseJson<Array<Record<string, unknown>>>(out) || [];
  const ids = new Set(channels.map((c) => c.id));
  return arr
    .filter((x) => x && ids.has(String(x.channel)) && Number(x.confidence) >= MIN_CONFIDENCE && x.headline)
    .map((x) => ({ channel: String(x.channel), severity: validSev(String(x.severity)), headline: String(x.headline).slice(0, 140), pattern: String(x.pattern || '').slice(0, 400), entities: Array.isArray(x.entities) ? x.entities.map(String).slice(0, 8) : [], confidence: Math.min(1, Number(x.confidence) || 0) }));
}

/** The cross-domain fusion lens — the KG superpower. */
export async function evaluateFusion(snap: string): Promise<Fire | null> {
  if (!snap.trim()) return null;
  const out = await owl(`You are Ozzie, and you are a HARD SKEPTIC. Look across ALL domains in the intelligence below and find ONE genuine CROSS-DOMAIN connection — events/entities from DIFFERENT areas that share a SPECIFIC, NAMED link.

THE BAR FOR FIRING (all required):
- The SAME named entity — a specific company, person, group, vessel, IP block, CVE, agency, or place — appears in TWO OR MORE different domains in the data below. Name it.
- That shared entity is what links the events. You can point to it in the data; you are not inferring it.
- Mere temporal coincidence is NOT a connection. "Both happened this week," "amid rising tensions," "as X also occurred" — these are COINCIDENCES and you must REJECT them. A shared theme, mood, or region is also not enough.
- If the only thing tying the events together is that they showed up in the same snapshot, return {}. The honest answer is almost always {}. Do not manufacture a plot.

INTELLIGENCE:
${snap.slice(0, 6500)}

Return ONLY JSON (or {} if there is no concrete shared entity): {"fire":true,"severity":"low|medium|high|critical","headline":"<=90 chars","pattern":"name the exact shared entity and the two+ domains it appears in — quote where it appears in the data","entities":["..."],"confidence":0.0-1.0}`, 700);
  const o = parseJson<Record<string, unknown>>(out);
  if (!o || !o.fire || Number(o.confidence) < MIN_CONFIDENCE || !o.headline) return null;
  return { channel: FUSION_CHANNEL, severity: validSev(String(o.severity)), headline: String(o.headline).slice(0, 140), pattern: String(o.pattern || '').slice(0, 400), entities: Array.isArray(o.entities) ? o.entities.map(String).slice(0, 8) : [], confidence: Math.min(1, Number(o.confidence) || 0) };
}

/* ── the analysis pass — the leap from raw alert to intelligence ── */
export async function analyzeFire(f: Fire, snap: string): Promise<Analysis> {
  // For single-domain alerts: analyze the alert's OWN facts only. The #black-swan
  // fusion channel is the ONLY place cross-event connections belong; everywhere else,
  // dragging in other events from the snapshot is exactly the conflation we're killing.
  const isFusion = f.channel === FUSION_CHANNEL;
  const out = await owl(`You are Ozzie, a senior intelligence analyst. An alert just triggered. Write a TIGHT analyst read — no fluff, no restating the headline.

ALERT: [${f.severity}] ${f.headline}
PATTERN: ${f.pattern}
ENTITIES: ${f.entities.join(', ')}

DISCIPLINE:
- Analyze ONLY this alert's own facts and entities (above). ${isFusion ? 'This is the cross-domain fusion alert, so its named shared entity IS the subject — stay on that one link.' : 'Do NOT introduce, reference, or speculate about OTHER events, countries, sanctions, attacks, or filings — even if you can imagine a connection. No "timed with," "amid," "coordinated," "as also," or "part of a broader campaign." One event, analyzed straight.'}
- "Second-order effects" means the direct downstream consequences of THIS event (who is exposed by THIS vulnerability/quake/filing) — NOT a theory linking it to unrelated events.

Return ONLY JSON:
{"means":"what is actually happening with THIS event, in plain terms (1-2 sentences)","matters":"why THIS event matters — who/what is directly exposed, the stakes (1-2 sentences)","watch":"the specific next indicator to watch or action to consider (1 sentence)"}`, 500);
  const o = parseJson<Record<string, unknown>>(out);
  return {
    means: String(o?.means || '').slice(0, 500),
    matters: String(o?.matters || '').slice(0, 500),
    watch: String(o?.watch || '').slice(0, 300),
  };
}

/* ── ingest each analyzed alert back into Ozzie's own MIND (compounding) ── */
export async function rememberFire(f: Fire): Promise<void> {
  if (!MIND_KEY) return;
  const a = f.analysis;
  const content = `# Ozzie Sentinel alert — ${f.channel}\nSeverity: ${f.severity} · Confidence: ${Math.round(f.confidence * 100)}%\nHeadline: ${f.headline}\n\nGraph pattern: ${f.pattern}\n${a ? `\nWhat it means: ${a.means}\nWhy it matters: ${a.matters}\nWatch: ${a.watch}\n` : ''}\nEntities: ${f.entities.join(', ')}\n\nSource: Ozzie Sentinel Network. Entity types: ${f.entities.length ? 'organization, event, location, cve' : 'event'}.`;
  try {
    await fetch(`${MIND_BASE}/developer/v1/documents`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': MIND_KEY },
      body: JSON.stringify({ title: `Sentinel: ${f.headline}`.slice(0, 120), content, source: 'Ozzie Sentinel', tags: ['ozzie', 'sentinel', 'alert', f.channel, f.severity] }),
      signal: AbortSignal.timeout(60000),
    });
  } catch { /* best effort */ }
}

/* ── recent analyzed feed (powers the $5 web/console Sentinel view) ── */
const FEED = `${DIR}/sentinel_feed.json`;
export async function appendFeed(fires: Fire[]): Promise<void> {
  if (!fires.length) return;
  let cur: Array<Fire & { at: number }> = [];
  try { cur = JSON.parse(await fs.readFile(FEED, 'utf8')); } catch { /* fresh */ }
  const now = Date.now();
  const next = [...fires.map((f) => ({ ...f, at: now })), ...cur].slice(0, 300);
  try { await fs.mkdir(DIR, { recursive: true }); } catch { /* exists */ }
  await fs.writeFile(FEED, JSON.stringify(next));
}
export async function readFeed(limit = 60): Promise<Array<Fire & { at: number }>> {
  try { return (JSON.parse(await fs.readFile(FEED, 'utf8')) as Array<Fire & { at: number }>).slice(0, limit); } catch { return []; }
}

/* ── dedup / cooldown state ── */
type State = Record<string, { hash: string; sev: number; at: number }>;
async function readState(): Promise<State> { try { return JSON.parse(await fs.readFile(STATE, 'utf8')); } catch { return {}; } }
async function writeState(s: State): Promise<void> { try { await fs.mkdir(DIR, { recursive: true }); } catch { /* exists */ } await fs.writeFile(STATE, JSON.stringify(s)); }
// Key on stable entities (a CVE id recurs across sweeps even when owl rewords the
// headline) so the same underlying event doesn't re-fire every tick. Fall back to
// headline keywords only when no entities were extracted.
const keyOf = (f: Fire) => {
  // Anchor on the single most-specific entity (e.g. a CVE id) so owl rewording the
  // entity list doesn't slip a duplicate past the cooldown. Scope by channel.
  const anchor = [...f.entities].sort((a, b) => b.length - a.length)[0];
  if (anchor) return `${f.channel}:${anchor.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
  const w = (f.headline.toLowerCase().match(/[a-z0-9]+/g) || []).filter((x) => x.length > 4).sort()[0] || 'x';
  return `${f.channel}:${w}`;
};

/** Keep only fresh fires (new headline, or escalated severity), update state. */
export async function dedupe(fires: Fire[]): Promise<Fire[]> {
  const st = await readState();
  const now = Date.now();
  const out: Fire[] = [];
  for (const f of fires) {
    const prev = st[f.channel];
    const h = keyOf(f);
    const fresh = !prev || prev.hash !== h || (now - prev.at) > COOLDOWN_MIN * 60000 || SEV_RANK[f.severity] > prev.sev;
    if (fresh) { out.push(f); st[f.channel] = { hash: h, sev: SEV_RANK[f.severity], at: now }; }
  }
  await writeState(st);
  return out;
}

/* ── posting ── */
function hooks(): Record<string, string> {
  try { return JSON.parse(process.env.DISCORD_SENTINEL_WEBHOOKS || '{}'); } catch { return {}; }
}
function format(f: Fire): string {
  const conf = Math.round(f.confidence * 100);
  const a = f.analysis;
  const ents = f.entities.length ? `\n**Entities:** ${f.entities.join(' · ')}` : '';
  const analysis = a && (a.means || a.matters)
    ? `\n🧠 **What it means:** ${a.means}\n⚠️ **Why it matters:** ${a.matters}${a.watch ? `\n👁️ **Watch:** ${a.watch}` : ''}`
    : '';
  return `${SEV_EMOJI[f.severity]} **${f.severity.toUpperCase()} — ${f.headline}**\n🔗 **Pattern:** ${f.pattern}${analysis}${ents}\n*Confidence ${conf}% · Ozzie Sentinel · analyzed + cross-referenced from MIND*`;
}
export async function postFire(f: Fire): Promise<boolean> {
  const url = hooks()[f.channel];
  if (!url) return false;
  try {
    await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: format(f), allowed_mentions: { parse: [] } }), signal: AbortSignal.timeout(15000) });
    return true;
  } catch { return false; }
}
