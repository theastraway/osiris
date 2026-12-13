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
import { orFetch, errText } from './openrouter';
import { fireSources, gatePublicPost } from './provenance-cite';
import type { ProvSource } from './ingest-core';
import { fireItemSources, itemsBlock, itemsForDomain, refIds, recordAlreadyPosted, sharedUrls, type RefItem } from './source-items';
import { lowSignalReason, selectFires, LOW_SEV_MARGIN, DEFAULT_SELECT, type SelectConfig } from './sentinel-quality';

const DIR = process.env.OSIRIS_DATA_DIR || '/data';
const MIND_BASE = process.env.OSIRIS_MIND_BASE_URL || 'https://mindapp.onrender.com';
const MIND_KEY = process.env.OSIRIS_MIND_API_KEY || '';
const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY || '';
const MODEL = process.env.OZZIE_MODEL || 'openrouter/owl-alpha';
// owl-alpha is a stealth/alpha model and goes through provider flakes (intermittent
// 400s). Without a fallback, a flaky owl silently zeroes out the whole sweep (every
// category eval returns '' → no fires → empty feed). owl stays PRIMARY; this only
// catches it when the provider errors, so Ozzie keeps watching during owl outages.
const FALLBACK = process.env.OZZIE_FALLBACK_MODEL || 'anthropic/claude-3.5-haiku';
// Dec 12 2026 (to-do 144a4133): the 6h per-channel cooldown let the same stale story re-fire
// 4x a day (conflict-escalation: 43 fires/24h on 3 stories). Dedup is now entity-based across
// channels over a 72h window, with per-channel and network 24h ceilings (sentinel-quality.ts).
const SELECT: SelectConfig = {
  dedupWindowMs: Number(process.env.SENTINEL_DEDUP_HOURS || 72) * 3600_000,
  channelDailyMax: Number(process.env.SENTINEL_CHANNEL_DAILY_MAX || DEFAULT_SELECT.channelDailyMax),
  networkDailyMax: Number(process.env.SENTINEL_NETWORK_DAILY_MAX || DEFAULT_SELECT.networkDailyMax),
  // The 24h before this deploy held 171 pre-fix noise fires; counting them would block fresh
  // real alerts for a day. Ceilings start counting at the deploy; the cutoff ages out by itself.
  ceilingSince: Date.parse(process.env.SENTINEL_CEILING_SINCE || '2026-12-12T20:09:00Z'),
};
export const SELECT_CONFIG = SELECT;
const LEDGER = `${DIR}/sentinel_candidates.json`;
const MIN_CONFIDENCE = Number(process.env.SENTINEL_MIN_CONFIDENCE || 0.62);
const TUNING = `${DIR}/sentinel_tuning.json`;

/* ── self-review tuning — per-channel confidence-threshold offsets, written by the
   nightly Lab self-review loop (/api/ozzie/cron/self-review), bounded ±0.25 (Dec 12 2026).
   Effective floor for a channel = MIN_CONFIDENCE + offsets[channel]. ── */
export interface Tuning { offsets: Record<string, number>; updatedAt?: string; lastAssessment?: string; stats?: Record<string, import('./sentinel-quality').ChannelStat>; history?: import('./sentinel-quality').HistoryPoint[]; lastDecisions?: unknown[] }
export async function readTuning(): Promise<Tuning> {
  try { const t = JSON.parse(await fs.readFile(TUNING, 'utf8')); return { offsets: {}, ...t }; } catch { return { offsets: {} }; }
}
export async function writeTuning(t: Tuning): Promise<void> {
  try { await fs.mkdir(DIR, { recursive: true }); } catch { /* exists */ }
  await fs.writeFile(TUNING, JSON.stringify(t));
}
export const channelFloor = (t: Tuning, channel: string) =>
  Math.max(0.3, Math.min(0.95, MIN_CONFIDENCE + (t.offsets[channel] || 0)));

export type Sev = 'low' | 'medium' | 'high' | 'critical';
const SEV_EMOJI: Record<Sev, string> = { low: '🟢', medium: '🟡', high: '🟠', critical: '🔴' };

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
export interface Fire { channel: string; severity: Sev; headline: string; pattern: string; entities: string[]; confidence: number; analysis?: Analysis; items?: string[]; sources?: ProvSource[]; discord?: 'posted' | 'held' | 'duplicate' | 'failed' | 'no-hook'; }

