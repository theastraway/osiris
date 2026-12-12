/**
 * Ingestion sources — each returns NEW items since the prior cursor, formatted as
 * documents for the @ozzie knowledge graph. Keyless public-record feeds only.
 * Adding a source = add one fetcher to SOURCES. The dispatcher handles dedup,
 * volume caps, cursor persistence, and posting to MIND.
 */
import type { IngestItem, ProvSource } from './ingest-core';
import { parseGdacs, parseWhoDon, parseReliefweb, parseTravelAdvisories } from './feed-parsers';
type Item = IngestItem;
/**
 * Dec 12 2026 (to-do bff4e24d): fetchers no longer keep their own cursor. Each returns the
 * CURRENT feed as keyed items with Tier-1/2 provenance; the dispatcher dedupes them against
 * one seen-set and only marks an item seen once it was handled. (The old cve/edgar string
 * cursors compared "CVE-2026-140097" <= "CVE-2026-9869" as text and blocked every new id.)
 * provenance [] = the feed has no allowlisted Tier-1/2 source (GDELT news), so the
 * item cannot enter the public @ozzie Featured MIND and the dispatcher skips it.
 */
export type Fetcher = () => Promise<Item[]>;
const prov = (source_url: string, title: string, publisher: string, publication_date?: string): ProvSource[] =>
  source_url && /^https:\/\//.test(source_url) ? [{ source_url, title: title.slice(0, 300), publisher, ...(publication_date ? { publication_date } : {}) }] : [];
const SELF = process.env.OSIRIS_SELF_BASE || 'http://localhost:3000';
const UA = 'OsirisOzzie/1.0 (intel@theastraway.com)';

async function getJSON(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const r = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(25000) });
  const t = await r.text();
  try { return JSON.parse(t); } catch { return null; }   // upstream returned a text error / rate-limit notice
}
async function getText(url: string): Promise<string> {
  const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(25000) });
  return r.text();
}

/* ── TIER 1 · cyber vulnerabilities (NVD) ── */
async function cve(): Promise<Item[]> {
  const end = new Date(); const start = new Date(end.getTime() - 24 * 3600_000);
  const url = `https://services.nvd.nist.gov/rest/json/cves/2.0?pubStartDate=${start.toISOString().slice(0, 23)}&pubEndDate=${end.toISOString().slice(0, 23)}&cvssV3Severity=CRITICAL`;
  const d = (await getJSON(url)) as { vulnerabilities?: Array<{ cve: { id: string; published: string; descriptions: Array<{ lang: string; value: string }>; metrics?: { cvssMetricV31?: Array<{ cvssData: { baseScore: number } }> } } }> } | null;
  if (!d || !d.vulnerabilities) return [];
  const items: Item[] = [];
  // newest first, so a capped run takes the freshest CVEs
  for (const v of [...d.vulnerabilities].sort((a, b) => String(b.cve.published).localeCompare(String(a.cve.published)))) {
    const id = v.cve.id; if (!id) continue;
    const desc = v.cve.descriptions?.find((x) => x.lang === 'en')?.value || '';
    const score = v.cve.metrics?.cvssMetricV31?.[0]?.cvssData?.baseScore ?? '?';
    items.push({ key: id, title: `CVE ${id} (CVSS ${score})`, content: `# ${id}\nPublished: ${v.cve.published}\nCVSS: ${score} (Critical)\n\n${desc}\n\nSource: NVD (nvd.nist.gov). Entity type: cve.`, tags: ['ozzie', 'ingest', 'cve', 'cyber'],
      provenance: prov(`https://nvd.nist.gov/vuln/detail/${id}`, `${id} detail`, 'NIST National Vulnerability Database', v.cve.published) });
  }
  return items;
}

/* ── TIER 1 · corporate / financial material events (SEC EDGAR 8-K) ── */
async function edgar(): Promise<Item[]> {
  const xml = await getText('https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&output=atom&count=30');
  const entries = xml.split('<entry>').slice(1);
  const items: Item[] = [];
  for (const e of entries) {
    const title = (e.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '').trim();
    const updated = (e.match(/<updated>([\s\S]*?)<\/updated>/)?.[1] || '').trim();
    const link = (e.match(/<link[^>]*href="([^"]+)"/)?.[1] || '').trim();
    if (!title) continue;
    items.push({ key: link || updated + title, title: `SEC 8-K: ${title}`.slice(0, 120), content: `# SEC EDGAR 8-K filing\n${title}\nFiled: ${updated}\n${link}\n\nMaterial corporate event. Source: SEC EDGAR (sec.gov). Entity type: organization, filing.`, tags: ['ozzie', 'ingest', 'edgar', 'corporate', 'financial'],
      provenance: prov(link, `SEC 8-K: ${title}`, 'U.S. Securities and Exchange Commission (EDGAR)', updated) });
  }
  return items;
}

