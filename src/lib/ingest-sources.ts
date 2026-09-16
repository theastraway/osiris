/**
 * Ingestion sources — each returns NEW items since the prior cursor, formatted as
 * documents for the @ozzie knowledge graph. Keyless public-record feeds only.
 * Adding a source = add one fetcher to SOURCES. The dispatcher handles dedup,
 * volume caps, cursor persistence, and posting to MIND.
 */
type Item = { title: string; content: string; tags: string[] };
export type FetchResult = { items: Item[]; cursor: string };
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
async function cve(prev: string): Promise<FetchResult> {
  const end = new Date(); const start = new Date(end.getTime() - 24 * 3600_000);
  const url = `https://services.nvd.nist.gov/rest/json/cves/2.0?pubStartDate=${start.toISOString().slice(0, 23)}&pubEndDate=${end.toISOString().slice(0, 23)}&cvssV3Severity=CRITICAL`;
  const d = (await getJSON(url)) as { vulnerabilities?: Array<{ cve: { id: string; published: string; descriptions: Array<{ lang: string; value: string }>; metrics?: { cvssMetricV31?: Array<{ cvssData: { baseScore: number } }> } } }> } | null;
  if (!d || !d.vulnerabilities) return { items: [], cursor: prev };
  const items: Item[] = [];
  let cursor = prev;
  for (const v of d.vulnerabilities || []) {
    const id = v.cve.id; if (id <= prev) continue;
    if (id > cursor) cursor = id;
    const desc = v.cve.descriptions?.find((x) => x.lang === 'en')?.value || '';
    const score = v.cve.metrics?.cvssMetricV31?.[0]?.cvssData?.baseScore ?? '?';
    items.push({ title: `CVE ${id} (CVSS ${score})`, content: `# ${id}\nPublished: ${v.cve.published}\nCVSS: ${score} (Critical)\n\n${desc}\n\nSource: NVD (nvd.nist.gov). Entity type: cve.`, tags: ['ozzie', 'ingest', 'cve', 'cyber'] });
  }
  return { items, cursor };
}

/* ── TIER 1 · corporate / financial material events (SEC EDGAR 8-K) ── */
async function edgar(prev: string): Promise<FetchResult> {
  const xml = await getText('https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&output=atom&count=30');
  const entries = xml.split('<entry>').slice(1);
  const items: Item[] = []; let cursor = prev;
  for (const e of entries) {
    const title = (e.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '').trim();
    const updated = (e.match(/<updated>([\s\S]*?)<\/updated>/)?.[1] || '').trim();
    const link = (e.match(/<link[^>]*href="([^"]+)"/)?.[1] || '').trim();
    const key = updated + title;
    if (!title || key <= prev) continue;
    if (key > cursor) cursor = key;
    items.push({ title: `SEC 8-K: ${title}`.slice(0, 120), content: `# SEC EDGAR 8-K filing\n${title}\nFiled: ${updated}\n${link}\n\nMaterial corporate event. Source: SEC EDGAR (sec.gov). Entity type: organization, filing.`, tags: ['ozzie', 'ingest', 'edgar', 'corporate', 'financial'] });
  }
  return { items, cursor };
}

/* ── TIER 2 · global events (GDELT DOC API) ── */
async function gdelt(prev: string): Promise<FetchResult> {
  const q = encodeURIComponent('(sanctions OR cyberattack OR "data breach" OR sanctioned OR espionage OR "money laundering")');
  const d = (await getJSON(`https://api.gdeltproject.org/api/v2/doc/doc?query=${q}&mode=ArtList&maxrecords=25&format=json&timespan=45min`)) as { articles?: Array<{ url: string; title: string; seendate: string; domain: string; sourcecountry: string }> } | null;
  if (!d || !d.articles) return { items: [], cursor: prev };   // rate-limited / no JSON → skip this tick
  const items: Item[] = []; let cursor = prev; const seen = new Set(prev.split('|'));
  for (const a of d.articles || []) {
    if (!a.url || seen.has(a.url)) continue;
    items.push({ title: `Event: ${a.title}`.slice(0, 120), content: `# ${a.title}\nSource: ${a.domain} (${a.sourcecountry})\nSeen: ${a.seendate}\n${a.url}\n\nGlobal intelligence event. Source: GDELT. Entity types: event, organization, location.`, tags: ['ozzie', 'ingest', 'gdelt', 'event'] });
  }
  cursor = (d.articles || []).slice(0, 30).map((a) => a.url).join('|') || prev;
  return { items, cursor };
}