/** Sentinel category key for a channel; null for the cross-domain fusion channel. */
export function categoryOf(channel: string): string | null {
  if (channel === FUSION_CHANNEL) return null;
  return CATEGORIES.find((c) => c.channels.some((ch) => ch.id === channel))?.key || null;
}

/* Primary-source records shown to the model beside the snapshot (to-do 045e3f51). The snapshot is
   MIND's synthesis and carries no URLs; these items carry their own, and a fire may cite an item
   only when that item backs it (source-items.ts fireItemSources). */
function recordsSection(items: RefItem[]): string {
  const block = itemsBlock(items);
  return block ? `\n\nPRIMARY SOURCE RECORDS (each has its own official source link; cite by id):\n${block}` : '';
}
const ITEM_RULE = '\n- "items": the ids (e.g. "S3") of the PRIMARY SOURCE RECORDS that directly state THIS fact. Only list a record that names the same entity and the same event. If none does, use []. Never list a record just because it is nearby.';
const parseItems = (v: unknown): string[] => (Array.isArray(v) ? refIds(v.map(String).join(' ')).slice(0, 6) : []);

/* ── helpers ── */
const SNAPSHOT_QUERY = 'Summarize the most significant intelligence in the graph from the most recent ingestion: actively-exploited vulnerabilities, notable companies/organizations/people, geopolitical and disaster events, and — most importantly — any CROSS-SOURCE connections where one entity or event links to others across different domains. Be specific with names, counts, and the connections.';

let lastSnapErr = '';
export const lastSnapshotError = () => lastSnapErr;
async function queryGraph(mode: string): Promise<string> {
  try {
    const r = await fetch(`${MIND_BASE}/developer/v1/query`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': MIND_KEY },
      body: JSON.stringify({ query: SNAPSHOT_QUERY, mode }),
      signal: AbortSignal.timeout(95000),
    });
    if (!r.ok) { lastSnapErr = `${mode} HTTP ${r.status}`; return ''; }
    const resp = ((await r.json()) as { response?: string }).response || '';
    // The backend returns the literal string "None" / a no-context apology when
    // retrieval finds nothing — treat those as empty so the fallback engages.
    if (!resp || resp.trim() === 'None' || /\[no-context\]|not able to provide an answer/i.test(resp)) { lastSnapErr = `${mode} returned no context`; return ''; }
    return resp;
  } catch (e) { lastSnapErr = `${mode} ${errText(e)}`; return ''; }
}

/**
 * Graph snapshot for the sweep. Prefers hybrid (graph traversal — Ozzie's
 * cross-domain superpower). Falls back to naive (pure chunk-vector retrieval)
 * when hybrid returns nothing, so Ozzie keeps watching during a partial
 * embedding reindex where entity/relationship vector stores are still
 * mid-migration but the chunk store is healthy. Auto-restores to hybrid the
 * moment the graph stores are reindexed — no intervention needed.
 */
export async function snapshot(): Promise<string> {
  lastSnapErr = '';
  const hybrid = await queryGraph('hybrid');
  if (hybrid) return hybrid;
  // One transient Render/MIND blip used to make a whole sweep BROKEN (LIFE fe1449c4):
  // retry hybrid once after a pause, then fall back to naive.
  await new Promise((r) => setTimeout(r, 8000));
  const again = await queryGraph('hybrid');
  if (again) return again;
  return await queryGraph('naive');
}

/* ── LLM health for the current sweep — the "no-signal vs broken-detection" guard.
   Every owl() call records whether ANY model answered. If none did, the sweep is
   BROKEN (key revoked, model retired, provider down), not quiet, and the run log
   must say so instead of a silent "candidates 0". (Aug 18 → Dec 2 2026 Ozzie ran
   blind for 3.5 months because a disabled OpenRouter key looked like "no signal".) ── */
export interface LlmStats { calls: number; answered: number; errors: string[]; proposed: number; belowFloor: number; lowSignal: number }
let llm: LlmStats = { calls: 0, answered: 0, errors: [], proposed: 0, belowFloor: 0, lowSignal: 0 };
export function resetLlmStats(): void { llm = { calls: 0, answered: 0, errors: [], proposed: 0, belowFloor: 0, lowSignal: 0 }; ledger = []; }
export function getLlmStats(): LlmStats { return { ...llm, errors: [...llm.errors] }; }

