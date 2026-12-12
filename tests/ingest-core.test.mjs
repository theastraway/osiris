// Run: node --test tests/  (Node 22.18+ strips TS types on import). To-do bff4e24d, Dec 12 2026.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSeen, nextSeen, selectNew, classifyWrite, errorSummary } from '../src/lib/ingest-core.ts';

const it = (key, prov = true) => ({ key, title: key, content: key, tags: [], provenance: prov ? [{ source_url: 'https://nvd.nist.gov/x', title: 't', publisher: 'p' }] : [] });

test('cve: new 6-digit ids are NOT blocked by an old 4-digit string cursor (the Aug-Dec freeze)', () => {
  const prev = parseSeen('CVE-2026-9869');            // the real stuck cursor from /data/ingest_state.json
  assert.ok('CVE-2026-140097' <= 'CVE-2026-9869');     // proves the old `id <= prev` string compare blocked it
  const fresh = selectNew([it('CVE-2026-140097'), it('CVE-2026-9869'), it('CVE-2026-150001')], prev);
  assert.deepEqual(fresh.map((x) => x.key), ['CVE-2026-140097', 'CVE-2026-150001']);
});

test('seen-set: legacy pipe cursors parse; empty/blank tolerated', () => {
  assert.deepEqual(parseSeen('a|b||c '), ['a', 'b', 'c']);
  assert.deepEqual(parseSeen(''), []);
  assert.deepEqual(parseSeen(undefined), []);
});

test('nextSeen: handled keys go first, deduped, bounded', () => {
  assert.equal(nextSeen(['a', 'b'], ['c', 'a']), 'c|a|b');
  const big = Array.from({ length: 900 }, (_, i) => `k${i}`);
  assert.equal(nextSeen(big, ['new']).split('|').length, 800);
  assert.equal(nextSeen(big, ['new']).split('|')[0], 'new');
});

test('selectNew: skips seen and duplicate keys, keeps order', () => {
  assert.deepEqual(selectNew([it('x'), it('y'), it('x'), it(''), it('z')], ['y']).map((i) => i.key), ['x', 'z']);
});

test('items beyond the per-run cap stay unseen (backlog drains instead of being lost)', () => {
  const items = Array.from({ length: 20 }, (_, i) => it(`id${i}`));
  const handled = selectNew(items, []).slice(0, 8).map((i) => i.key);
  const seen = parseSeen(nextSeen([], handled));
  assert.equal(selectNew(items, seen).length, 12);
});

test('classifyWrite: quota/credit/transient retry, bad document rejected', () => {
  assert.equal(classifyWrite(200), 'ok');
  assert.equal(classifyWrite(201), 'ok');
  for (const s of [0, 402, 408, 429, 500, 502, 503]) assert.equal(classifyWrite(s), 'retry', String(s));
  for (const s of [400, 401, 403, 413, 422]) assert.equal(classifyWrite(s), 'reject', String(s));
});

test('errorSummary: real MIND bodies become short, readable lines', () => {
  assert.equal(errorSummary(402, JSON.stringify({ detail: { error: 'storage_limit_reached', message: "You've used 1.07647 GB of your 1 GB storage." } })),
    "402 storage_limit_reached: You've used 1.07647 GB of your 1 GB storage.");
  assert.match(errorSummary(422, JSON.stringify({ detail: { error: 'provenance_rejected', message: 'This mind is a public Featured MIND' } })), /^422 provenance_rejected/);
  assert.equal(errorSummary(400, JSON.stringify({ detail: 'Either content or content_b64 is required' })), '400 Either content or content_b64 is required');
  assert.equal(errorSummary(502, '<html>Bad Gateway</html>'), '502 <html>Bad Gateway</html>');
  assert.ok(errorSummary(500, 'x'.repeat(500)).length <= 160);
});
