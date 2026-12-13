/**
 * Per-item sources for Ozzie's public Discord writers (MIND to-do 045e3f51, Dec 13 2026).
 *
 * PR #9 (to-do 07f6e32b) holds every public Discord post that has no Tier-1/2 source. Sentinel
 * fires never had one: the Sentinel snapshot is MIND's LLM synthesis, which drops the URL of every
 * chunk it read (300 of the last 300 fires were unsourced). The daily brief, intel report,
 * watchlist and monitor alerts had none either, so they stopped reaching Discord.
 *
 * Fix: Osiris already holds the source of every item it ingests (IngestItem.provenance). Each
 * ingest run records those items, with their OWN source URLs, in a small on-box ledger
 * (source-ledger.ts). Writers show the model the items as numbered references [S1], [S2]... and a
 * claim may cite an item only when that item backs it:
 *   - the item's own anchor is in the claim: its CVE id, or the names in its title;
 *   - the claim is the same kind of fact as the item (a filing, a quake, a recall, a CVE...);
 *   - for a Sentinel fire, the item is from the fire's own domain (a cyber fire cannot cite an
 *     SEC filing), and the cross-domain fusion fire needs items from two different domains.
 * Each item only ever lends ITS OWN sources. One item's source is never borrowed for another
 * item or for a claim that does not name it. Unsourced claims stay held.
 *
 * Pure: no I/O, no '@/' imports and no runtime cross-imports, so `node --test tests/` imports it
 * directly. The Tier-1/2 allowlist filter is passed in (source-ledger.ts passes provenance-cite citedOnly).
 */
import type { ProvSource } from './ingest-core';

const cveIds = (text: string): string[] => [...new Set((String(text || '').match(/\bCVE-\d{4}-\d{4,7}\b/gi) || []).map((c) => c.toUpperCase()))];

export interface SourceItem {
  key: string;
  title: string;
  excerpt: string;
  tags: string[];
  sources: ProvSource[];
  at: number;               // epoch ms the item was last seen in its feed
}
/** An item as shown to a writer: with its reference id (S1 = newest). */
export interface RefItem extends SourceItem { id: string }

export const LEDGER_MAX = 400;
export const LEDGER_TTL_MS = 7 * 24 * 3600_000;

/** Record freshly fetched items (only those with a Tier-1/2 source, per `cited`) into the ledger, newest first. */
export function mergeLedger(cur: SourceItem[], fresh: Array<{ key: string; title: string; content: string; tags: string[]; provenance: ProvSource[] }>, cited: (s: ProvSource[]) => ProvSource[], now = Date.now(), max = LEDGER_MAX, ttl = LEDGER_TTL_MS): SourceItem[] {
  const add: SourceItem[] = [];
  const seen = new Set<string>();
  for (const it of fresh) {
    const sources = cited(it.provenance || []);
    if (!it.key || !sources.length || seen.has(it.key)) continue;
    seen.add(it.key);
    add.push({ key: it.key, title: String(it.title || '').slice(0, 160), excerpt: excerptOf(it.content), tags: (it.tags || []).filter((t) => t !== 'ozzie' && t !== 'ingest'), sources: sources.slice(0, 3), at: now });
  }
  const rest = (cur || []).filter((c) => c && !seen.has(c.key) && now - (c.at || 0) <= ttl);
  return [...add, ...rest].slice(0, max);
}

