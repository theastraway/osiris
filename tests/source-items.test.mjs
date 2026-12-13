// Run: node --test tests/  (Node 22.18+). MIND to-do 045e3f51, Dec 13 2026.
// Sentinel and the brief/intel/watchlist writers cite primary records ITEM BY ITEM: a record lends
// only its own link, and only to a claim it actually backs. The Dec 12 "Karman Holdings critical
// security alert" must stay held even though a real Karman SEC filing sits in the ledger.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordAlreadyPosted, sharedUrls, stripRefs, mergeLedger, refItems, itemBacks, fireItemSources, groundText, itemsNaming, itemsForDomain, anchorsOf, itemsBlock, refIds } from '../src/lib/source-items.ts';
import { citedOnly, gatePublicPost } from '../src/lib/provenance-cite.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = (source_url, publisher) => [{ source_url, title: 't', publisher }];

// Shapes copied from ingest-sources.ts / feed-parsers.ts.
const FEED = [
  { key: 'CVE-2026-50522', title: 'CVE-2026-50522: Microsoft SharePoint Deserialization of Untrusted Data Vulnerability', content: '# x\nVendor: Microsoft · Product: SharePoint', tags: ['ozzie', 'ingest', 'cyber', 'kev', 'cve'],
    provenance: [...P('https://www.cisa.gov/known-exploited-vulnerabilities-catalog', 'CISA'), ...P('https://nvd.nist.gov/vuln/detail/CVE-2026-50522', 'NIST National Vulnerability Database')] },
  { key: 'CVE-2026-48027', title: 'CVE-2026-48027: Nx Console Embedded Malicious Code', content: 'Vendor: Nx', tags: ['ozzie', 'ingest', 'cyber', 'kev', 'cve'],
    provenance: P('https://nvd.nist.gov/vuln/detail/CVE-2026-48027', 'NIST National Vulnerability Database') },
  { key: 'https://www.sec.gov/Archives/edgar/data/1/0001.htm', title: 'SEC 8-K: 8-K - Karman Holdings Inc. (0001963685) (Filer)', content: 'Material corporate event.', tags: ['ozzie', 'ingest', 'edgar', 'corporate', 'financial'],
    provenance: P('https://www.sec.gov/Archives/edgar/data/1/0001.htm', 'U.S. Securities and Exchange Commission (EDGAR)') },
  { key: 'us7000abcd', title: 'M6.4 earthquake — 52 km SW of Ica, Peru', content: 'Location: Peru', tags: ['ozzie', 'ingest', 'seismic', 'event'],
    provenance: P('https://earthquake.usgs.gov/earthquakes/eventpage/us7000abcd', 'U.S. Geological Survey') },
  { key: 'blog-1', title: 'Kun Peng International sanctions story', content: 'x', tags: ['ozzie', 'ingest', 'geopolitical'],
    provenance: P('https://someblog.example.com/kun-peng', 'blog') },
  { key: 'advisory-ve', title: 'Travel advisory: Venezuela - Level 4: Do Not Travel', content: 'Do not travel', tags: ['ozzie', 'ingest', 'state-dept', 'travel-advisory', 'geopolitical', 'conflict'],
    provenance: P('https://travel.state.gov/content/travel/en/traveladvisories/traveladvisories/venezuela-travel-advisory.html', 'U.S. Department of State') },
];
const ledger = mergeLedger([], FEED, citedOnly, 1_000_000);
const items = refItems(ledger);
const byKey = (k) => items.find((i) => i.key === k);

test('ledger: keeps only items with a Tier-1/2 source, each with its OWN sources', () => {
  assert.equal(ledger.length, 5);                          // the blog item has no allowlisted source
  assert.ok(!ledger.some((i) => /Kun Peng/.test(i.title)));
  const sp = ledger.find((i) => i.key === 'CVE-2026-50522');
  assert.deepEqual(sp.sources.map((s) => s.source_url), ['https://www.cisa.gov/known-exploited-vulnerabilities-catalog', 'https://nvd.nist.gov/vuln/detail/CVE-2026-50522']);
  assert.ok(!sp.tags.includes('ozzie'));
});