/* ── TIER 2 · GDELT news lenses. News outlets are not on MIND's Tier-1/2 allowlist, so these
 *    items carry no provenance and are skipped by the dispatcher (kept for a future private sink). ── */
type GdeltArt = { url: string; title: string; seendate: string; domain: string; sourcecountry: string };
async function gdeltQuery(q: string): Promise<GdeltArt[]> {
  const d = (await getJSON(`https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(q)}&mode=ArtList&maxrecords=25&format=json&timespan=45min`)) as { articles?: GdeltArt[] } | null;
  return d?.articles || [];   // rate-limited / no JSON / timeout → nothing this tick
}
async function gdelt(): Promise<Item[]> {
  return (await gdeltQuery('(sanctions OR cyberattack OR "data breach" OR sanctioned OR espionage OR "money laundering")')).filter((a) => a.url).map((a) => ({
    key: a.url, title: `Event: ${a.title}`.slice(0, 120), content: `# ${a.title}\nSource: ${a.domain} (${a.sourcecountry})\nSeen: ${a.seendate}\n${a.url}\n\nGlobal intelligence event. Source: GDELT. Entity types: event, organization, location.`, tags: ['ozzie', 'ingest', 'gdelt', 'event'], provenance: [] }));
}
async function gdelt_health(): Promise<Item[]> {
  return (await gdeltQuery('(outbreak OR epidemic OR "disease outbreak" OR pandemic OR famine OR "food shortage" OR "drug shortage" OR contamination OR quarantine OR biosecurity)')).filter((a) => a.url).map((a) => ({
    key: a.url, title: `Health: ${a.title}`.slice(0, 120), content: `# ${a.title}\nSource: ${a.domain} (${a.sourcecountry})\nSeen: ${a.seendate}\n${a.url}\n\nHealth / outbreak / food-security event. Source: GDELT. Entity types: event, location, disease, organization.`, tags: ['ozzie', 'ingest', 'gdelt', 'health', 'bio', 'food', 'event'], provenance: [] }));
}
async function gdelt_geo(): Promise<Item[]> {
  return (await gdeltQuery('(military OR troops OR airstrike OR missile OR mobilization OR coup OR "border clash" OR naval OR insurgent OR ceasefire OR offensive)')).filter((a) => a.url).map((a) => ({
    key: a.url, title: `Conflict: ${a.title}`.slice(0, 120), content: `# ${a.title}\nSource: ${a.domain} (${a.sourcecountry})\nSeen: ${a.seendate}\n${a.url}\n\nMilitary / geopolitical event. Source: GDELT. Entity types: event, location, organization, military.`, tags: ['ozzie', 'ingest', 'gdelt', 'geopolitical', 'military', 'event'], provenance: [] }));
}

/* ── TIER 2 · major seismic events (via our own live feed of USGS) ── */
async function quakes(): Promise<Item[]> {
  const d = (await getJSON(`${SELF}/api/earthquakes`)) as { earthquakes?: Array<{ id: string; magnitude: number; place: string; time: number; url: string; lat: number; lng: number }> } | null;
  return (d?.earthquakes || []).filter((q) => q.id && q.magnitude >= 5.5).map((q) => ({
    key: q.id, title: `M${q.magnitude} earthquake — ${q.place}`.slice(0, 120),
    content: `# M${q.magnitude} earthquake\nLocation: ${q.place}\nTime: ${q.time ? new Date(q.time).toISOString() : 'unknown'}\nCoordinates: ${q.lat}, ${q.lng}\n${q.url}\n\nSource: USGS. Entity types: event, location.`,
    tags: ['ozzie', 'ingest', 'seismic', 'event'],
    provenance: prov(q.url, `M${q.magnitude} - ${q.place}`, 'U.S. Geological Survey', q.time ? new Date(q.time).toISOString() : undefined) }));
}

