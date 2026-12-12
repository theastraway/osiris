// Run: node --test tests/  (Node 22.18+ strips TS types on import). MIND to-do 1103f15e, Dec 12 2026.
// Fixtures are real GDACS / ReliefWeb / WHO DON responses captured from the droplet on Dec 12 2026.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseGdacs, parseWhoDon, parseReliefweb, parseTravelAdvisories, toHttps } from '../src/lib/feed-parsers.ts';
import { citeSources, extractUrls, publisherFor, sourcesSection, sourceLines, cveIds, near, dossierConfidence } from '../src/lib/provenance-cite.ts';

const fx = (f) => fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');
const validProv = (p) => p.length === 1 && /^https:\/\//.test(p[0].source_url) && p[0].title && p[0].publisher;

test('gdacs: only Orange/Red, https provenance on gdacs.org, level in key', () => {
  const items = parseGdacs(fx('gdacs.xml'));
  assert.equal(items.length, 2);                       // fixture has 2 Orange + 1 Green
  for (const it of items) {
    assert.ok(validProv(it.provenance), JSON.stringify(it.provenance));
    assert.match(it.provenance[0].source_url, /^https:\/\/www\.gdacs\.org\/report\.aspx\?/);
    assert.ok(!it.provenance[0].source_url.includes('&amp;'));
    assert.match(it.key, /:Orange$/);
    assert.match(it.title, /^Disaster \(Orange\): /);
    assert.ok(it.tags.includes('orange'));
  }
  assert.equal(parseGdacs(fx('gdacs.xml'), ['Green']).length, 1);
  assert.deepEqual(parseGdacs(''), []);
});

test('who_don: canonical DON item URL, WHO publisher, ISO date', () => {
  const items = parseWhoDon(JSON.parse(fx('who_don.json')));
  assert.equal(items.length, 2);
  for (const it of items) {
    assert.ok(validProv(it.provenance));
    assert.match(it.provenance[0].source_url, /^https:\/\/www\.who\.int\/emergencies\/disease-outbreak-news\/item\/\d{4}-DON\d+$/);
    assert.equal(it.provenance[0].publisher, 'World Health Organization');
    assert.match(it.key, /^\d{4}-DON\d+$/);
    assert.ok(it.content.length > 200);
  }
  assert.deepEqual(parseWhoDon(null), []);
  assert.deepEqual(parseWhoDon({ value: [{ Title: 'x' }] }), []);   // no slug -> no item
});