test('ledger: refreshes a re-seen key, expires old items, caps size', () => {
  const again = mergeLedger(ledger, [FEED[0]], citedOnly, 2_000_000);
  assert.equal(again.length, 5);
  assert.equal(again[0].key, 'CVE-2026-50522');
  assert.equal(again[0].at, 2_000_000);
  assert.equal(mergeLedger(ledger, [], citedOnly, 1_000_000 + 8 * 24 * 3600_000).length, 0);
  assert.equal(mergeLedger(ledger, [], citedOnly, 1_000_000, 2).length, 2);
});

test('refItems / refIds / itemsBlock', () => {
  assert.equal(items[0].id, 'S1');
  assert.deepEqual(refIds('a [S3, S12] b S3 [S1]'), ['S3', 'S12', 'S1']);
  assert.match(itemsBlock(items), /^\[S1\] /);
  assert.ok(itemsBlock(items, 50).length <= 200);
});

test('anchors: the names in the title, not the boilerplate', () => {
  assert.deepEqual(anchorsOf(byKey('https://www.sec.gov/Archives/edgar/data/1/0001.htm')), ['Karman']);
  assert.deepEqual(anchorsOf(byKey('us7000abcd')), ['M6.4', 'Ica', 'Peru']);
});

test('itemBacks: a CVE record only backs a claim naming that CVE', () => {
  const sp = byKey('CVE-2026-50522');
  assert.equal(itemBacks(sp, 'CVE-2026-50522 in Microsoft SharePoint is being exploited'), true);
  assert.equal(itemBacks(sp, 'Microsoft SharePoint flaw exploited'), false);          // no CVE id named
  assert.equal(itemBacks(sp, 'CVE-2026-99999 in Microsoft SharePoint'), false);
});

test('itemBacks: the Karman 8-K backs a filing claim, never a security-alert claim', () => {
  const k = byKey('https://www.sec.gov/Archives/edgar/data/1/0001.htm');
  assert.equal(itemBacks(k, 'Karman Holdings filed an 8-K with the SEC'), true);
  assert.equal(itemBacks(k, 'Critical security alert for Karman Holdings'), false);
  assert.equal(itemBacks(k, 'Kun Peng International filed an 8-K'), false);
});

test('fire: the Dec 12 Karman / Kun Peng / CVE-2026-48027 fire stays held', () => {
  const fire = { channel: 'data-breach', headline: 'Critical security alert for Karman Holdings', pattern: 'Outreach plus sanctions on Kun Peng', entities: ['Karman Holdings', 'Kun Peng'], items: ['S1', 'S2', 'S3', 'S4', 'S5'] };
  assert.deepEqual(fireItemSources(fire, itemsForDomain(items, 'cyber'), 'cyber'), []);
  // Same story on a financial channel: the 8-K is in-domain, but the claim is not a filing.
  assert.deepEqual(fireItemSources({ ...fire, channel: 'fraud-enforcement' }, items, 'financial'), []);
  // The fusion lens: Karman + CVE-2026-48027 named together does not borrow the CVE's NVD page.
  const fusion = { channel: 'black-swan', headline: 'Karman Holdings linked to CVE-2026-48027 supply-chain attack', pattern: 'Karman and Nx Console CVE-2026-48027', entities: ['Karman Holdings', 'Nx Console'] };
  assert.deepEqual(fireItemSources(fusion, items, null), []);
  assert.equal(gatePublicPost('x', [], {}).post, false);
});

test('fire: a real KEV fire cites its own record, and only its own', () => {
  const fire = { channel: 'cve-critical', headline: 'Microsoft SharePoint CVE-2026-50522 actively exploited (CISA KEV)', pattern: 'CISA KEV lists CVE-2026-50522', entities: ['Microsoft', 'SharePoint'], items: [byKey('CVE-2026-50522').id] };
  const s = fireItemSources(fire, items, 'cyber');
  assert.deepEqual(s.map((x) => x.source_url), ['https://www.cisa.gov/known-exploited-vulnerabilities-catalog', 'https://nvd.nist.gov/vuln/detail/CVE-2026-50522']);
  assert.ok(!s.some((x) => x.source_url.includes('48027')));
  assert.equal(gatePublicPost('x', s, {}).post, true);
});

test('fire: a wrongly listed record is ignored (the model cannot launder a source)', () => {
  const fire = { channel: 'cve-critical', headline: 'Fortinet CVE-2026-39808 exploited', pattern: 'x', entities: ['Fortinet'], items: [byKey('CVE-2026-50522').id] };
  assert.deepEqual(fireItemSources(fire, items, 'cyber'), []);
});