/* ── TIER 1 · actively-exploited vulnerabilities (CISA KEV, via our feed) ── */
async function cyber(): Promise<Item[]> {
  const d = (await getJSON(`${SELF}/api/cyber-threats`)) as { threats?: Array<{ id: string; name: string; vendor: string; product: string; severity: string; date: string; source: string }> } | null;
  return (d?.threats || []).filter((t) => t.id).map((t) => ({
    key: t.id, title: `${t.id}: ${t.name}`.slice(0, 120),
    content: `# ${t.name}\nID: ${t.id}\nVendor: ${t.vendor} · Product: ${t.product}\nSeverity: ${t.severity} · Added: ${t.date}\nSource: ${t.source} — CISA Known Exploited Vulnerabilities (actively exploited in the wild).\nEntity types: cve, organization, product.`,
    tags: ['ozzie', 'ingest', 'cyber', 'kev', 'cve'],
    provenance: /KEV|CISA/i.test(t.source || '') ? [
      ...prov('https://www.cisa.gov/known-exploited-vulnerabilities-catalog', 'Known Exploited Vulnerabilities Catalog', 'Cybersecurity and Infrastructure Security Agency (CISA)', t.date),
      ...(/^CVE-\d{4}-\d+$/.test(t.id) ? prov(`https://nvd.nist.gov/vuln/detail/${t.id}`, `${t.id} detail`, 'NIST National Vulnerability Database') : []),
    ] : [] }));
}

/* ── TIER 1 · US federal contract awards (USAspending) ── */
async function contracts(): Promise<Item[]> {
  const today = new Date().toISOString().slice(0, 10);
  const start = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
  const body = { filters: { award_type_codes: ['A', 'B', 'C', 'D'], time_period: [{ start_date: start, end_date: today }] }, fields: ['Award ID', 'Recipient Name', 'Award Amount', 'Awarding Agency', 'Description'], sort: 'Award Amount', order: 'desc', limit: 20 };
  let d: { results?: Array<Record<string, unknown>> } | null = null;
  try {
    const r = await fetch('https://api.usaspending.gov/api/v2/search/spending_by_award/', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA }, body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
    d = JSON.parse(await r.text());
  } catch { return []; }
  const items: Item[] = [];
  for (const a of d?.results || []) {
    const id = String(a['Award ID'] || a['generated_internal_id'] || '');
    if (!id) continue;
    const gid = String(a['generated_internal_id'] || '');
    const url = gid ? `https://www.usaspending.gov/award/${encodeURIComponent(gid)}` : 'https://www.usaspending.gov/search';
    items.push({ key: id, title: `Federal award: ${a['Recipient Name']} ($${a['Award Amount']})`.slice(0, 120), content: `# US federal contract award\nRecipient: ${a['Recipient Name']}\nAmount: $${a['Award Amount']}\nAgency: ${a['Awarding Agency']}\nAward ID: ${id}\n${url}\n${a['Description'] || ''}\n\nSource: USAspending.gov. Entity types: organization, government_agency, contract.`, tags: ['ozzie', 'ingest', 'contracts', 'financial', 'government'],
      provenance: prov(url, `Federal award ${id} to ${a['Recipient Name']}`, 'USAspending.gov (U.S. Department of the Treasury)') });
  }
  return items;
}

/* ── TIER 1 · global disaster alerts, Orange/Red only (GDACS, EC JRC + UN OCHA).
 *    gdacs.org is Tier 1 Intergovernmental on MIND's allowlist since MINDapp PR 3470 (to-do 1103f15e). ── */
async function gdacs(): Promise<Item[]> {
  return parseGdacs(await getText('https://www.gdacs.org/xml/rss.xml'));
}

/* ── TIER 1 · WHO Disease Outbreak News. Replaces the gdelt_health news lens (to-do 1103f15e). ── */
async function who_don(): Promise<Item[]> {
  return parseWhoDon(await getJSON('https://www.who.int/api/news/diseaseoutbreaknews?$top=15&$orderby=PublicationDateAndTime%20desc&$select=Title,OverrideTitle,UrlName,ItemDefaultUrl,PublicationDateAndTime,Summary'));
}

/* ── TIER 1 · U.S. State Dept Level 3/4 travel advisories (armed conflict, terrorism, unrest).
 *    Replaces the gdelt/gdelt_geo news lenses for the conflict and geopolitical channels (to-do 1103f15e). ── */
async function travel_advisories(): Promise<Item[]> {
  return parseTravelAdvisories(await getText('https://travel.state.gov/_res/rss/TAsTWs.xml'));
}

/* ── TIER 2 · ReliefWeb crisis headlines (UN OCHA). NOT scheduled: the RSS answers 406 "Blocked due
 *    to bot activity" to Ozzie's User-Agent and the API needs a registered appname. Kept for when one is. ── */