/* ── candidate ledger (LIFE f4cc652c): every proposal with what happened to it, so the
   self-review critic and the owl-review export can see fired AND suppressed items. ── */
export interface LedgerRow { at: number; channel: string; severity: Sev; headline: string; pattern: string; entities: string[]; confidence: number; floor: number; status: 'fired' | 'below-floor' | 'low-signal' | 'duplicate' | 'ceiling' | 'channel-cap'; reason: string }
let ledger: LedgerRow[] = [];
export function noteCandidate(f: Omit<Fire, 'analysis'>, floor: number, status: LedgerRow['status'], reason = ''): void {
  ledger.push({ at: Date.now(), channel: f.channel, severity: f.severity, headline: f.headline.slice(0, 140), pattern: f.pattern.slice(0, 240), entities: f.entities.slice(0, 8), confidence: f.confidence, floor: Math.round(floor * 100) / 100, status, reason: reason.slice(0, 160) });
}
export async function flushLedger(): Promise<number> {
  if (!ledger.length) return 0;
  let cur: LedgerRow[] = [];
  try { cur = JSON.parse(await fs.readFile(LEDGER, 'utf8')); } catch { /* fresh */ }
  const next = [...ledger, ...cur].slice(0, 1500);
  try { await fs.mkdir(DIR, { recursive: true }); } catch { /* exists */ }
  await fs.writeFile(LEDGER, JSON.stringify(next));
  const n = ledger.length; ledger = []; return n;
}
export async function readLedger(): Promise<LedgerRow[]> {
  try { return JSON.parse(await fs.readFile(LEDGER, 'utf8')); } catch { return []; }
}
const noteErr = (e: string) => { if (llm.errors.length < 6 && !llm.errors.includes(e)) llm.errors.push(e); };

/** Cheap, free auth check (GET /api/v1/key). Returns '' when the key is usable, else the reason. */
export async function llmPreflight(): Promise<string> {
  if (!OPENROUTER_KEY) return 'OPENROUTER_API_KEY is not set';
  try {
    // 4 tries on fresh connections: one stalled TLS connect must not mark a sweep BROKEN.
    const r = await orFetch('https://openrouter.ai/api/v1/key', { headers: { Authorization: `Bearer ${OPENROUTER_KEY}` } }, { attempts: 4, timeoutMs: 15000 });
    if (r.ok) return '';
    const body = (await r.text()).slice(0, 160);
    let msg = body; try { msg = JSON.parse(body)?.error?.message || body; } catch { /* raw */ }
    return `OpenRouter key rejected: ${r.status} ${String(msg).replace(/\.+$/, '')}`;
  } catch (e) { return `${UNREACHABLE}: ${errText(e)}`; }
}
const UNREACHABLE = 'OpenRouter unreachable';
/** Preflight said the network path failed (not the key). The sweep still runs: each
 *  owl call retries on its own, and Guard 2 reports BROKEN if no model answered. */
export const isNetworkProblem = (p: string) => p.startsWith(UNREACHABLE);