test('fire: a quake fire cites the USGS event page; an out-of-domain record does not count', () => {
  const fire = { channel: 'major-earthquake', headline: 'M6.4 earthquake near Ica, Peru', pattern: 'USGS M6.4 quake 52 km SW of Ica, Peru', entities: ['Ica', 'Peru'] };
  assert.deepEqual(fireItemSources(fire, items, 'disaster').map((s) => s.source_url), ['https://earthquake.usgs.gov/earthquakes/eventpage/us7000abcd']);
  assert.deepEqual(fireItemSources(fire, items, 'cyber'), []);
});

test('groundText: backed bullets post with their own link, unbacked bullets are held', () => {
  const sp = byKey('CVE-2026-50522').id, k = byKey('https://www.sec.gov/Archives/edgar/data/1/0001.htm').id, q = byKey('us7000abcd').id;
  const brief = [
    '## Key Findings',
    `- CVE-2026-50522 in Microsoft SharePoint is on the CISA KEV list [${sp}]`,
    `- Karman Holdings faces a critical security alert [${k}]`,
    '- Kun Peng International was sanctioned over the West Bank',
    `- An M6.4 earthquake struck near Ica, Peru [${q}, ${sp}]`,
    '## Recommended Follow-ups',
    '- Keep watching',
  ].join('\n');
  const g = groundText(brief, items);
  assert.equal(g.kept, 2);
  assert.equal(g.held, 3);
  assert.match(g.public, /^## Key Findings\n- CVE-2026-50522/);
  assert.match(g.public, /<https:\/\/nvd\.nist\.gov\/vuln\/detail\/CVE-2026-50522>/);
  assert.match(g.public, /Peru \(U\.S\. Geological Survey <https:\/\/earthquake\.usgs\.gov\/earthquakes\/eventpage\/us7000abcd>\)$/m);
  assert.doesNotMatch(g.public, /Karman|Kun Peng|Recommended/);
  assert.ok(!g.sources.some((s) => s.source_url.includes('sec.gov')));
  assert.match(g.full, /Karman Holdings faces a critical security alert$/m);   // email keeps it, without the false cite
  assert.doesNotMatch(g.full, /\[S\d+/);
  assert.equal(groundText('## Only\n- nothing cited', items).kept, 0);
});

test('every public line naming Karman, Kun Peng or CVE-2026-48027 carries a Tier-1/2 link', () => {
  const k = byKey('https://www.sec.gov/Archives/edgar/data/1/0001.htm').id, nx = byKey('CVE-2026-48027').id;
  const g = groundText([
    `- Karman Holdings filed an 8-K with the SEC [${k}]`,
    `- Karman Holdings hacked via CVE-2026-48027 [${k}, ${nx}]`,
    `- CVE-2026-48027 (Nx Console embedded malicious code) is on CISA KEV [${nx}]`,
    '- Kun Peng International sanctions',
  ].join('\n'), items);
  for (const line of g.public.split('\n').filter((l) => /Karman|Kun Peng|CVE-2026-48027/.test(l))) {
    assert.ok(citedOnly([{ source_url: (line.match(/<(https:[^>]+)>/) || [])[1] || '', title: 't', publisher: 'p' }]).length, line);
  }
  // the hacking claim may only carry the Nx record's own link, never the Karman filing
  const hack = g.public.split('\n').find((l) => /hacked/.test(l));
  assert.ok(hack && !/sec\.gov/.test(hack) && /CVE-2026-48027>/.test(hack));
  assert.doesNotMatch(g.public, /Kun Peng/);
});

test('watchlist: a target cites only records naming it', () => {
  assert.deepEqual(itemsNaming('Karman Holdings', items).map((i) => i.key), ['https://www.sec.gov/Archives/edgar/data/1/0001.htm']);
  assert.deepEqual(itemsNaming('Kun Peng', items), []);
  assert.deepEqual(itemsNaming('Pe', items), []);
});

test('writers are wired: every public writer cites per item; the escape hatch is not set in code', () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  assert.match(read('src/app/api/ozzie/ingest/route.ts'), /recordSourceItems\(items\)/);
  assert.match(read('src/lib/sentinel.ts'), /fireItemSources\(/);
  assert.match(read('src/app/api/ozzie/cron/sentinel/route.ts'), /postFire\(f, snap, items, history\)/);
  for (const w of ['daily-brief', 'intel-report']) assert.match(read(`src/app/api/ozzie/cron/${w}/route.ts`), /groundText\(raw, items\)[\s\S]*g\.public/, w);
  assert.match(read('src/app/api/ozzie/cron/watchlist-scan/route.ts'), /itemsNaming\(/);
  assert.match(read('src/app/api/ozzie/cron/monitor-scan/route.ts'), /sources: src/);
  assert.match(read('src/lib/monitors.ts'), /quakeSources\(fresh\)/);
  for (const f of ['docker-compose.yml', 'src/lib/discord-broadcast.ts', 'src/lib/sentinel.ts']) assert.doesNotMatch(read(f), /OZZIE_DISCORD_ALLOW_UNSOURCED\s*[:=]\s*['"]?1/, f);
});

// Seen live in the first public intel report after deploy (Dec 13 2026 14:02Z): references stripped
// mid-sentence left "in is" and ".,,", a held line left numbering at 1,2,3,5, and empty sections stayed.
test('stripRefs: no "in is", no ".,,", no empty parentheses', () => {
  assert.equal(stripRefs('- The absence of Kenya/Nigeria in [S5] is a critical gap.'), '- The absence of Kenya/Nigeria in the cited record is a critical gap.');
  assert.equal(stripRefs('- affecting these entities. [S1], [S2], [S3]'), '- affecting these entities.');
  assert.equal(stripRefs('- affecting these entities.[S1],[S2],'), '- affecting these entities.');
  assert.equal(stripRefs('- Spread confirmed (S3, S4) by November [S3]'), '- Spread confirmed by November');
  assert.equal(stripRefs('- G1 storm, S1 radiation storm [S2]'), '- G1 storm, S1 radiation storm');
  assert.equal(stripRefs('## Heading'), '## Heading');
});

test('groundText: empty sections dropped, numbered lists renumbered', () => {
  const sp = byKey('CVE-2026-50522').id, q = byKey('us7000abcd').id;
  const g = groundText([
    '# Report', '## Executive Summary', 'Nothing sourced here.', '## Top Developments',
    `- CVE-2026-50522 in Microsoft SharePoint is on CISA KEV [${sp}]`,
    '## Cross-Source Connections', '- speculation', '## Recommended Watch Items',
    `1. Watch CVE-2026-50522 patching [${sp}]`, '2. Unsourced thing', `3. Aftershocks of the M6.4 earthquake near Ica, Peru [${q}]`,
  ].join('\n'), items);
  const lines = g.public.split('\n');
  assert.deepEqual(lines.filter((l) => l.startsWith('#')), ['# Report', '## Top Developments', '## Recommended Watch Items']);
  assert.match(g.public, /^1\. Watch CVE-2026-50522/m);
  assert.match(g.public, /^2\. Aftershocks/m);
  assert.doesNotMatch(g.public, /Executive|Cross-Source|speculation|Unsourced/);
});

test('record dedup: the same primary record never posts twice in the window; catalogue pages do not count', () => {
  const fda = { source_url: 'https://api.fda.gov/drug/enforcement.json?search=recall_number:%22D-0200-2027%22', title: 't', publisher: 'FDA' };
  const kev = { source_url: 'https://www.cisa.gov/known-exploited-vulnerabilities-catalog', title: 't', publisher: 'CISA' };
  const hist = [{ at: 1000, discord: 'posted', sources: [fda] }, { at: 1000, discord: 'held', sources: [kev] }];
  assert.equal(recordAlreadyPosted([fda], hist, 2000, 72 * 3600_000), true);
  assert.equal(recordAlreadyPosted([fda], hist, 1000 + 73 * 3600_000, 72 * 3600_000), false);
  assert.equal(recordAlreadyPosted([kev], hist, 2000, 72 * 3600_000), false);           // only held before
  const twoKev = [...items, { ...items[0], key: 'CVE-2026-1', id: 'S99' }];
  assert.ok(sharedUrls(twoKev).has(kev.source_url));
  const postedKev = [{ at: 1000, discord: 'posted', sources: [kev] }];
  assert.equal(recordAlreadyPosted([kev], postedKev, 2000, 72 * 3600_000, sharedUrls(twoKev)), false);
  assert.equal(recordAlreadyPosted([], hist, 2000, 72 * 3600_000), false);
});
