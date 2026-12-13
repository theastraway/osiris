/**
 * Carry Tier-1/2 sources through to Ozzie's derived documents (analyst dossiers).
 * MIND to-do 1103f15e, Dec 12 2026.
 *
 * @ozzie is a public Featured MIND, so MIND refuses (422 provenance_rejected) any document
 * without Tier-1/2 provenance. A dossier is analysis written over documents that were
 * ingested WITH Tier-1/2 provenance, and their source URLs sit in the retrieved graph
 * context. This pulls those URLs back out, keeps only the publishers Ozzie ingests from
 * (all on MINDapp services/provenance_allowlist.py), and returns them as the dossier's
 * provenance. No allowlisted URL in the context means no provenance, so the dossier is
 * not written: the analyst never invents a source.
 *
 * Pure: no I/O, no '@/' imports, so `node --test tests/` imports it directly.
 */
import type { ProvSource } from './ingest-core';

/** Host suffix -> publisher, for every Tier-1/2 publisher Ozzie ingests from. */
const PUBLISHERS: Array<[string, string]> = [
  ['nvd.nist.gov', 'NIST National Vulnerability Database'],
  ['nist.gov', 'NIST'],
  ['sec.gov', 'U.S. Securities and Exchange Commission (EDGAR)'],
  ['cisa.gov', 'CISA'],
  ['usgs.gov', 'U.S. Geological Survey'],
  ['usaspending.gov', 'USAspending.gov (U.S. Department of the Treasury)'],
  ['swpc.noaa.gov', 'NOAA Space Weather Prediction Center'],
  ['noaa.gov', 'NOAA'],
  ['fda.gov', 'U.S. Food and Drug Administration (openFDA)'],
  ['nasa.gov', 'NASA'],
  ['treasury.gov', 'U.S. Department of the Treasury'],
  ['state.gov', 'U.S. Department of State'],
  ['gdacs.org', 'GDACS (European Commission JRC and UN OCHA)'],
  ['who.int', 'World Health Organization'],
  ['reliefweb.int', 'ReliefWeb (UN OCHA)'],
];

function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

/** Publisher for an allowlisted URL, or '' when the host is not one Ozzie cites. Longest suffix wins. */
export function publisherFor(url: string): string {
  const h = hostOf(url);
  if (!h) return '';
  let best = '', pub = '';
  for (const [suffix, name] of PUBLISHERS) {
    if ((h === suffix || h.endsWith('.' + suffix)) && suffix.length > best.length) { best = suffix; pub = name; }
  }
  if (pub) return pub;
  if (/\.(gov|mil)$/.test(h)) return h;   // MIND's generic .gov/.mil Tier-1 rule
  return '';
}

