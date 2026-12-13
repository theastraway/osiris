// Run: node --test tests/  (Node 22.18+). To-do 07f6e32b, Dec 13 2026.
// Public Discord posts need a Tier-1/2 source. On Dec 12 the Sentinel put an unverified
// "Karman Holdings critical security alert" story into #signals 100+ times with no source.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gatePublicPost, citedOnly, fireSources, discordSources } from '../src/lib/provenance-cite.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NVD = { source_url: 'https://nvd.nist.gov/vuln/detail/CVE-2026-1111', title: 't', publisher: 'NIST National Vulnerability Database' };
const BLOG = { source_url: 'https://someblog.example.com/karman-hack', title: 't', publisher: 'blog' };

test('gate: uncited post is held', () => {
  const d = gatePublicPost('CRITICAL: Karman Holdings breached', [], {});
  assert.equal(d.post, false);
  assert.match(d.reason, /held/);
});

test('gate: a non-allowlisted source does not count', () => {
  assert.equal(gatePublicPost('x', [BLOG], {}).post, false);
  assert.deepEqual(citedOnly([BLOG, NVD, NVD]), [NVD]);
});

test('gate: cited post goes out with its sources appended, links not unfurled', () => {
  const d = gatePublicPost('CVE-2026-1111 added to KEV', [NVD], {});
  assert.equal(d.post, true);
  assert.ok(d.content.endsWith(discordSources([NVD])));
  assert.match(d.content, /<https:\/\/nvd\.nist\.gov\/vuln\/detail\/CVE-2026-1111>/);
});

test('gate: explicit env opt-in is the only way to post unsourced', () => {
  assert.equal(gatePublicPost('x', [], { OZZIE_DISCORD_ALLOW_UNSOURCED: '1' }).post, true);
  assert.equal(gatePublicPost('x', [], { OZZIE_DISCORD_ALLOW_UNSOURCED: 'true' }).post, false);
  assert.equal(gatePublicPost('   ', [NVD], {}).post, false);
});

test('fireSources: the Dec 12 Karman fire has no source and is held', () => {
  // Shape of the real Dec 12 snapshot: Karman sits in one paragraph, an unrelated OFAC action in another.
  const snap = 'Karman Holdings Inc. filed a 10-Q. Ozzie-Outreach emailed security@karman-sd.com about an exposure. ' + 'Other activity in the graph covers federal contracts, quakes and recalls. '.repeat(6) + 'Afghanistan sanctions update https://ofac.treasury.gov/recent-actions/2026';
  const fire = { headline: 'Critical security alert for Karman Holdings', pattern: 'Outreach plus sanctions', entities: ['Karman Holdings', 'Kun Peng'] };
  const s = fireSources(fire, snap);
  assert.deepEqual(s, []);
  assert.equal(gatePublicPost('x', s, {}).post, false);
});

test('fireSources: a CVE fire cites the NVD record only for the CVE it names', () => {
  const snap = 'Ivanti EPMM CVE-2026-1111 is in CISA KEV https://www.cisa.gov/known-exploited-vulnerabilities-catalog . Fortinet CVE-2026-2222 also listed.';
  const fire = { headline: 'Ivanti EPMM CVE-2026-1111 actively exploited', pattern: 'KEV listing', entities: ['Ivanti'] };
  const urls = fireSources(fire, snap).map((s) => s.source_url);
  assert.ok(urls.includes('https://www.cisa.gov/known-exploited-vulnerabilities-catalog'));
  assert.ok(urls.includes('https://nvd.nist.gov/vuln/detail/CVE-2026-1111'));
  assert.ok(!urls.some((u) => u.includes('CVE-2026-2222')));
});

test('every Discord write goes through the gate', () => {
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(e.name)) files.push(p); } };
  walk(path.join(ROOT, 'src'));
  const posters = files.filter((f) => /discord(app)?\.com\/api\/webhooks|DISCORD_WEBHOOK|DISCORD_SENTINEL_WEBHOOKS/.test(fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(ROOT, f).split(path.sep).join('/'));
  assert.deepEqual(posters.sort(), ['src/lib/discord-broadcast.ts', 'src/lib/sentinel.ts']);
  for (const p of posters) assert.match(fs.readFileSync(path.join(ROOT, p), 'utf8'), /gatePublicPost\(/, p);
});