/* ── TIER 2 · major seismic events (via our own live feed) ── */
async function quakes(prev: string): Promise<FetchResult> {
  const d = (await getJSON(`${SELF}/api/earthquakes`)) as { earthquakes?: Array<{ id: string; magnitude: number; place: string; time: number; url: string; lat: number; lng: number }> } | null;
  if (!d || !d.earthquakes) return { items: [], cursor: prev };
  const items: Item[] = []; let cursor = prev; const seen = new Set(prev.split('|'));
  for (const q of (d.earthquakes || []).filter((x) => x.magnitude >= 5.5)) {
    if (seen.has(q.id)) continue;
    items.push({ title: `M${q.magnitude} earthquake — ${q.place}`.slice(0, 120), content: `# M${q.magnitude} earthquake\nLocation: ${q.place}\nCoordinates: ${q.lat}, ${q.lng}\n${q.url}\n\nSource: USGS. Entity types: event, location.`, tags: ['ozzie', 'ingest', 'seismic', 'event'] });
  }
  cursor = (d.earthquakes || []).slice(0, 60).map((q) => q.id).join('|') || prev;
  return { items, cursor };
}

/* ── TIER 1 · actively-exploited vulnerabilities (CISA KEV, via our feed) ── */
async function cyber(prev: string): Promise<FetchResult> {
  const d = (await getJSON(`${SELF}/api/cyber-threats`)) as { threats?: Array<{ id: string; name: string; vendor: string; product: string; severity: string; date: string; source: string }> } | null;
  if (!d || !d.threats) return { items: [], cursor: prev };
  const items: Item[] = []; const seen = new Set(prev.split('|'));
  for (const t of d.threats) {
    if (seen.has(t.id)) continue;
    items.push({ title: `${t.id}: ${t.name}`.slice(0, 120), content: `# ${t.name}\nID: ${t.id}\nVendor: ${t.vendor} · Product: ${t.product}\nSeverity: ${t.severity} · Added: ${t.date}\nSource: ${t.source} — CISA Known Exploited Vulnerabilities (actively exploited in the wild).\nEntity types: cve, organization, product.`, tags: ['ozzie', 'ingest', 'cyber', 'kev', 'cve'] });
  }
  return { items, cursor: d.threats.slice(0, 80).map((t) => t.id).join('|') || prev };
}

/* ── TIER 1 · US federal contract awards (USAspending) ── */
async function contracts(prev: string): Promise<FetchResult> {
  const today = new Date().toISOString().slice(0, 10);
  const start = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
  const body = { filters: { award_type_codes: ['A', 'B', 'C', 'D'], time_period: [{ start_date: start, end_date: today }] }, fields: ['Award ID', 'Recipient Name', 'Award Amount', 'Awarding Agency', 'Description'], sort: 'Award Amount', order: 'desc', limit: 20 };
  let d: { results?: Array<Record<string, unknown>> } | null = null;
  try {
    const r = await fetch('https://api.usaspending.gov/api/v2/search/spending_by_award/', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA }, body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
    const t = await r.text(); d = JSON.parse(t);
  } catch { return { items: [], cursor: prev }; }
  const results = d?.results || []; const items: Item[] = []; const seen = new Set(prev.split('|'));
  for (const a of results) {
    const id = String(a['Award ID'] || a['generated_internal_id'] || '');
    if (!id || seen.has(id)) continue;
    items.push({ title: `Federal award: ${a['Recipient Name']} ($${a['Award Amount']})`.slice(0, 120), content: `# US federal contract award\nRecipient: ${a['Recipient Name']}\nAmount: $${a['Award Amount']}\nAgency: ${a['Awarding Agency']}\nAward ID: ${id}\n${a['Description'] || ''}\n\nSource: USAspending.gov. Entity types: organization, government_agency, contract.`, tags: ['ozzie', 'ingest', 'contracts', 'financial', 'government'] });
  }
  return { items, cursor: results.map((a) => String(a['Award ID'] || '')).join('|') || prev };
}