async function owl(prompt: string, max = 900): Promise<string> {
  const call = async (model: string) => {
    const r = await orFetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', headers: { 'Authorization': `Bearer ${OPENROUTER_KEY}`, 'Content-Type': 'application/json', 'HTTP-Referer': 'https://osiris.theastraway.com', 'X-Title': 'Osiris Ozzie' },
      // reasoning off: deepseek-v4-flash otherwise spends the whole max_tokens budget on hidden
      // reasoning and returns EMPTY content (~40% of Dec 12 calls: "7/13 LLM ok"), which silently
      // dropped whole categories from a sweep and still billed the tokens.
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.3, max_tokens: max, reasoning: { enabled: false } }),
    }, { attempts: 3, timeoutMs: 45000 });
    if (!r.ok) {
      let msg = ''; try { msg = (await r.text()).slice(0, 200); msg = JSON.parse(msg)?.error?.message || msg; } catch { /* raw */ }
      throw new Error(`${model} ${r.status}${msg ? ' ' + msg : ''}`);
    }
    return ((await r.json()).choices?.[0]?.message?.content || '').trim();
  };
  llm.calls++;
  try { const t = await call(MODEL); if (t) { llm.answered++; return t; } noteErr(`${MODEL} empty reply`); } catch (e) { noteErr(`${MODEL}: ${errText(e)}`); }
  try { const t = await call(FALLBACK); if (t) llm.answered++; else noteErr(`${FALLBACK} empty reply`); return t; } catch (e) { noteErr(`${FALLBACK}: ${errText(e)}`); return ''; }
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
export async function evaluateCategory(label: string, channels: { id: string; watch: string }[], snap: string, items: RefItem[] = []): Promise<Fire[]> {
  if (!snap.trim()) return [];
  const list = channels.map((c) => `- ${c.id}: ${c.watch}`).join('\n');
  const prompt = `You are Ozzie, an OSINT analyst monitoring the "${label}" domain. Below is the latest intelligence from your knowledge graph.

For EACH channel, decide if there is a REAL, currently-significant development WITHIN this domain that warrants an alert. Rules:
- Each alert is about ONE concrete fact/event in THIS domain (a vulnerability, a filing, a quake, a sanction). Report that fact.
- Do NOT connect it to unrelated events in OTHER domains just because they appear in the same snapshot. Cross-domain links are a different lens's job — not yours. Two things happening at the same time is a COINCIDENCE, not a connection. Never write "timed with", "amid", "coordinated with", or "linked to" another domain's event.
- Only fire when the graph actually supports it with named specifics. Do NOT invent. If a channel has nothing, omit it. Most channels will usually have nothing.${items.length ? ITEM_RULE : ''}

CHANNELS:
${list}

INTELLIGENCE SNAPSHOT:
${snap.slice(0, 6000)}${recordsSection(items)}

Return ONLY a JSON array (possibly empty) of fires:
[{"channel":"<id>","severity":"low|medium|high|critical","headline":"<=90 chars, specific","pattern":"the concrete evidence in the graph for THIS one event/development — named entities and what makes it significant","entities":["..."],"confidence":0.0-1.0${items.length ? ',"items":["S#"]' : ''}}]`;
  const out = await owl(prompt, 1100);
  const arr = parseJson<Array<Record<string, unknown>>>(out) || [];
  const ids = new Set(channels.map((c) => c.id));
  const tuning = await readTuning();
  const valid = arr.filter((x) => x && ids.has(String(x.channel)) && x.headline)
    .map((x) => ({ channel: String(x.channel), severity: validSev(String(x.severity)), headline: String(x.headline).slice(0, 140), pattern: String(x.pattern || '').slice(0, 400), entities: Array.isArray(x.entities) ? x.entities.map(String).slice(0, 8) : [], confidence: Math.min(1, Number(x.confidence) || 0), items: parseItems(x.items) }));
  llm.proposed += valid.length;
  return gate(valid, tuning);
}

/** Floor + low-severity margin + low-signal filter; records every rejection in the ledger. */
function gate(valid: Fire[], tuning: Tuning): Fire[] {
  const kept: Fire[] = [];
  for (const f of valid) {
    const floor = channelFloor(tuning, f.channel) + (f.severity === 'low' ? LOW_SEV_MARGIN : 0);
    if (f.confidence < floor) { llm.belowFloor++; noteCandidate(f, floor, 'below-floor', `confidence ${f.confidence} < floor ${Math.round(floor * 100) / 100}`); continue; }
    const why = lowSignalReason(f);
    if (why) { llm.lowSignal++; noteCandidate(f, floor, 'low-signal', why); continue; }
    kept.push(f);
  }
  return kept;
}