async function reliefweb(): Promise<Item[]> {
  return parseReliefweb(await getText('https://reliefweb.int/updates/rss.xml?view=headlines'));
}

/* ── TIER 2 · space weather — solar storms (NOAA SWPC) ── */
async function spaceweather(): Promise<Item[]> {
  const d = (await getJSON('https://services.swpc.noaa.gov/products/alerts.json')) as Array<{ product_id: string; issue_datetime: string; message: string }> | null;
  if (!Array.isArray(d)) return [];
  const items: Item[] = [];
  for (const a of d.slice(0, 25)) {
    const summary = (a.message || '').replace(/\s+/g, ' ').trim();
    if (!/warning|alert|watch|storm/i.test(summary)) continue;
    items.push({ key: a.issue_datetime + a.product_id, title: `Space weather: ${a.product_id}`.slice(0, 120), content: `# Space weather ${a.product_id}\nIssued: ${a.issue_datetime}\n\n${summary.slice(0, 600)}\n\nSource: NOAA SWPC. Potential impact: power grid, satellites, GPS, HF comms, aviation. Entity types: event.`, tags: ['ozzie', 'ingest', 'spaceweather', 'infrastructure', 'event'],
      provenance: prov('https://www.swpc.noaa.gov/products/alerts-watches-and-warnings', `SWPC ${a.product_id} issued ${a.issue_datetime}`, 'NOAA Space Weather Prediction Center', a.issue_datetime) });
  }
  return items;
}

/* ── TIER 1 · product & drug recalls (openFDA enforcement) ── */
async function recalls(): Promise<Item[]> {
  const d = (await getJSON('https://api.fda.gov/drug/enforcement.json?sort=report_date:desc&limit=15')) as { results?: Array<{ recall_number: string; reason_for_recall: string; product_description: string; classification: string; recalling_firm: string; report_date: string }> } | null;
  return (d?.results || []).filter((a) => a.recall_number).map((a) => ({
    key: a.recall_number, title: `Recall: ${a.recalling_firm} (${a.classification})`.slice(0, 120),
    content: `# Product recall — ${a.classification}\nFirm: ${a.recalling_firm}\nProduct: ${(a.product_description || '').slice(0, 200)}\nReason: ${(a.reason_for_recall || '').slice(0, 300)}\nRecall #: ${a.recall_number} · ${a.report_date}\n\nSource: openFDA (FDA enforcement). Entity types: organization, product, recall. Relevant to supply-chain and drug-shortage risk.`,
    tags: ['ozzie', 'ingest', 'recalls', 'corporate', 'health'],
    provenance: prov(`https://api.fda.gov/drug/enforcement.json?search=recall_number:%22${encodeURIComponent(a.recall_number)}%22`, `FDA enforcement report ${a.recall_number} (${a.recalling_firm})`, 'U.S. Food and Drug Administration (openFDA)', a.report_date) }));
}

/* ── TIER 2 · natural events — wildfire, storm, volcano, flood (NASA EONET) ── */
async function eonet(): Promise<Item[]> {
  const d = (await getJSON('https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=3&limit=25')) as { events?: Array<{ id: string; title: string; link?: string; categories?: Array<{ title: string }>; geometry?: Array<{ date: string }> }> } | null;
  return (d?.events || []).filter((e) => e.id).map((e) => {
    const cat = e.categories?.map((c) => c.title).join(', ') || 'event';
    const when = e.geometry?.[e.geometry.length - 1]?.date || '';
    return { key: e.id, title: `${cat}: ${e.title}`.slice(0, 120), content: `# ${e.title}\nType: ${cat}\nLatest observation: ${when}\n\nSource: NASA EONET. Natural event — wildfire, severe storm, volcano, flood, or ice. Entity types: event, location.`, tags: ['ozzie', 'ingest', 'eonet', 'disaster', 'event'],
      provenance: prov(e.link || `https://eonet.gsfc.nasa.gov/api/v3/events/${e.id}`, e.title, 'NASA Earth Observatory Natural Event Tracker (EONET)', when || undefined) };
  });
}

export const SOURCES: Record<string, Fetcher> = { cve, cyber, edgar, contracts, gdelt, quakes, gdelt_health, gdacs, spaceweather, recalls, eonet, gdelt_geo, who_don, reliefweb, travel_advisories };
/** Sources whose items can never carry Tier-1/2 provenance: the dispatcher skips them without fetching. */
export const NO_TIER1_SOURCES = new Set(['gdelt', 'gdelt_health', 'gdelt_geo']);
