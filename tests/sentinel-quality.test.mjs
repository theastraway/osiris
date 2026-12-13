// Run: node --test tests/  (Node 22.18+ strips TS types on import)
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SELECT, lowSignalReason, isDuplicate, selectFires, wilsonLower, computeQuality, saturatedMetrics, planTuning, DEFAULT_TUNE } from '../src/lib/sentinel-quality.ts';

const f = (o) => ({ channel: 'conflict-escalation', severity: 'high', headline: 'Saudi Arabia preparing naval and ground offensive against Houthi forces', pattern: 'Graph links Saudi Arabia and Houthi forces in Yemen operations with naval build-up', entities: ['Saudi Arabia', 'Houthi'], confidence: 0.85, ...o });
const H = 3600_000;
const NOW = 1_800_000_000_000;

test('low-signal: negative and empty fires are suppressed (real Dec 12 headlines)', () => {
  for (const h of ['No disease outbreak or biothreat signals detected in latest intelligence', 'No pharmaceutical supply disruption or shortage signals detected', 'No grid-stress events detected in this snapshot', 'Forest fires in Angola, Russia, and Australia (late July 2026) pose no biothreat risk', 'No nuclear facility events reported in latest intelligence snapshot']) {
    assert.match(lowSignalReason(f({ headline: h })), /negative/, h);
  }
  assert.equal(lowSignalReason(f({})), '');
  assert.equal(lowSignalReason(f({ entities: [] })), 'no named entities');
  assert.equal(lowSignalReason(f({ pattern: 'n/a' })), 'empty pattern');
  // "Not" inside a real event must not trip it
  assert.equal(lowSignalReason(f({ headline: 'CISA warns patch does not fix CVE-2026-48027 bypass in Nx Console' })), '');
});

test('dedup: same CVE across channels is one event', () => {
  const a = f({ channel: 'cve-critical', headline: 'CVE-2026-48027 in Nx Console added to CISA KEV, actively exploited', entities: ['CVE-2026-48027', 'Nx Console', 'CISA'] });
  const b = f({ channel: 'supply-chain-compromise', headline: 'CVE-2026-48027 used to infiltrate CI/CD pipelines and developer ecosystems', entities: ['CVE-2026-48027'] });
  assert.equal(isDuplicate(a, b), true);
});

test('dedup: reworded same-channel story is a duplicate; different story is not', () => {
  const a = f({});
  const b = f({ headline: 'Saudi Arabia preparing combined naval and ground offensive against Houthis', entities: ['Saudi Arabia', 'Houthis'] });
  const c = f({ headline: 'Ukrainian Armed Forces counterattacks reported on 3 August 2026', entities: ['Ukrainian Armed Forces', 'Russia'] });
  assert.equal(isDuplicate(a, b), true);
  assert.equal(isDuplicate(a, c), false);
});

test('dedup: one shared generic entity across channels is NOT enough', () => {
  const a = f({ channel: 'grid-stress', headline: 'Texas ERCOT issues grid emergency as demand spikes', entities: ['ERCOT', 'Texas'] });
  const b = f({ channel: 'wildfire-spread', headline: 'Fast-moving wildfire forces evacuations near Austin', entities: ['Austin', 'Texas'] });
  assert.equal(isDuplicate(a, b), false);
});

test('selectFires: re-fire inside 72h window suppressed, escalation passes', () => {
  const hist = [{ ...f({ severity: 'high' }), at: NOW - 10 * H }];
  const same = f({ headline: 'Saudi Arabia preparing naval and ground offensive against Houthis', entities: ['Saudi Arabia', 'Houthis'] });
  let r = selectFires([same], hist, NOW);
  assert.equal(r.fires.length, 0); assert.equal(r.suppressed[0].status, 'duplicate');
  r = selectFires([{ ...same, severity: 'critical' }], hist, NOW);
  assert.equal(r.fires.length, 1);
  r = selectFires([same], [{ ...hist[0], at: NOW - 80 * H }], NOW);
  assert.equal(r.fires.length, 1, 'outside window fires again');
});

