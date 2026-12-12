/**
 * Pure parsers for the intergovernmental alert feeds that replaced GDELT news in the
 * @ozzie Featured MIND (MIND to-do 1103f15e, Dec 12 2026). No I/O, no '@/' imports,
 * so `node --test tests/` imports them directly.
 *
 * Why these feeds: @ozzie is a public Featured MIND, and MIND's provenance gate only
 * accepts Tier-1/2 sources. GDELT points at news outlets (never Tier 1) and 429s the
 * droplet. MINDapp PR 3470 put gdacs.org and who.int on the allowlist as Tier 1
 * Intergovernmental, and reliefweb.int as Tier 2 (UN OCHA curated reports).
 */
import type { IngestItem, ProvSource } from './ingest-core';

const one = (src: string, re: RegExp): string => (src.match(re)?.[1] || '').trim();
const decode = (s: string): string => s
  .replace(/<!\[CDATA\[|\]\]>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/&amp;/g, '&');
const strip = (s: string): string => decode(decode(s)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
/** Feeds still publish http:// links; the provenance gate wants https. */
export const toHttps = (u: string): string => u.trim().replace(/^http:\/\//i, 'https://');
const isoOrUndef = (d: string): string | undefined => { const t = Date.parse(d); return Number.isFinite(t) ? new Date(t).toISOString() : undefined; };
const src = (source_url: string, title: string, publisher: string, publication_date?: string): ProvSource[] =>
  /^https:\/\//.test(source_url) ? [{ source_url, title: title.slice(0, 300), publisher, ...(publication_date ? { publication_date } : {}) }] : [];

/**
 * GDACS RSS (EC Joint Research Centre + UN OCHA). Only Orange and Red alerts: Green is
 * ~98% of the feed (191 of 195 items on Dec 12 2026) and means low humanitarian impact.
 * The key carries the alert level, so an Orange event that escalates to Red is ingested again.
 */
export function parseGdacs(xml: string, levels: string[] = ['Orange', 'Red']): IngestItem[] {
  const out: IngestItem[] = [];
  for (const e of String(xml || '').split(/<item>/).slice(1)) {
    const level = one(e, /<gdacs:alertlevel>([\s\S]*?)<\/gdacs:alertlevel>/);
    if (!levels.includes(level)) continue;
    const title = strip(one(e, /<title>([\s\S]*?)<\/title>/));
    const link = toHttps(decode(one(e, /<link>([\s\S]*?)<\/link>/)));
    const guid = one(e, /<guid[^>]*>([\s\S]*?)<\/guid>/);
    const pub = one(e, /<pubDate>([\s\S]*?)<\/pubDate>/);
    const desc = strip(one(e, /<description>([\s\S]*?)<\/description>/));
    const country = strip(one(e, /<gdacs:country>([\s\S]*?)<\/gdacs:country>/));
    if (!title || !link) continue;
    out.push({
      key: `${guid || link}:${level}`,
      title: `Disaster (${level}): ${title}`.slice(0, 120),
      content: `# ${title}\nGDACS alert level: ${level}${country ? `\nCountry: ${country}` : ''}\nPublished: ${pub}\n${link}\n\n${desc.slice(0, 900)}\n\nSource: GDACS (Global Disaster Alert and Coordination System, EC JRC and UN OCHA). Entity types: event, location, disaster.`,
      tags: ['ozzie', 'ingest', 'gdacs', 'disaster', 'event', level.toLowerCase()],
      provenance: src(link, title, 'GDACS (European Commission JRC and UN OCHA)', isoOrUndef(pub)),
    });
  }
  return out;
}

type DonRow = { Title?: string; OverrideTitle?: string; UrlName?: string; ItemDefaultUrl?: string; PublicationDateAndTime?: string; Summary?: string };
/** WHO Disease Outbreak News, from https://www.who.int/api/news/diseaseoutbreaknews (OData JSON). */
export function parseWhoDon(json: unknown): IngestItem[] {
  const rows = ((json as { value?: DonRow[] } | null)?.value) || [];
  const out: IngestItem[] = [];
  for (const r of rows) {
    const slug = String(r.UrlName || r.ItemDefaultUrl || '').replace(/^\//, '').trim();
    const title = strip(r.OverrideTitle || r.Title || '');
    if (!slug || !title) continue;
    const url = `https://www.who.int/emergencies/disease-outbreak-news/item/${slug}`;
    const summary = strip(r.Summary || '');
    out.push({
      key: slug,
      title: `Outbreak: ${title}`.slice(0, 120),
      content: `# ${title}\nWHO Disease Outbreak News ${slug}\nPublished: ${r.PublicationDateAndTime || ''}\n${url}\n\n${summary.slice(0, 1400)}\n\nSource: World Health Organization. Entity types: disease, location, event, organization.`,
      tags: ['ozzie', 'ingest', 'who', 'health', 'bio', 'outbreak', 'event'],
      provenance: src(url, title, 'World Health Organization', r.PublicationDateAndTime ? isoOrUndef(r.PublicationDateAndTime) : undefined),
    });
  }
  return out;
}

/**
 * ReliefWeb headlines RSS (UN OCHA). Crisis, conflict, displacement and food-security reports
 * for the geopolitical/conflict channels GDELT used to feed. Tier 2: ReliefWeb republishes
 * agency and NGO reports, so the original publisher is kept in the content.
 */
export function parseReliefweb(xml: string): IngestItem[] {
  const out: IngestItem[] = [];
  for (const e of String(xml || '').split(/<item>/).slice(1)) {
    const title = strip(one(e, /<title>([\s\S]*?)<\/title>/));
    const link = toHttps(decode(one(e, /<link>([\s\S]*?)<\/link>/)));
    const pub = one(e, /<pubDate>([\s\S]*?)<\/pubDate>/);
    const descRaw = decode(one(e, /<description>([\s\S]*?)<\/description>/));
    const country = strip(one(descRaw, /class="tag country"[^>]*>([\s\S]*?)<\/div>/)).replace(/^Countr(y|ies):\s*/i, '');
    const origin = strip(one(descRaw, /class="tag source"[^>]*>([\s\S]*?)<\/div>/)).replace(/^Sources?:\s*/i, '');
    const body = strip(descRaw.replace(/<div class="tag[\s\S]*?<\/div>/g, ''));
    if (!title || !/^https:\/\/reliefweb\.int\//.test(link)) continue;
    out.push({
      key: link,
      title: `Crisis: ${title}`.slice(0, 120),
      content: `# ${title}\n${country ? `Country: ${country}\n` : ''}${origin ? `Original publisher: ${origin}\n` : ''}Published: ${pub}\n${link}\n\n${body.slice(0, 1200)}\n\nSource: ReliefWeb (UN OCHA), analysis tier. Entity types: event, location, organization, conflict, humanitarian.`,
      tags: ['ozzie', 'ingest', 'reliefweb', 'geopolitical', 'humanitarian', 'crisis', 'event'],
      provenance: src(link, title, origin ? `ReliefWeb (UN OCHA), from ${origin}`.slice(0, 280) : 'ReliefWeb (UN OCHA)', isoOrUndef(pub)),
    });
  }
  return out;
}

/**
 * U.S. State Department travel advisories (travel.state.gov, Tier 1 .gov). Level 3 "Reconsider
 * Travel" and Level 4 "Do Not Travel" advisories issued or updated in the last `maxAgeDays`.
 * They name armed conflict, terrorism, civil unrest and kidnapping risk by country, so they feed
 * the conflict and geopolitical channels GDELT used to feed. (ReliefWeb's RSS returns 406
 * "Blocked due to bot activity" to Ozzie's honest User-Agent, and its API needs a registered
 * appname, so it is not scheduled.) Key = link + date, so an updated advisory is ingested again.
 */
export function parseTravelAdvisories(xml: string, now: number = Date.now(), maxAgeDays = 30, minLevel = 3): IngestItem[] {
  const out: IngestItem[] = [];
  for (const e of String(xml || '').split(/<item>/).slice(1)) {
    const title = strip(one(e, /<title>([\s\S]*?)<\/title>/));
    const level = Number(title.match(/Level (\d)/)?.[1] || 0);
    if (level < minLevel) continue;
    const link = toHttps(decode(one(e, /<link>([\s\S]*?)<\/link>/)));
    const pub = one(e, /<pubDate>([\s\S]*?)<\/pubDate>/);
    const t = Date.parse(pub);
    if (!Number.isFinite(t) || now - t > maxAgeDays * 86400_000) continue;
    if (!title || !/^https:\/\/travel\.state\.gov\//.test(link)) continue;
    const country = title.split(' - ')[0].trim();
    const body = strip(one(e, /<description>([\s\S]*?)<\/description>/)).replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
    out.push({
      key: `${link}|${new Date(t).toISOString().slice(0, 10)}`,
      title: `Travel advisory: ${title}`.slice(0, 120),
      content: `# ${title}\nCountry: ${country}\nAdvisory level: ${level}\nIssued or updated: ${pub}\n${link}\n\n${body.slice(0, 1600)}\n\nSource: U.S. Department of State travel advisories. Entity types: location, event, conflict, organization.`,
      tags: ['ozzie', 'ingest', 'state-dept', 'travel-advisory', 'geopolitical', 'conflict', `level-${level}`],
      provenance: src(link, title, 'U.S. Department of State', new Date(t).toISOString()),
    });
  }
  return out;
}