/* ── TIER 2 · health, outbreak & food-security events (GDELT, bio/health lens) ── */
async function gdelt_health(prev: string): Promise<FetchResult> {
  const q = encodeURIComponent('(outbreak OR epidemic OR "disease outbreak" OR pandemic OR famine OR "food shortage" OR "drug shortage" OR contamination OR quarantine OR biosecurity)');
  const d = (await getJSON(`https://api.gdeltproject.org/api/v2/doc/doc?query=${q}&mode=ArtList&maxrecords=25&format=json&timespan=45min`)) as { articles?: Array<{ url: string; title: string; seendate: string; domain: string; sourcecountry: string }> } | null;
  if (!d || !d.articles) return { items: [], cursor: prev };
  const items: Item[] = []; const seen = new Set(prev.split('|'));
  for (const a of d.articles || []) {
    if (!a.url || seen.has(a.url)) continue;
    items.push({ title: `Health: ${a.title}`.slice(0, 120), content: `# ${a.title}\nSource: ${a.domain} (${a.sourcecountry})\nSeen: ${a.seendate}\n${a.url}\n\nHealth / outbreak / food-security event. Source: GDELT. Entity types: event, location, disease, organization.`, tags: ['ozzie', 'ingest', 'gdelt', 'health', 'bio', 'food', 'event'] });
  }
  return { items, cursor: (d.articles || []).slice(0, 30).map((a) => a.url).join('|') || prev };
}