/** All https URLs in a text, http upgraded, trailing punctuation and JSON escapes trimmed, deduped in order. */
export function extractUrls(text: string): string[] {
  const seen = new Set<string>(); const out: string[] = [];
  const re = /https?:\/\/[^\s"'<>()\[\]{}|\\^`]+/gi;
  for (const m of String(text || '').replace(/\\\//g, '/').matchAll(re)) {
    const u = m[0].replace(/[.,;:!?*_]+$/, '').replace(/^http:\/\//i, 'https://');
    if (!seen.has(u)) { seen.add(u); out.push(u); }
  }
  return out;
}

/** CVE ids named in a text, deduped in order. */
export function cveIds(text: string): string[] {
  return [...new Set((String(text || '').match(/\bCVE-\d{4}-\d{4,7}\b/g) || []))];
}

/**
 * Provenance for a derived document: the allowlisted source URLs found in its evidence, then the
 * NVD record page of each CVE the evidence names (NVD publishes one at a fixed URL for every CVE,
 * and documents ingested before Dec 12 2026 carry the CVE id but not the link). Capped.
 */
export function citeSources(evidence: string, subject: string, max = 8, maxCves = 3, window = NEAR_WINDOW, mentionedIn?: string): ProvSource[] {
  const text = String(evidence || '').replace(/\\\//g, '/').replace(/http:\/\//gi, 'https://');
  const out: ProvSource[] = []; const seen = new Set<string>();
  const add = (url: string, publisher: string) => {
    if (out.length >= max || seen.has(url)) return;
    seen.add(url);
    out.push({ source_url: url, title: `${subject} - ${publisher} record`.slice(0, 300), publisher });
  };
  // A source only backs the dossier when the subject is named near it in the evidence. Retrieval
  // returns neighbouring documents too, and citing an unrelated CVE page would launder a dossier
  // past the Featured-MIND gate (seen live on Dec 12 2026: "Dossier: Afghanistan" cited 3 CVEs).
  // A CVE record is only cited when the derived document itself names that CVE (the graph lists
  // CVEs side by side, so "near" alone admits neighbours the dossier never discusses).
  const named = mentionedIn === undefined ? null : new Set(cveIds(mentionedIn));
  const cveOk = (s: string) => { const id = s.match(/CVE-\d{4}-\d{4,7}/)?.[0]; return !id || !named || named.has(id); };
  for (const url of extractUrls(text)) {
    const publisher = publisherFor(url);
    if (publisher && near(text, url, subject, window) && cveOk(url)) add(url, publisher);
  }
  for (const id of cveIds(text)) {
    if (out.length >= max || maxCves <= 0) break;
    if (!near(text, id, subject, window) || !cveOk(id)) continue;
    add(`https://nvd.nist.gov/vuln/detail/${id}`, 'NIST National Vulnerability Database'); maxCves--;
  }
  return out;
}

export const NEAR_WINDOW = 1200;

/** True when `subject` (case-insensitive) appears within `window` chars of any occurrence of `needle`. */
export function near(text: string, needle: string, subject: string, window = NEAR_WINDOW): boolean {
  const s = String(subject || '').trim().toLowerCase();
  if (!s) return false;
  const lower = text.toLowerCase(); const n = needle.toLowerCase();
  if (n.includes(s)) return true;               // the source IS the subject (e.g. its own CVE page)
  for (let i = lower.indexOf(n); i !== -1; i = lower.indexOf(n, i + 1)) {
    if (lower.slice(Math.max(0, i - window), i + n.length + window).includes(s)) return true;
  }
  return false;
}

/** Confidence the dossier gives itself ("## Confidence ... 0.1"), or null when it states none. */
export function dossierConfidence(dossier: string): number | null {
  const sec = (String(dossier || '').split(/##\s*Confidence/i)[1] || '').replace(/\(\s*0\s*-\s*1\s*\)/, '');
  const m = sec.match(/\b(0(?:\.\d+)?|1(?:\.0+)?)\b/);
  return m ? Number(m[1]) : null;
}

/** "Source record" lines appended to an ingested document so its URLs survive into retrieval. */
export function sourceLines(sources: ProvSource[]): string {
  if (!sources.length) return '';
  return '\n\n' + sources.map((s) => `Source record (${s.publisher}): ${s.source_url}`).join('\n');
}

/** Markdown "## Sources" block so a reader of the public dossier sees what backs it. */
export function sourcesSection(sources: ProvSource[]): string {
  if (!sources.length) return '';
  return '\n\n## Sources\n' + sources.map((s) => `- ${s.publisher}: ${s.source_url}`).join('\n');
}

/* ----------------------------------------------------------------------------
 *
 * Grounding gate for every public Discord post Ozzie makes (MIND to-do 07f6e32b, Dec 13 2026).
 *
 * Until Dec 13, Sentinel alerts, the daily brief, the intel report, watchlist scans and monitor
 * alerts went to the community Discord as raw model synthesis with no source behind them. On
 * Dec 12 that put an unverified "critical security alert for Karman Holdings" story into
 * #signals more than a hundred times. PR #8 gated the analyst; these writers were not gated.
 *
 * Rule: a public post needs at least one Tier-1/2 source (the same allowlist the @ozzie MIND
 * provenance gate uses, see provenance-cite.ts). No source means the post is held: the private
 * email and the on-box feed still get it, the public channel does not. Sources are appended to
 * the post so a reader can check them. OZZIE_DISCORD_ALLOW_UNSOURCED=1 turns the gate off
 * (emergency only).
 *
 * Lives in provenance-cite.ts so it stays pure and `node --test` can import it (no runtime cross-imports).
 */

export interface GateDecision { post: boolean; content: string; sources: ProvSource[]; reason: string }

export function allowUnsourced(env: Record<string, string | undefined> = process.env): boolean {
  return env.OZZIE_DISCORD_ALLOW_UNSOURCED === '1';
}

/** Only sources whose URL is on the Tier-1/2 allowlist count; deduped by URL. */
export function citedOnly(sources: ProvSource[] | undefined): ProvSource[] {
  const seen = new Set<string>(); const out: ProvSource[] = [];
  for (const s of sources || []) {
    const url = String(s?.source_url || '');
    if (!url || seen.has(url) || !publisherFor(url)) continue;
    seen.add(url); out.push(s);
  }
  return out;
}

/** Discord-friendly sources block. Links wrapped in <> so Discord does not unfurl them. */
export function discordSources(sources: ProvSource[]): string {
  if (!sources.length) return '';
  return '\n**Sources:** ' + sources.map((s) => `${s.publisher} <${s.source_url}>`).join(' · ');
}

/** Decide whether `content` may go to a public channel, and with which sources appended. */
export function gatePublicPost(content: string, sources?: ProvSource[], env: Record<string, string | undefined> = process.env, appendSources = true): GateDecision {
  const text = String(content || '');
  if (!text.trim()) return { post: false, content: '', sources: [], reason: 'empty' };
  const cited = citedOnly(sources);
  if (cited.length) return { post: true, content: appendSources ? text + discordSources(cited) : text, sources: cited, reason: 'cited' };
  if (allowUnsourced(env)) return { post: true, content: text, sources: [], reason: 'unsourced-allowed' };
  return { post: false, content: '', sources: [], reason: 'held: no Tier-1/2 source' };
}

/**
 * Sources for one Sentinel fire, taken from the graph snapshot it was raised on. A source counts
 * only when one of the fire's entities is named near it (FIRE_WINDOW chars) in the snapshot, and a CVE record only
 * when the fire itself names that CVE (same rules as the analyst dossiers).
 */
export const FIRE_WINDOW = 300;
export function fireSources(fire: { headline: string; pattern: string; entities: string[]; analysis?: { means?: string; matters?: string; watch?: string } }, snap: string, max = 4): ProvSource[] {
  const said = [fire.headline, fire.pattern, fire.analysis?.means, fire.analysis?.matters, fire.analysis?.watch].filter(Boolean).join('\n');
  const out: ProvSource[] = []; const seen = new Set<string>();
  for (const e of fire.entities || []) {
    if (!String(e || '').trim()) continue;
    // The snapshot is a dense synthesized summary, so the dossier window (1200) would let a
    // neighbouring item's source launder an unrelated fire. Fires use a sentence-sized window.
    for (const s of citeSources(snap, e, max, 2, FIRE_WINDOW, said)) {
      if (out.length >= max) return out;
      if (!seen.has(s.source_url)) { seen.add(s.source_url); out.push(s); }
    }
  }
  return out;
}
