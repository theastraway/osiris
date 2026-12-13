/**
 * Sentinel precision layer (Dec 12 2026, MIND to-do 144a4133).
 *
 * Pure functions only (no I/O) so they are unit-tested in tests/sentinel-quality.test.mjs.
 * Fixes the open Lab critiques in one place:
 *  - low-signal suppression: "No outbreak detected" style fires never post (LIFE 020874b9)
 *  - cross-channel + same-channel entity dedup over a long window, one fire per channel
 *    per sweep, per-channel and network 24h ceilings (LIFE 41a8d64d, 64fa73c6, 5b143555, c69d6087)
 *  - a precision proxy from an independent critic pass, Wilson-bounded so it never saturates
 *    at 1.0, kept separate from pipeline health (LIFE 0bbb35a6, 037abf99, 0a6459b7)
 *  - precision-guarded, channel-adaptive tuning: loosening is only allowed when precision
 *    holds, tightening is forced by noise / low precision / ceilings, and every proposal is
 *    reported as applied or rejected with a reason (LIFE 4f2479bf, 95ba1159, ed867c79,
 *    fd91b508, 50129b68, 976a5ff9, be401676, 0f682cfb)
 */

export type Sev = 'low' | 'medium' | 'high' | 'critical';
export const SEV_RANK: Record<Sev, number> = { low: 1, medium: 2, high: 3, critical: 4 };

export interface FireLike { channel: string; severity: Sev; headline: string; pattern: string; entities: string[]; confidence: number }
export interface PastFire extends FireLike { at: number }

/* ───────────────────────── low-signal suppression ───────────────────────── */

const NEGATIVE = [
  /^\s*(no|none|nothing|zero)\b/i,
  /\bno\b[^.;]{0,60}\b(detected|observed|reported|found|identified|signals?|signs?|evidence|indications?|events?|activity|disruptions?|risk)\b/i,
  /\b(not|none)\s+(detected|observed|reported|found|identified)\b/i,
  /\bpose[sd]?\s+no\b/i,
  /\bnothing\s+(significant|notable|new)\b/i,
];

/** '' when the fire carries a real signal, else why it is noise. */
export function lowSignalReason(f: FireLike): string {
  const head = (f.headline || '').trim();
  const pat = (f.pattern || '').trim();
  if (head.length < 12) return 'empty headline';
  if (NEGATIVE.some((re) => re.test(head))) return 'negative signal (headline says nothing happened)';
  if (/^\s*(no|none|nothing)\b/i.test(pat)) return 'negative signal (pattern says nothing happened)';
  if (pat.length < 25) return 'empty pattern';
  if (!f.entities || f.entities.filter((e) => String(e).trim().length > 1).length === 0) return 'no named entities';
  return '';
}

/** Low severity must clear a higher bar than the channel floor (LIFE 020874b9). */
export const LOW_SEV_MARGIN = 0.1;

/* ───────────────────────────── dedup keys ───────────────────────────── */

const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'amid', 'over', 'after', 'that', 'this', 'their', 'reported', 'reports', 'report', 'latest', 'new', 'against', 'says', 'said', 'about', 'more', 'than', 'its', 'has', 'have', 'was', 'were', 'are', 'near']);
const GENERIC_ENT = new Set(['cisa', 'nvd', 'usa', 'us', 'unitedstates', 'un', 'eu', 'nato', 'government', 'military', 'sec', 'who', 'gdelt', 'mind', 'ozzie']);

const norm = (s: string) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

/** Stable identity keys: CVE ids (strongest) and specific named entities. */
export function entityKeys(f: FireLike): { cves: string[]; ents: string[] } {
  const text = `${f.headline} ${f.pattern} ${(f.entities || []).join(' ')}`;
  const cves = [...new Set((text.match(/CVE-\d{4}-\d{4,7}/gi) || []).map((c) => c.toUpperCase()))];
  const ents = [...new Set((f.entities || []).map(norm).filter((e) => e.length >= 4 && !GENERIC_ENT.has(e) && !/^cve\d+/.test(e) && !/^\d+$/.test(e)))];
  return { cves, ents };
}