function excerptOf(content: string): string {
  return String(content || '').replace(/^#.*$/m, '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 280);
}

/** Give items stable reference ids for one run: S1 is the newest. */
export function refItems(items: SourceItem[], max = 120): RefItem[] {
  return [...items].sort((a, b) => b.at - a.at).slice(0, max).map((it, i) => ({ ...it, id: `S${i + 1}` }));
}

/* ── domains: which Sentinel category an item can back ── */
const DOMAIN_TAGS: Record<string, string[]> = {
  cyber: ['cve', 'kev', 'cyber'],
  geopolitical: ['geopolitical', 'conflict', 'travel-advisory', 'humanitarian', 'crisis', 'military'],
  financial: ['edgar', 'financial', 'contracts'],
  infrastructure: ['spaceweather', 'infrastructure'],
  disaster: ['disaster', 'seismic', 'gdacs', 'eonet', 'spaceweather'],
  corporate: ['edgar', 'corporate', 'recalls', 'contracts'],
  biohealth: ['health', 'outbreak', 'who', 'bio', 'recalls'],
};
export function itemDomains(it: SourceItem): string[] {
  return Object.keys(DOMAIN_TAGS).filter((d) => DOMAIN_TAGS[d].some((t) => it.tags.includes(t)));
}
export function itemsForDomain(items: RefItem[], domain: string | null): RefItem[] {
  return domain ? items.filter((it) => itemDomains(it).includes(domain)) : items;
}

/* ── what kind of fact an item is: the claim must be the same kind ── */
const KIND: Array<[string, RegExp]> = [
  ['cve', /\bCVE-\d{4}-\d{4,7}\b/i],
  ['edgar', /\b(8-K|10-Q|10-K|S-1|20-F|6-K|filing|filed|files|SEC|EDGAR)\b/i],
  ['contracts', /\b(contract|award|awarded|USAspending|obligat)/i],
  ['seismic', /\b(earthquake|quake|magnitude|seismic|M\s?\d(\.\d)?)\b/i],
  ['spaceweather', /\b(space weather|solar|geomagnetic|CME|flare|SWPC|radio blackout|G\d|S\d|R\d)\b/i],
  ['recalls', /\brecall/i],
  ['who', /\b(outbreak|disease|virus|fever|cholera|influenza|cases|WHO|health|infection|polio|measles|mpox)\b/i],
  ['travel-advisory', /\b(advisory|travel|do not travel|reconsider travel|level \d)\b/i],
  ['gdacs', /\b(alert|flood|cyclone|storm|hurricane|typhoon|earthquake|tsunami|drought|volcan|wildfire|disaster|GDACS)/i],
  ['eonet', /\b(wildfire|fire|storm|volcan|flood|ice|iceberg|dust|drought|eruption|EONET|natural event)/i],
  ['reliefweb', /\b(humanitarian|crisis|relief|displace|conflict|flood|famine|refugee|aid|emergency)/i],
];
function kindOk(it: SourceItem, claim: string): boolean {
  const rules = KIND.filter(([tag]) => it.tags.includes(tag));
  if (!rules.length) return true;
  return rules.some(([, re]) => re.test(claim));
}

/* ── anchors: the names in an item's title that a claim must repeat ── */
const STOP = new Set(('the and for with from into over under that this were been have will about after before their there which while where when what more most other some such than then them they your also only very ' +
  'inc corp corporation company co ltd llc plc holdings group trust fund filer issuer subject reporting form report reports filing filed sec edgar event events alert alerts level disaster orange red green ' +
  'vulnerability vulnerabilities exploited exploit actively improper data untrusted remote code execution command injection authentication bypass deserialization buffer overflow memory corruption cross site scripting ' +
  'privilege escalation access control missing validation input path traversal use after free type confusion server client security gateway product products software system systems ' +
  'federal award contract contracts amount agency department national earthquake magnitude space weather recall class health travel advisory reconsider exercise increased caution ' +
  'news update updates warning watch north south east west region province state city county district km of near').split(' '));
export function anchorsOf(it: SourceItem): string[] {
  const t = String(it.title || '').replace(/^[^:]{0,24}:\s*/, (m) => (/CVE-/.test(m) ? m : ''));
  const out: string[] = [];
  for (const w of t.split(/[^A-Za-z0-9&'.-]+/)) {
    const clean = w.replace(/^[.'-]+|[.'-]+$/g, '');
    if (clean.length < 3 || /^\d/.test(clean) || /^CVE-/i.test(clean) || STOP.has(clean.toLowerCase())) continue;
    if (!out.some((o) => o.toLowerCase() === clean.toLowerCase())) out.push(clean);
  }
  return out;
}
const hasWord = (text: string, w: string) => new RegExp(`(^|[^A-Za-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9]|$)`, 'i').test(text);

/**
 * True when `claim` is backed by this item: it names the item's CVE (when the item has one) or
 * enough of the item's title names (two, or the only one), and it is the same kind of fact.
 */
export function itemBacks(it: SourceItem, claim: string): boolean {
  const text = String(claim || '');
  if (!text.trim()) return false;
  const itemCves = cveIds(`${it.title} ${it.key}`);
  if (itemCves.length) {
    if (!itemCves.some((c) => text.toUpperCase().includes(c.toUpperCase()))) return false;
  } else {
    const anchors = anchorsOf(it);
    if (!anchors.length) return false;
    const need = Math.min(2, anchors.length);
    if (anchors.filter((a) => hasWord(text, a)).length < need) return false;
  }
  return kindOk(it, text);
}

/** The item's most specific link: its own record page (e.g. the NVD page of its CVE) over a catalogue page. */
export function primaryLink(it: SourceItem): ProvSource {
  const ids = cveIds(`${it.title} ${it.key}`);
  return it.sources.find((s) => ids.some((id) => s.source_url.toUpperCase().includes(id))) || it.sources.find((s) => s.source_url === it.key) || it.sources[0];
}

/** Compact numbered list of items for a writer prompt. */
export function itemsBlock(items: RefItem[], maxChars = 3500): string {
  const lines: string[] = [];
  let n = 0;
  for (const it of items) {
    const line = `[${it.id}] ${it.title}${it.excerpt ? ' — ' + it.excerpt.slice(0, 110) : ''}`;
    if (n + line.length > maxChars) break;
    lines.push(line); n += line.length + 1;
  }
  return lines.join('\n');
}

/** Reference ids ("S3") named in a text, in order, deduped. */
export function refIds(text: string): string[] {
  return [...new Set((String(text || '').match(/\bS\d{1,3}\b/g) || []))];
}

function pushSources(out: ProvSource[], seen: Set<string>, it: SourceItem, max: number) {
  for (const s of it.sources) {
    if (out.length >= max) return;
    if (!seen.has(s.source_url)) { seen.add(s.source_url); out.push(s); }
  }
}

/**
 * Sources for one Sentinel fire from the item ledger. Candidates are the items the model said it
 * used (fire.items), or every item when it named none. An item counts only when it is in the fire's
 * domain and backs the fire's own claim (headline + pattern + entities; the analyst read is the
 * model's interpretation and does not count as a claim of fact). The fusion fire needs backed items
 * from at least two domains.
 */
export function fireItemSources(fire: { channel: string; headline: string; pattern: string; entities: string[]; items?: string[] }, items: RefItem[], domain: string | null, max = 4): ProvSource[] {
  const claim = [fire.headline, fire.pattern, (fire.entities || []).join(', ')].filter(Boolean).join('\n');
  const named = new Set(fire.items || []);
  const pool = named.size ? items.filter((it) => named.has(it.id)) : items;
  const backed = itemsForDomain(pool, domain).filter((it) => itemBacks(it, claim));
  if (!backed.length) return [];
  if (domain === null) {
    const doms = new Set(backed.flatMap((it) => itemDomains(it)));
    const distinct = backed.filter((it, i) => backed.findIndex((o) => itemDomains(o).join() === itemDomains(it).join()) === i);
    if (doms.size < 2 || distinct.length < 2) return [];
  }
  const out: ProvSource[] = []; const seen = new Set<string>();
  for (const it of backed) pushSources(out, seen, it, max);
  return out;
}

export interface Grounded { full: string; public: string; sources: ProvSource[]; kept: number; held: number }

const REF_GROUP = String.raw`(?:\[\s*S\d{1,3}(?:\s*[,;]\s*S\d{1,3})*\s*\]|\(\s*S\d{1,3}(?:\s*[,;]\s*S\d{1,3})*\s*\))`;
const REFS_RUN = new RegExp(String.raw`(?:\s*,?\s*${REF_GROUP})+`, 'g');

/**
 * Remove [S#] / (S#) references from a line and tidy what is left, so a public post never reads
 * "in is" or ".,,". A reference used as a noun mid-sentence ("absent in [S5] so far") becomes
 * "the cited record"; trailing references are dropped.
 */
export function stripRefs(line: string): string {
  let out = String(line || '').replace(REFS_RUN, (m, offset: number, whole: string) => {
    const after = whole.slice(offset + m.length);
    if (/^[\s.,;:!?)]*$/.test(after)) return '';                     // trailing: drop
    const before = whole.slice(0, offset);
    if (/\b(in|of|from|by|per|see|under|on|to|with)\s*$/i.test(before)) return ' the cited record';
    return '';
  });
  out = out.replace(/\(\s*[,;]?\s*\)/g, '')                          // emptied parentheses
    .replace(/\s+([,.;:!?])/g, '$1')                                    // space before punctuation
    .replace(/([,;])(?:\s*[,;])+/g, '$1')                               // ",," -> ","
    .replace(/[,;]+(?=[.!?]|\s*$)/g, '')                                // ".," / trailing ","
    .replace(/\.{2,}$/, '.')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+$/, '');
  return out;
}

/**
 * Ground a multi-line synthesis (daily brief, intel report) line by line. A line that cites [S#]
 * references keeps only the references whose item backs that line, and each kept reference is
 * replaced by that item's own link. `public` has only the lines with at least one backed
 * reference, under the headings that lead to them (empty sections are dropped, numbered lists are
 * renumbered); every other line is held. `full` (for the owner's email) keeps every line, with the
 * backed links in place and the references removed.
 */
export function groundText(text: string, items: RefItem[]): Grounded {
  const byId = new Map(items.map((it) => [it.id, it]));
  const full: string[] = []; const pub: string[] = [];
  const sources: ProvSource[] = []; const seen = new Set<string>();
  let kept = 0, held = 0;
  let heads: Array<{ level: number; text: string; shown: boolean }> = [];
  let num = 0;
  for (const raw of String(text || '').split('\n')) {
    const ids = refIds(raw);
    const bare = stripRefs(raw);
    const h = bare.match(/^\s*(#{1,6})\s/);
    if (h) {
      const level = h[1].length;
      heads = heads.filter((x) => x.level < level);
      heads.push({ level, text: bare, shown: false });
      num = 0; full.push(bare); continue;
    }
    if (!bare.trim()) { full.push(bare); continue; }
    const backed = ids.map((id) => byId.get(id)).filter((it): it is RefItem => !!it && itemBacks(it, bare));
    if (!backed.length) { full.push(bare); held++; continue; }
    const links: string[] = [];
    for (const it of backed) {
      const s = primaryLink(it);
      links.push(`${s.publisher} <${s.source_url}>`);
      for (const x of it.sources) if (!seen.has(x.source_url)) { seen.add(x.source_url); sources.push(x); }
    }
    const line = `${bare} (${links.join(' · ')})`;
    full.push(line);
    for (const x of heads) if (!x.shown) { pub.push(x.text); x.shown = true; }
    pub.push(line.replace(/^(\s*)\d+\.(\s)/, (_m, a: string, b: string) => `${a}${++num}.${b}`));
    kept++;
  }
  return { full: full.join('\n'), public: pub.join('\n'), sources, kept, held };
}

/** Source URLs shared by more than one item (catalogue pages like the CISA KEV list or the SWPC
 *  alerts page). They say nothing about WHICH record a fire is about, so record dedup ignores them. */
export function sharedUrls(items: SourceItem[]): Set<string> {
  const count = new Map<string, number>();
  for (const it of items) for (const u of new Set(it.sources.map((s) => s.source_url))) count.set(u, (count.get(u) || 0) + 1);
  return new Set([...count].filter(([, n]) => n > 1).map(([u]) => u));
}

/**
 * True when a fire cites a primary record that an earlier fire already posted inside the window.
 * Same record = same story, however the model words the headline or entities (seen Dec 13 2026:
 * the Eugia vancomycin Class I recall posted to #recall-safety at 13:33 and #drug-shortage at 14:35).
 */
export function recordAlreadyPosted(sources: ProvSource[] | undefined, history: Array<{ at: number; discord?: string; sources?: ProvSource[] }>, now: number, windowMs: number, shared: Set<string> = new Set()): boolean {
  const mine = new Set((sources || []).map((s) => s.source_url).filter((u) => u && !shared.has(u)));
  if (!mine.size) return false;
  return history.some((h) => h.discord === 'posted' && now - h.at <= windowMs && (h.sources || []).some((s) => mine.has(s.source_url)));
}

/** Items that name a watchlist target in their own title (each item lends only its own source). */
export function itemsNaming(target: string, items: RefItem[], max = 3): RefItem[] {
  const t = String(target || '').trim();
  if (t.length < 3) return [];
  return items.filter((it) => hasWord(`${it.title} ${it.key}`, t)).slice(0, max);
}