test('reliefweb: report links, original publisher kept, no HTML left', () => {
  const items = parseReliefweb(fx('reliefweb.xml'));
  assert.equal(items.length, 3);
  for (const it of items) {
    assert.ok(validProv(it.provenance));
    assert.match(it.provenance[0].source_url, /^https:\/\/reliefweb\.int\/report\//);
    assert.match(it.provenance[0].publisher, /^ReliefWeb \(UN OCHA\)/);
    assert.ok(!/<div|&lt;/.test(it.content), it.content.slice(0, 300));
  }
});

test('toHttps upgrades http only', () => {
  assert.equal(toHttps('http://www.gdacs.org/x'), 'https://www.gdacs.org/x');
  assert.equal(toHttps('https://a.b/'), 'https://a.b/');
});

test('citeSources: keeps allowlisted publishers, drops news and look-alikes', () => {
  const ctx = `{"content": "Acme Corp. CVE detail https:\\/\\/nvd.nist.gov\\/vuln\\/detail\\/CVE-2026-150514. Filing http://www.sec.gov/Archives/edgar/data/1/x.htm, news https://www.reuters.com/world/x and https://who.int.evil.com/x plus https://www.gdacs.org/report.aspx?eventtype=EQ&eventid=1)"}`;
  const src = citeSources(ctx, 'Acme Corp');
  assert.deepEqual(src.map((s) => s.source_url), [
    'https://nvd.nist.gov/vuln/detail/CVE-2026-150514',
    'https://www.sec.gov/Archives/edgar/data/1/x.htm',
    'https://www.gdacs.org/report.aspx?eventtype=EQ&eventid=1',
  ]);
  assert.equal(src[0].publisher, 'NIST National Vulnerability Database');
  for (const s of src) assert.ok(s.title.startsWith('Acme Corp - '));
});

test('citeSources: no allowlisted URL -> empty (dossier is not written), cap respected', () => {
  assert.deepEqual(citeSources('analysis with no links, https://example.com/a', 'X'), []);
  const many = Array.from({ length: 20 }, (_, i) => `https://nvd.nist.gov/vuln/detail/CVE-2026-${1000 + i}`).join(' ');
  assert.equal(citeSources('X ' + many, 'X').length, 8);
  assert.equal(extractUrls('a https://x.gov/a. https://x.gov/a').length, 1);
});

test('publisherFor: generic .gov/.mil fallback, unknown denied', () => {
  assert.equal(publisherFor('https://www.cisa.gov/kev'), 'CISA');
  assert.equal(publisherFor('https://inciweb.nwcg.gov/x'), 'inciweb.nwcg.gov');
  assert.equal(publisherFor('https://api.gdeltproject.org/x'), '');
  assert.equal(publisherFor('not a url'), '');
});

test('sourcesSection renders a markdown list, empty for none', () => {
  assert.equal(sourcesSection([]), '');
  assert.match(sourcesSection([{ source_url: 'https://a.gov/x', title: 't', publisher: 'A' }]), /## Sources\n- A: https:\/\/a\.gov\/x/);
});

test('travel advisories: Level 3/4 within the window only, travel.state.gov provenance', () => {
  const xml = fx('travel_advisories.xml');                 // Oman L3 Dec 11, Guatemala L3 Dec 1, Antigua L1 Dec 2
  const now = Date.parse('2026-12-12T21:00:00Z');
  const items = parseTravelAdvisories(xml, now);
  assert.deepEqual(items.map((i) => i.title.split(':')[1].trim().split(' - ')[0]), ['Oman', 'Guatemala']);
  for (const it of items) {
    assert.ok(validProv(it.provenance));
    assert.match(it.provenance[0].source_url, /^https:\/\/travel\.state\.gov\//);
    assert.equal(it.provenance[0].publisher, 'U.S. Department of State');
    assert.ok(it.tags.includes('level-3'));
    assert.ok(!/<p>|<b>|&nbsp;/.test(it.content));
  }
  assert.match(items[0].key, /\|2026-12-11$/);
  assert.equal(parseTravelAdvisories(xml, now, 5).length, 1);            // only Oman is within 5 days
  assert.equal(parseTravelAdvisories(xml, now, 30, 1).length, 3);
});

test('citeSources: CVE ids in the evidence cite their NVD record (pre-Dec-12 docs had no link)', () => {
  const ctx = '# CVE-2026-150443\\nPublished ... Source: NVD (nvd.nist.gov). Related CVE-2026-150443 and CVE-2025-9999.';
  const src = citeSources(ctx, 'CVE-2026-150443');
  assert.deepEqual(src.map((s) => s.source_url), [
    'https://nvd.nist.gov/vuln/detail/CVE-2026-150443',
    'https://nvd.nist.gov/vuln/detail/CVE-2025-9999',
  ]);
  // an explicit NVD link and the same CVE id do not double up
  assert.equal(citeSources('https://nvd.nist.gov/vuln/detail/CVE-2026-1000 CVE-2026-1000', 'CVE-2026-1000').length, 1);
  assert.deepEqual(cveIds('CVE-2026-1 is short, CVE-2026-0001 ok'), ['CVE-2026-0001']);
});

test('sourceLines: every provenance URL lands in the document text', () => {
  assert.equal(sourceLines([]), '');
  const t = sourceLines([{ source_url: 'https://nvd.nist.gov/vuln/detail/CVE-2026-1000', title: 't', publisher: 'NIST NVD' }]);
  assert.equal(t, '\n\nSource record (NIST NVD): https://nvd.nist.gov/vuln/detail/CVE-2026-1000');
  assert.deepEqual(extractUrls(t), ['https://nvd.nist.gov/vuln/detail/CVE-2026-1000']);
});

test('citeSources: sources far from the subject are NOT cited (the "Dossier: Afghanistan" laundering bug)', () => {
  const filler = ' lorem'.repeat(400);                     // ~2400 chars, beyond the 1200 window
  const ctx = `Afghanistan - Level 4: Do Not Travel https://travel.state.gov/x/afg.html${filler} CVE-2026-150443 https://nvd.nist.gov/vuln/detail/CVE-2026-48027`;
  const src = citeSources(ctx, 'Afghanistan');
  assert.deepEqual(src.map((s) => s.source_url), ['https://travel.state.gov/x/afg.html']);
  assert.deepEqual(citeSources(ctx.replace('Afghanistan - Level 4', 'Somewhere'), 'Afghanistan'), []);
  assert.ok(near('Oman - Level 3 ... https://travel.state.gov/omn', 'https://travel.state.gov/omn', 'oman'));
  assert.ok(!near('abc', 'abc', ''));
});

test('dossierConfidence reads the Confidence section', () => {
  assert.equal(dossierConfidence('## Risk\n0.9 stuff\n## Confidence\n- **Confidence: 0.1 (Very Low)**'), 0.1);
  assert.equal(dossierConfidence('## Confidence (0-1)\n0.75'), 0.75);
  assert.equal(dossierConfidence('## Confidence\nHigh: 1'), 1);
  assert.equal(dossierConfidence('no section'), null);
});

test('citeSources: with the dossier text, only CVEs the dossier names are cited', () => {
  const ctx = 'CVE-2026-48027 Nx Console RCE. Related KEV adds: CVE-2026-23871 CVE-2026-105519 https://nvd.nist.gov/vuln/detail/CVE-2026-52910 https://www.cisa.gov/known-exploited-vulnerabilities-catalog';
  const dossier = '# CVE-2026-48027\nCo-exploited with CVE-2026-23871.';
  const src = citeSources(ctx, 'CVE-2026-48027', 8, 3, undefined, dossier).map((s) => s.source_url);
  assert.deepEqual(src, [
    'https://www.cisa.gov/known-exploited-vulnerabilities-catalog',
    'https://nvd.nist.gov/vuln/detail/CVE-2026-48027',
    'https://nvd.nist.gov/vuln/detail/CVE-2026-23871',
  ]);
});