export function headlineTokens(h: string): Set<string> {
  return new Set((String(h).toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => w.length > 3 && !STOP.has(w)).map((w) => w.replace(/(ing|ed|es|s)$/, '')));
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let i = 0; for (const x of a) if (b.has(x)) i++;
  return i / (a.size + b.size - i);
}

/** Same underlying event? Same channel needs less evidence than across channels. */
export function isDuplicate(a: FireLike, b: FireLike): boolean {
  const ka = entityKeys(a), kb = entityKeys(b);
  if (ka.cves.some((c) => kb.cves.includes(c))) return true;
  const shared = ka.ents.filter((e) => kb.ents.includes(e)).length;
  const sim = jaccard(headlineTokens(a.headline), headlineTokens(b.headline));
  if (a.channel === b.channel) return shared >= 1 || sim >= 0.4;
  return shared >= 2 || sim >= 0.5;
}

/* ─────────────────────── selection: dedup + ceilings ─────────────────────── */

export interface SelectConfig {
  dedupWindowMs: number;     // an alerted event does not re-fire inside this window unless it escalates
  channelDailyMax: number;   // per-channel 24h ceiling (critical bypasses)
  networkDailyMax: number;   // whole-network 24h ceiling (critical bypasses)
  ceilingSince?: number;     // ceilings ignore fires before this (e.g. pre-fix noise); dedup still uses them
}
export const DEFAULT_SELECT: SelectConfig = { dedupWindowMs: 72 * 3600_000, channelDailyMax: 6, networkDailyMax: 60 };

export interface Suppressed<F> { fire: F; reason: string; status: 'duplicate' | 'ceiling' | 'channel-cap' }

/**
 * Choose which candidates actually fire. History = previously fired alerts (the feed).
 * Highest severity, then confidence, wins a contested slot, so high/critical survive the
 * ceilings (the declared target metric is fires_high_critical).
 */
export function selectFires<F extends FireLike>(cands: F[], history: PastFire[], now: number, cfg: SelectConfig = DEFAULT_SELECT): { fires: F[]; suppressed: Suppressed<F>[] } {
  const recent = history.filter((h) => now - h.at <= cfg.dedupWindowMs);
  const day = history.filter((h) => now - h.at <= 24 * 3600_000 && h.at >= (cfg.ceilingSince || 0));
  const sorted = [...cands].sort((a, b) => (SEV_RANK[b.severity] - SEV_RANK[a.severity]) || (b.confidence - a.confidence));
  const fires: F[] = [];
  const suppressed: Suppressed<F>[] = [];
  for (const c of sorted) {
    const pool: FireLike[] = [...recent, ...fires];
    // Compare against the MOST severe earlier copy: escalation means beating every prior alert
    // on this event, not just the first one found (a 'high' copy let 4 'critical' re-fires through).
    const dupe = pool.filter((h) => isDuplicate(c, h)).sort((x, y) => SEV_RANK[y.severity] - SEV_RANK[x.severity])[0];
    if (dupe && SEV_RANK[c.severity] <= SEV_RANK[dupe.severity]) {
      suppressed.push({ fire: c, reason: `duplicate of ${dupe.channel}: ${dupe.headline.slice(0, 80)}`, status: 'duplicate' });
      continue;
    }
    if (fires.some((f) => f.channel === c.channel)) {
      suppressed.push({ fire: c, reason: 'one fire per channel per sweep', status: 'channel-cap' });
      continue;
    }
    const chan24 = day.filter((h) => h.channel === c.channel).length;
    if (chan24 >= cfg.channelDailyMax && c.severity !== 'critical') {
      suppressed.push({ fire: c, reason: `channel ceiling ${chan24}/${cfg.channelDailyMax} in 24h`, status: 'ceiling' });
      continue;
    }
    const net24 = day.length + fires.length;
    if (net24 >= cfg.networkDailyMax && c.severity !== 'critical') {
      suppressed.push({ fire: c, reason: `network ceiling ${net24}/${cfg.networkDailyMax} in 24h`, status: 'ceiling' });
      continue;
    }
    fires.push(c);
  }
  return { fires, suppressed };
}