test('selectFires: escalation must beat the MOST severe prior copy (live bug Dec 12 20:11Z)', () => {
  const cve = (channel, severity, headline) => f({ channel, severity, headline, entities: ['CVE-2026-48027', 'Nx Console'] });
  const hist = [{ ...cve('drug-shortage', 'high', 'CVE-2026-48027 exploitation disrupts drug manufacturing'), at: NOW - 5 * H }];
  const r = selectFires([cve('cve-critical', 'critical', 'CVE-2026-48027 actively exploited in Nx Console'), cve('vendor-concentration', 'critical', 'Nx Console CVE-2026-48027 exploited against Kun Peng'), cve('nation-state-apt', 'critical', 'State-aligned actors exploiting CVE-2026-48027')], hist, NOW);
  assert.equal(r.fires.length, 1, 'one escalation, not three');
  const again = selectFires([cve('supply-chain-compromise', 'critical', 'CVE-2026-48027 enables supply chain compromise')], [...hist, { ...r.fires[0], at: NOW - H }], NOW);
  assert.equal(again.fires.length, 0);
});

test('selectFires: one fire per channel per sweep, highest severity wins', () => {
  const lo = f({ severity: 'medium', headline: 'Sudan RSF shelling of El Fasher intensifies sharply', entities: ['RSF', 'El Fasher'] });
  const hi = f({ severity: 'critical', headline: 'PLA live-fire drills encircle Taiwan, Japan scrambles jets', entities: ['PLA', 'Taiwan'] });
  const r = selectFires([lo, hi], [], NOW);
  assert.deepEqual(r.fires.map((x) => x.severity), ['critical']);
  assert.equal(r.suppressed[0].status, 'channel-cap');
});

test('selectFires: channel and network ceilings; critical bypasses', () => {
  const hist = Array.from({ length: 6 }, (_, i) => ({ ...f({ headline: `Distinct conflict event number ${i} zeta${i}`, entities: [`Place${i}xx`] }), at: NOW - i * H }));
  const cand = f({ headline: 'Armenia Azerbaijan border clash near Lachin corridor', entities: ['Armenia', 'Azerbaijan'] });
  assert.equal(selectFires([cand], hist, NOW).suppressed[0].status, 'ceiling');
  assert.equal(selectFires([{ ...cand, severity: 'critical' }], hist, NOW).fires.length, 1);
  const net = Array.from({ length: 60 }, (_, i) => ({ ...f({ channel: `ch${i}`, headline: `Unrelated event ${i} omega${i}`, entities: [`Thing${i}yy`] }), at: NOW - H }));
  assert.match(selectFires([f({ channel: 'grid-stress', headline: 'Spain grid blackout spreads', entities: ['Red Electrica'] })], net, NOW).suppressed[0].reason, /network ceiling/);
});

test('selectFires: ceilings ignore fires before ceilingSince (pre-fix noise), dedup still sees them', () => {
  const old = Array.from({ length: 80 }, (_, i) => ({ ...f({ channel: `ch${i}`, headline: `Old noise event ${i} kappa${i}`, entities: [`Old${i}zz`] }), at: NOW - 3 * H }));
  const fresh = f({ channel: 'cve-critical', severity: 'high', headline: 'Three CVSS 9.9 vulnerabilities published in Incus', entities: ['Incus'] });
  assert.match(selectFires([fresh], old, NOW).suppressed[0].reason, /network ceiling/);
  assert.equal(selectFires([fresh], old, NOW, { ...DEFAULT_SELECT, ceilingSince: NOW - 2 * H }).fires.length, 1);
  const dupOfOld = f({ channel: 'ch3', headline: 'Old noise event 3 kappa3', entities: ['Old3zz'] });
  assert.equal(selectFires([dupOfOld], old, NOW, { ...DEFAULT_SELECT, ceilingSince: NOW - 2 * H }).fires.length, 0);
});

test('wilson lower bound never saturates on small samples', () => {
  assert.ok(wilsonLower(20, 20) < 0.9);
  assert.ok(wilsonLower(20, 20) > 0.8);
  assert.equal(wilsonLower(0, 0), 0);
});

test('computeQuality: perfect plumbing + unproven precision is not 1.0; health separate', () => {
  const v = Array.from({ length: 10 }, (_, i) => ({ channel: 'x', severity: 'high', verdict: i < 6 ? 'tp' : 'fp' }));
  const q = computeQuality({ sweeps: 48, brokenSweeps: 0, emptySnaps: 0, llmCalls: 100, llmAnswered: 100, verdicts: v });
  assert.equal(q.pipeline_health, 1);
  assert.equal(q.precision, 0.6);
  assert.ok(q.measured_quality < 0.6 && q.measured_quality > 0.25);
  const broken = computeQuality({ sweeps: 40, brokenSweeps: 19, emptySnaps: 5, llmCalls: 100, llmAnswered: 50, verdicts: v });
  assert.ok(broken.pipeline_health < 0.5);
  assert.equal(computeQuality({ sweeps: 10, brokenSweeps: 0, emptySnaps: 0, llmCalls: 10, llmAnswered: 10, verdicts: [] }).measured_quality, 0);
});

