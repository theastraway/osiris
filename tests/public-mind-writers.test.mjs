// Run: node --test tests/  (Node 22.18+). To-do a11fbeb7, Dec 12 2026.
// @ozzie is a public Featured MIND: only cited Tier-1/2 source records may enter it.
// Until Dec 12, seven writers (Sentinel alerts, daily brief, intel report, monitor alerts,
// self-review, user investigations, outreach) POSTed uncited model output there; the gate
// answered 422 and the code swallowed it. Before the gate (Jun-Aug) those posts landed,
// and dossiers later repeated that speculation as fact. These tests keep it from coming back.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasProvenance } from '../src/lib/ingest-core.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !e.name.startsWith('._')) out.push(p);
  }
  return out;
}
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const files = walk(SRC);

test('only lib/ingest.ts (postDocResult) writes documents into the @ozzie MIND', () => {
  const writers = files.filter((f) => fs.readFileSync(f, 'utf8').includes('/developer/v1/documents')).map(rel);
  assert.deepEqual(writers, ['src/lib/ingest.ts']);
});

test('the seven former uncited writers no longer post documents', () => {
  for (const f of [
    'src/lib/sentinel.ts',
    'src/app/api/ozzie/cron/sentinel/route.ts',
    'src/app/api/ozzie/cron/daily-brief/route.ts',
    'src/app/api/ozzie/cron/intel-report/route.ts',
    'src/app/api/ozzie/cron/monitor-scan/route.ts',
    'src/app/api/ozzie/cron/self-review/route.ts',
    'src/app/api/ozzie/investigate/route.ts',
    'src/lib/outreach.ts',
  ]) {
    if (!fs.existsSync(path.join(ROOT, f))) continue; // GitHub master trails the droplet (Sentinel files are droplet-only)
    const s = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(!s.includes('developer/v1/documents'), `${f} still posts to /developer/v1/documents`);
    assert.ok(!/rememberFire|mindSaveDossier/.test(s), `${f} still references a removed @ozzie writer`);
  }
});

test('postDocResult refuses a write with no provenance before calling fetch', () => {
  const s = fs.readFileSync(path.join(SRC, 'lib/ingest.ts'), 'utf8');
  const body = s.slice(s.indexOf('export async function postDocResult'));
  const gate = body.indexOf('hasProvenance(provenance)');
  const call = body.indexOf('fetch(');
  assert.ok(gate > 0 && call > 0 && gate < call, 'hasProvenance check must come before the fetch');
});

test('every postDocResult caller passes a provenance argument', () => {
  for (const f of files) {
    if (rel(f) === 'src/lib/ingest.ts') continue;
    const s = fs.readFileSync(f, 'utf8');
    for (const m of s.matchAll(/postDoc(?:Result)?\(/g)) {
      // crude arg count: a 4th top-level argument must be present
      let depth = 0, commas = 0, i = m.index + m[0].length;
      for (; i < s.length; i++) {
        const c = s[i];
        if ('([{'.includes(c)) depth++;
        else if (')]}'.includes(c)) { if (depth === 0) break; depth--; }
        else if (c === ',' && depth === 0) commas++;
      }
      assert.ok(commas >= 3, `${rel(f)}: postDoc call without provenance at offset ${m.index}`);
    }
  }
});

test('hasProvenance mirrors the MIND gate required fields', () => {
  const ok = { source_url: 'https://nvd.nist.gov/vuln/detail/CVE-2026-1', title: 'CVE-2026-1', publisher: 'NIST NVD' };
  assert.equal(hasProvenance([ok]), true);
  assert.equal(hasProvenance([ok, { ...ok, source_url: 'https://www.who.int/x' }]), true);
  assert.equal(hasProvenance(undefined), false);
  assert.equal(hasProvenance(null), false);
  assert.equal(hasProvenance([]), false);
  assert.equal(hasProvenance([{ ...ok, title: '  ' }]), false);
  assert.equal(hasProvenance([{ ...ok, publisher: '' }]), false);
  assert.equal(hasProvenance([{ ...ok, source_url: 'nvd.nist.gov/x' }]), false);
  assert.equal(hasProvenance([ok, { ...ok, publisher: '' }]), false, 'one bad source rejects the set, as MIND does');
});

test('analyst publishes dossiers to @ozzie and Discord only when ANALYST_PUBLISH_DOSSIERS=1', () => {
  // Dec 13 2026: published dossiers fed the next cycle's retrieval and re-asserted the same
  // unsupported sanctions/West Bank join every 30 minutes. Publishing is opt-in.
  const s = fs.readFileSync(path.join(SRC, 'app/api/ozzie/cron/analyst/route.ts'), 'utf8');
  assert.match(s, /const PUBLISH = process\.env\.ANALYST_PUBLISH_DOSSIERS === '1';/);
  const write = s.indexOf('writes.push(postDocResult(');
  const gate = s.lastIndexOf('if (!PUBLISH) held++;', write);
  assert.ok(write > 0 && gate > 0 && write - gate < 120, 'postDocResult must sit behind the PUBLISH gate');
  const discord = s.indexOf('broadcastDiscord(');
  const dGate = s.lastIndexOf('if (PUBLISH && signals.length)', discord);
  assert.ok(discord > 0 && dGate > 0 && discord - dGate < 400, 'Discord broadcast must sit behind the PUBLISH gate');
});