/* ───────────────────────────── quality metrics ───────────────────────────── */

/** Wilson score lower bound (95%): a precision estimate that cannot read 1.0 on a small sample. */
export function wilsonLower(tp: number, n: number, z = 1.96): number {
  if (n <= 0) return 0;
  const p = tp / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return Math.max(0, (c - m) / d);
}

export interface Verdict { channel: string; severity: Sev; verdict: 'tp' | 'fp' }

export interface QualityInput {
  sweeps: number; brokenSweeps: number; emptySnaps: number;
  llmCalls: number; llmAnswered: number;
  verdicts: Verdict[];
}
export interface QualityOut {
  snapshot_ok_rate: number; detection_ok_rate: number; llm_answer_rate: number; pipeline_health: number;
  graded: number; precision: number | null; precision_high_critical: number | null; precision_lower_bound: number | null;
  measured_quality: number;
}

const r2 = (x: number) => Math.round(x * 100) / 100;

/**
 * Health and precision are reported separately. measured_quality = Wilson lower bound of the
 * critic-confirmed precision × pipeline health, so a perfect pipeline with an unproven sample
 * is NOT 1.0, and a noisy sweep cannot hide behind healthy plumbing.
 */
export function computeQuality(q: QualityInput): QualityOut {
  const snapshotOk = q.sweeps ? (q.sweeps - q.emptySnaps) / q.sweeps : 0;
  const detectionOk = q.sweeps ? (q.sweeps - q.brokenSweeps) / q.sweeps : 0;
  const answer = q.llmCalls ? q.llmAnswered / q.llmCalls : (q.sweeps ? 0 : 1);
  const health = Math.min(snapshotOk, detectionOk) * (0.5 + 0.5 * answer);
  const n = q.verdicts.length;
  const tp = q.verdicts.filter((v) => v.verdict === 'tp').length;
  const hc = q.verdicts.filter((v) => SEV_RANK[v.severity] >= 3);
  const hcTp = hc.filter((v) => v.verdict === 'tp').length;
  const lb = n ? wilsonLower(tp, n) : null;
  return {
    snapshot_ok_rate: r2(snapshotOk), detection_ok_rate: r2(detectionOk), llm_answer_rate: r2(answer), pipeline_health: r2(health),
    graded: n,
    precision: n ? r2(tp / n) : null,
    precision_high_critical: hc.length ? r2(hcTp / hc.length) : null,
    precision_lower_bound: lb === null ? null : r2(lb),
    measured_quality: lb === null ? 0 : r2(lb * health),
  };
}

/* ─────────────────────── history: saturation + divergence ─────────────────────── */

export interface HistoryPoint { at: string; measured_quality: number; model_quality: number | null; self_quality: number; precision: number | null; fires: number; fires_high_critical: number; confirmed_high_critical: number | null; fire_rate: number | null; snapshot_ok_rate: number; detection_ok_rate: number }

/** Metrics stuck at >= 0.98 for the last `runs` runs carry no information. */
export function saturatedMetrics(hist: HistoryPoint[], runs = 3): string[] {
  if (hist.length < runs) return [];
  const last = hist.slice(-runs);
  const keys: (keyof HistoryPoint)[] = ['measured_quality', 'model_quality', 'self_quality', 'precision', 'snapshot_ok_rate', 'detection_ok_rate'];
  return keys.filter((k) => last.every((h) => typeof h[k] === 'number' && (h[k] as number) >= 0.98)) as string[];
}

/** self vs model quality disagreement worth flagging. */
export const DIVERGENCE_LIMIT = 0.15;

/* ─────────────────────── precision-guarded adaptive tuning ─────────────────────── */