test('saturation check flags metrics pinned at 1.0', () => {
  const p = (m) => ({ at: '', measured_quality: m, model_quality: 0.7, self_quality: m, precision: 0.6, fires: 1, fires_high_critical: 1, confirmed_high_critical: 1, fire_rate: 0.5, snapshot_ok_rate: 1, detection_ok_rate: 1 });
  const s = saturatedMetrics([p(1), p(1), p(1)]);
  assert.ok(s.includes('measured_quality') && s.includes('snapshot_ok_rate'));
  assert.ok(!s.includes('model_quality'));
  assert.deepEqual(saturatedMetrics([p(1), p(1)]), []);
});

const base = (o = {}) => ({ channels: ['conflict-escalation', 'cve-critical', 'grid-stress'], offsets: {}, stats: {}, firesByChannel: {}, verdicts: [], networkPrecision: 0.8, prevNetworkPrecision: 0.75, networkFires24: 10, modelProposals: [], healthy: true, ...o });

test('tuning: frozen when unhealthy, status says so (not a silent 0)', () => {
  const r = planTuning(base({ healthy: false, modelProposals: [{ channel: 'grid-stress', delta: -0.05, reason: 'x' }] }));
  assert.equal(r.status, 'frozen-unhealthy'); assert.equal(r.decisions.length, 0);
});

test('tuning: noisy channel is forced stricter past the old 0.15 cap (conflict-escalation 43/day)', () => {
  const r = planTuning(base({ offsets: { 'conflict-escalation': 0.15 }, firesByChannel: { 'conflict-escalation': 43 }, networkFires24: 181 }));
  const d = r.decisions.find((x) => x.channel === 'conflict-escalation');
  assert.equal(d.applied, true); assert.equal(r.offsets['conflict-escalation'], 0.2);
});

test('tuning guardrail: loosening rejected when precision falls, unknown, or volume high', () => {
  const loosen = [{ channel: 'grid-stress', delta: -0.05, reason: 'too quiet' }];
  let r = planTuning(base({ modelProposals: loosen, networkPrecision: 0.72, prevNetworkPrecision: 0.8 }));
  assert.match(r.decisions[0].rejected_reason, /precision falling/);
  r = planTuning(base({ modelProposals: loosen, networkPrecision: null }));
  assert.match(r.decisions[0].rejected_reason, /no graded precision/);
  r = planTuning(base({ modelProposals: loosen, networkFires24: 50 }));
  assert.match(r.decisions[0].rejected_reason, /volume/);
  r = planTuning(base({ modelProposals: loosen }));
  assert.equal(r.decisions[0].applied, true);
  assert.equal(r.status, 'applied');
});

test('tuning guardrail: no consecutive loosening of the same channel (no monotonic drift)', () => {
  const loosen = [{ channel: 'grid-stress', delta: -0.05, reason: 'too quiet' }];
  const first = planTuning(base({ modelProposals: loosen }));
  const second = planTuning(base({ modelProposals: loosen, offsets: first.offsets, stats: first.stats }));
  assert.match(second.decisions[0].rejected_reason, /consecutive/);
});

test('tuning: channel-adaptive tightening from low precision EMA', () => {
  const v = [0, 1, 2, 3].map((i) => ({ channel: 'cve-critical', severity: 'high', verdict: i === 0 ? 'tp' : 'fp' }));
  const r = planTuning(base({ verdicts: v }));
  const d = r.decisions.find((x) => x.channel === 'cve-critical');
  assert.equal(d.applied, true); assert.ok(d.delta > 0);
  assert.equal(r.stats['cve-critical'].precisionEma, 0.25);
});

test('tuning: nothing to do reports no-change-needed (distinguishable from not running)', () => {
  assert.equal(planTuning(base()).status, 'no-change-needed');
  assert.equal(DEFAULT_TUNE.maxOffset, 0.25);
});
