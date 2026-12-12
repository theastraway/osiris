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

/** Provenance for a derived document: the allowlisted sources found in its evidence, capped. */
export function citeSources(evidence: string, subject: string, max = 8): ProvSource[] {
  const out: ProvSource[] = [];
  for (const url of extractUrls(evidence)) {
    const publisher = publisherFor(url);
    if (!publisher) continue;
    out.push({ source_url: url, title: `${subject} - ${publisher} record`.slice(0, 300), publisher });
    if (out.length >= max) break;
  }
  return out;
}

/** Markdown "## Sources" block so a reader of the public dossier sees what backs it. */
export function sourcesSection(sources: ProvSource[]): string {
  if (!sources.length) return '';
  return '\n\n## Sources\n' + sources.map((s) => `- ${s.publisher}: ${s.source_url}`).join('\n');
}