export interface ChannelStat { precisionEma: number | null; firesEma: number; graded: number; lastDir: -1 | 0 | 1 }
export interface TuneConfig { maxOffset: number; maxDeltaPerNight: number; precisionTarget: number; channelDailyMax: number; networkDailyMax: number; emaAlpha: number }
export const DEFAULT_TUNE: TuneConfig = { maxOffset: 0.25, maxDeltaPerNight: 0.05, precisionTarget: 0.7, channelDailyMax: 6, networkDailyMax: 60, emaAlpha: 0.3 };

export interface Proposal { channel: string; delta: number; reason: string; by: 'model' | 'rule' }
export interface Decision extends Proposal { offset: number; applied: boolean; rejected_reason?: string }

export interface TuneInput {
  channels: string[];
  offsets: Record<string, number>;
  stats: Record<string, ChannelStat>;
  firesByChannel: Record<string, number>;
  verdicts: Verdict[];
  networkPrecision: number | null;
  prevNetworkPrecision: number | null;
  networkFires24: number;
  modelProposals: Proposal[];
  healthy: boolean;
}
export interface TuneOut { offsets: Record<string, number>; stats: Record<string, ChannelStat>; decisions: Decision[]; status: 'frozen-unhealthy' | 'applied' | 'no-change-needed' | 'all-rejected' }

/** Update per-channel moving averages from tonight's data (runs even when frozen, it is just bookkeeping). */
export function updateStats(channels: string[], stats: Record<string, ChannelStat>, firesByChannel: Record<string, number>, verdicts: Verdict[], alpha: number): Record<string, ChannelStat> {
  const out: Record<string, ChannelStat> = {};
  for (const ch of channels) {
    const s = stats[ch] || { precisionEma: null, firesEma: 0, graded: 0, lastDir: 0 };
    const v = verdicts.filter((x) => x.channel === ch);
    let p = s.precisionEma;
    if (v.length) {
      const tonight = v.filter((x) => x.verdict === 'tp').length / v.length;
      p = p === null ? tonight : p + alpha * (tonight - p);
    }
    out[ch] = { precisionEma: p === null ? null : Math.round(p * 1000) / 1000, firesEma: Math.round((s.firesEma + alpha * ((firesByChannel[ch] || 0) - s.firesEma)) * 100) / 100, graded: s.graded + v.length, lastDir: s.lastDir };
  }
  return out;
}

/**
 * Decide tonight's threshold moves. Positive delta = stricter. Rules:
 *  - Frozen when the pipeline is unhealthy: an outage is not a threshold problem.
 *  - Forced tightening: channel over its ceiling or noisy (fires EMA > 75% of ceiling), channel
 *    precision EMA under target, or the network over its daily ceiling.
 *  - Loosening (from the model or the quiet-network rule) must pass the precision guardrail:
 *    network precision known, >= target and not below last run; channel precision EMA >= target
 *    + 0.05 when known; network under 60% of its ceiling; and never two loosenings of the same
 *    channel in a row (no monotonic drift). Otherwise it is rejected with the reason.
 */