/** The cross-domain fusion lens — the KG superpower. */
export async function evaluateFusion(snap: string, items: RefItem[] = []): Promise<Fire | null> {
  if (!snap.trim()) return null;
  const out = await owl(`You are Ozzie, and you are a HARD SKEPTIC. Look across ALL domains in the intelligence below and find ONE genuine CROSS-DOMAIN connection — events/entities from DIFFERENT areas that share a SPECIFIC, NAMED link.

THE BAR FOR FIRING (all required):
- The SAME named entity — a specific company, person, group, vessel, IP block, CVE, agency, or place — appears in TWO OR MORE different domains in the data below. Name it.
- That shared entity is what links the events. You can point to it in the data; you are not inferring it.
- Mere temporal coincidence is NOT a connection. "Both happened this week," "amid rising tensions," "as X also occurred" — these are COINCIDENCES and you must REJECT them. A shared theme, mood, or region is also not enough.
- If the only thing tying the events together is that they showed up in the same snapshot, return {}. The honest answer is almost always {}. Do not manufacture a plot.

INTELLIGENCE:
${snap.slice(0, 6500)}${recordsSection(items)}

Return ONLY JSON (or {} if there is no concrete shared entity): {"fire":true,"severity":"low|medium|high|critical","headline":"<=90 chars","pattern":"name the exact shared entity and the two+ domains it appears in — quote where it appears in the data","entities":["..."],"confidence":0.0-1.0${items.length ? ',"items":["the S# record from EACH domain that names the shared entity"]' : ''}}`, 700);
  const o = parseJson<Record<string, unknown>>(out);
  if (!o || !o.fire || !o.headline) return null;
  const f: Fire = { channel: FUSION_CHANNEL, severity: validSev(String(o.severity)), headline: String(o.headline).slice(0, 140), pattern: String(o.pattern || '').slice(0, 400), entities: Array.isArray(o.entities) ? o.entities.map(String).slice(0, 8) : [], confidence: Math.min(1, Number(o.confidence) || 0), items: parseItems(o.items) };
  llm.proposed++;
  return gate([f], await readTuning())[0] || null;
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

/* Alerts are NOT written back into MIND. @ozzie is a public Featured MIND that only
   holds cited primary-source records (Tier-1/2 provenance gate). An alert is the
   model's own inference ("what it means", "graph pattern"), so writing it back
   let later dossiers repeat that speculation as fact (to-do a11fbeb7, Dec 12 2026).
   Alerts live in sentinel_feed.json (appendFeed) and Discord instead. */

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

/* ── selection: entity dedup (72h, cross-channel) + one per channel per sweep + 24h ceilings.
   History is the fired feed itself, so ceilings count real fires, not a side file. ── */
export async function dedupe(cands: Fire[]): Promise<{ fires: Fire[]; suppressed: number }> {
  const tuning = await readTuning();
  const history = await readFeed(300);
  const { fires, suppressed } = selectFires(cands, history, Date.now(), SELECT);
  for (const s of suppressed) noteCandidate(s.fire, channelFloor(tuning, s.fire.channel), s.status, s.reason);
  for (const f of fires) noteCandidate(f, channelFloor(tuning, f.channel), 'fired');
  return { fires, suppressed: suppressed.length };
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
/**
 * Post one fire to its Discord channel, only when it is grounded (to-do 07f6e32b): the fire
 * needs a Tier-1/2 source: a primary-source record that backs it (source-items.ts, to-do 045e3f51)
 * or, as before, a source in the snapshot it was raised on tied to one of its entities.
 * An ungrounded fire is held (kept in the feed with discord='held', never posted).
 */
export function sourcesForFire(f: Fire, snap: string, items: RefItem[] = []): ProvSource[] {
  const domain = categoryOf(f.channel);
  // Per-item sources first (each backing item lends only its own link), then the PR #9 snapshot
  // rule. The fusion fire only counts per-item sources from two domains.
  const own = fireItemSources(f, domain === null ? items : itemsForDomain(items, domain), domain);
  const fromSnap = domain === null ? [] : fireSources(f, snap);
  const seen = new Set<string>(); const out: ProvSource[] = [];
  for (const s of [...own, ...fromSnap]) if (out.length < 4 && !seen.has(s.source_url)) { seen.add(s.source_url); out.push(s); }
  return out;
}
export async function postFire(f: Fire, snap = '', items: RefItem[] = [], history: Array<Fire & { at: number }> = []): Promise<boolean> {
  const url = hooks()[f.channel];
  f.sources = sourcesForFire(f, snap, items);
  if (!url) { f.discord = 'no-hook'; return false; }
  const gate = gatePublicPost(format(f), f.sources);
  if (!gate.post) { f.discord = 'held'; return false; }
  if (recordAlreadyPosted(f.sources, history, Date.now(), SELECT.dedupWindowMs, sharedUrls(items))) { f.discord = 'duplicate'; return false; }
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: gate.content.slice(0, 1990), allowed_mentions: { parse: [] } }), signal: AbortSignal.timeout(15000) });
    f.discord = r.ok ? 'posted' : 'failed';
    return r.ok;
  } catch { f.discord = 'failed'; return false; }
}