/* ── TIER 2 · global disaster alerts — flood, cyclone, volcano, drought (GDACS) ── */
async function gdacs(prev: string): Promise<FetchResult> {
  const xml = await getText('https://www.gdacs.org/xml/rss.xml');
  const entries = xml.split(/<item>/).slice(1);
  const items: Item[] = []; const seen = new Set(prev.split('|'));
  for (const e of entries) {
    const title = (e.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
    const link = (e.match(/<link>([\s\S]*?)<\/link>/)?.[1] || '').trim();
    const pub = (e.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || '').trim();
    const desc = (e.match(/<description>([\s\S]*?)<\/description>/)?.[1] || '').replace(/<!\[CDATA\[|\]\]>|<[^>]+>/g, '').trim();
    const key = link || title; if (!title || seen.has(key)) continue;
    items.push({ title: `Disaster: ${title}`.slice(0, 120), content: `# ${title}\n${pub}\n${link}\n\n${desc.slice(0, 600)}\n\nSource: GDACS (Global Disaster Alert and Coordination System). Types: earthquake, flood, tropical cyclone, volcano, drought. Entity types: event, location.`, tags: ['ozzie', 'ingest', 'gdacs', 'disaster', 'event'] });
  }
  return { items, cursor: entries.slice(0, 40).map((e) => (e.match(/<link>([\s\S]*?)<\/link>/)?.[1] || '').trim()).join('|') || prev };
}

/* ── TIER 2 · space weather — solar storms (NOAA SWPC) ── */
async function spaceweather(prev: string): Promise<FetchResult> {
  const d = (await getJSON('https://services.swpc.noaa.gov/products/alerts.json')) as Array<{ product_id: string; issue_datetime: string; message: string }> | null;
  if (!Array.isArray(d)) return { items: [], cursor: prev };
  const items: Item[] = []; const seen = new Set(prev.split('|'));
  for (const a of d.slice(0, 25)) {
    const key = a.issue_datetime + a.product_id; if (seen.has(key)) continue;
    const summary = (a.message || '').replace(/\s+/g, ' ').trim();
    if (!/warning|alert|watch|storm/i.test(summary)) continue;
    items.push({ title: `Space weather: ${a.product_id}`.slice(0, 120), content: `# Space weather ${a.product_id}\nIssued: ${a.issue_datetime}\n\n${summary.slice(0, 600)}\n\nSource: NOAA SWPC. Potential impact: power grid, satellites, GPS, HF comms, aviation. Entity types: event.`, tags: ['ozzie', 'ingest', 'spaceweather', 'infrastructure', 'event'] });
  }
  return { items, cursor: d.slice(0, 30).map((a) => a.issue_datetime + a.product_id).join('|') || prev };
}

/* ── TIER 1 · product & drug recalls (openFDA enforcement) ── */
async function recalls(prev: string): Promise<FetchResult> {
  const d = (await getJSON('https://api.fda.gov/drug/enforcement.json?sort=report_date:desc&limit=15')) as { results?: Array<{ recall_number: string; reason_for_recall: string; product_description: string; classification: string; recalling_firm: string; report_date: string }> } | null;
  const results = d?.results || []; const items: Item[] = []; const seen = new Set(prev.split('|'));
  for (const a of results) {
    if (!a.recall_number || seen.has(a.recall_number)) continue;
    items.push({ title: `Recall: ${a.recalling_firm} (${a.classification})`.slice(0, 120), content: `# Product recall — ${a.classification}\nFirm: ${a.recalling_firm}\nProduct: ${(a.product_description || '').slice(0, 200)}\nReason: ${(a.reason_for_recall || '').slice(0, 300)}\nRecall #: ${a.recall_number} · ${a.report_date}\n\nSource: openFDA (FDA enforcement). Entity types: organization, product, recall. Relevant to supply-chain and drug-shortage risk.`, tags: ['ozzie', 'ingest', 'recalls', 'corporate', 'health'] });
  }
  return { items, cursor: results.map((a) => a.recall_number).join('|') || prev };
}

/* ── TIER 2 · natural events — wildfire, storm, volcano, flood (NASA EONET) ── */
async function eonet(prev: string): Promise<FetchResult> {
  const d = (await getJSON('https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=3&limit=25')) as { events?: Array<{ id: string; title: string; categories?: Array<{ title: string }>; geometry?: Array<{ date: string }> }> } | null;
  const ev = d?.events || []; const items: Item[] = []; const seen = new Set(prev.split('|'));
  for (const e of ev) {
    if (!e.id || seen.has(e.id)) continue;
    const cat = e.categories?.map((c) => c.title).join(', ') || 'event';
    const when = e.geometry?.[e.geometry.length - 1]?.date || '';
    items.push({ title: `${cat}: ${e.title}`.slice(0, 120), content: `# ${e.title}\nType: ${cat}\nLatest observation: ${when}\n\nSource: NASA EONET. Natural event — wildfire, severe storm, volcano, flood, or ice. Entity types: event, location.`, tags: ['ozzie', 'ingest', 'eonet', 'disaster', 'event'] });
  }
  return { items, cursor: ev.map((e) => e.id).join('|') || prev };
}

/* ── TIER 2 · military & conflict events (GDELT, geopolitical lens) ── */
async function gdelt_geo(prev: string): Promise<FetchResult> {
  const q = encodeURIComponent('(military OR troops OR airstrike OR missile OR mobilization OR coup OR "border clash" OR naval OR insurgent OR ceasefire OR offensive)');
  const d = (await getJSON(`https://api.gdeltproject.org/api/v2/doc/doc?query=${q}&mode=ArtList&maxrecords=25&format=json&timespan=45min`)) as { articles?: Array<{ url: string; title: string; seendate: string; domain: string; sourcecountry: string }> } | null;
  if (!d || !d.articles) return { items: [], cursor: prev };
  const items: Item[] = []; const seen = new Set(prev.split('|'));
  for (const a of d.articles || []) {
    if (!a.url || seen.has(a.url)) continue;
    items.push({ title: `Conflict: ${a.title}`.slice(0, 120), content: `# ${a.title}\nSource: ${a.domain} (${a.sourcecountry})\nSeen: ${a.seendate}\n${a.url}\n\nMilitary / geopolitical event. Source: GDELT. Entity types: event, location, organization, military.`, tags: ['ozzie', 'ingest', 'gdelt', 'geopolitical', 'military', 'event'] });
  }
  return { items, cursor: (d.articles || []).slice(0, 30).map((a) => a.url).join('|') || prev };
}

export const SOURCES: Record<string, (prev: string) => Promise<FetchResult>> = { cve, cyber, edgar, contracts, gdelt, quakes, gdelt_health, gdacs, spaceweather, recalls, eonet, gdelt_geo };