export function planTuning(t: TuneInput, cfg: TuneConfig = DEFAULT_TUNE): TuneOut {
  const offsets = { ...t.offsets };
  const stats = updateStats(t.channels, t.stats, t.firesByChannel, t.verdicts, cfg.emaAlpha);
  const decisions: Decision[] = [];
  if (!t.healthy) return { offsets, stats, decisions, status: 'frozen-unhealthy' };

  const proposals: Proposal[] = [];
  const overNetwork = t.networkFires24 >= cfg.networkDailyMax;
  for (const ch of t.channels) {
    const n = t.firesByChannel[ch] || 0;
    const s = stats[ch];
    if (n > cfg.channelDailyMax) proposals.push({ channel: ch, delta: 0.05, reason: `over channel ceiling: ${n} fires in 24h (max ${cfg.channelDailyMax})`, by: 'rule' });
    else if (s.firesEma > cfg.channelDailyMax * 0.75) proposals.push({ channel: ch, delta: 0.03, reason: `noisy: fires EMA ${s.firesEma}/day`, by: 'rule' });
    else if (s.precisionEma !== null && s.graded >= 3 && s.precisionEma < cfg.precisionTarget) {
      const d = Math.max(0.02, Math.min(cfg.maxDeltaPerNight, (cfg.precisionTarget - s.precisionEma) * 0.15));
      proposals.push({ channel: ch, delta: Math.round(d * 1000) / 1000, reason: `precision EMA ${s.precisionEma} < target ${cfg.precisionTarget}`, by: 'rule' });
    } else if (overNetwork && t.networkFires24 > 0 && n / t.networkFires24 > 0.1) {
      proposals.push({ channel: ch, delta: 0.03, reason: `network ceiling hit (${t.networkFires24}/${cfg.networkDailyMax}); channel is ${Math.round((100 * n) / t.networkFires24)}% of fires`, by: 'rule' });
    }
  }
  // Quiet-network decay toward neutral, only as a loosening proposal (guarded below).
  const quiet = t.networkFires24 <= Math.max(2, Math.floor(cfg.networkDailyMax * 0.1));
  if (quiet) for (const ch of t.channels) if ((offsets[ch] || 0) > 0 && !(t.firesByChannel[ch] || 0)) proposals.push({ channel: ch, delta: -0.02, reason: `quiet network (${t.networkFires24} fires/24h), floor raised`, by: 'rule' });
  // Model proposals come last: rules win a channel they already touched.
  for (const p of t.modelProposals) proposals.push({ ...p, by: 'model' });

  const loosenBlock = (ch: string): string => {
    if (t.networkPrecision === null) return 'no graded precision yet: loosening needs evidence';
    if (t.networkPrecision < cfg.precisionTarget) return `network precision ${t.networkPrecision} < target ${cfg.precisionTarget}`;
    if (t.prevNetworkPrecision !== null && t.networkPrecision < t.prevNetworkPrecision) return `precision falling (${t.prevNetworkPrecision} -> ${t.networkPrecision})`;
    if (t.networkFires24 >= cfg.networkDailyMax * 0.6) return `network fire volume ${t.networkFires24} >= 60% of ceiling ${cfg.networkDailyMax}`;
    const s = stats[ch];
    if (s && s.precisionEma !== null && s.precisionEma < cfg.precisionTarget + 0.05) return `channel precision EMA ${s.precisionEma} too low to loosen`;
    if (s && s.lastDir === -1) return 'loosened last run: no consecutive loosening';
    return '';
  };

  const touched = new Set<string>();
  for (const p of proposals) {
    if (!t.channels.includes(p.channel)) continue;
    const delta = Math.max(-cfg.maxDeltaPerNight, Math.min(cfg.maxDeltaPerNight, Number(p.delta) || 0));
    const cur = offsets[p.channel] || 0;
    const base: Decision = { ...p, delta, offset: cur, applied: false };
    if (!delta) continue;
    if (touched.has(p.channel)) { decisions.push({ ...base, rejected_reason: 'channel already adjusted this run' }); continue; }
    if (delta < 0) {
      const why = loosenBlock(p.channel);
      if (why) { decisions.push({ ...base, rejected_reason: `precision guardrail: ${why}` }); continue; }
    }
    const next = Math.round(Math.max(-cfg.maxOffset, Math.min(cfg.maxOffset, cur + delta)) * 1000) / 1000;
    if (next === cur) { decisions.push({ ...base, rejected_reason: `at bound ${cur}` }); continue; }
    offsets[p.channel] = next; touched.add(p.channel);
    decisions.push({ ...base, offset: next, applied: true });
  }
  for (const ch of t.channels) stats[ch].lastDir = touched.has(ch) ? (offsets[ch] > (t.offsets[ch] || 0) ? 1 : -1) : 0;
  const applied = decisions.filter((d) => d.applied).length;
  const status = applied ? 'applied' : decisions.length ? 'all-rejected' : 'no-change-needed';
  return { offsets, stats, decisions, status };
}
