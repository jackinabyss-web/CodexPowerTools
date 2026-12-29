import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpDir, rmrf, writeAt, appendAt, sessionLines, lineTc} from '../fixtures/helpers.mjs';
import {verifyReal, measureStableRefresh} from '../scripts/verify-real.mjs';

test('measureStableRefresh: fixed input passes on the first stable window', async () => {
  let saved = 'A', input = 'A', rev = 1;
  const stats = {zstDecompressions: 1, plainFullReads: 1};
  const r = await measureStableRefresh({
    fingerprintSaved: () => saved,
    fingerprintInputs: () => input,
    refresh: async () => {},
    getRevision: () => rev,
    getStats: () => stats,
    sleep: async () => {},
  });
  assert.equal(r.outcome, 'stable');
  assert.equal(r.inputStable, true);
  assert.equal(r.attempts, 1);
  assert.equal(r.revisionBefore, 1);
  assert.equal(r.revisionAfter, 1);
  assert.equal(r.noReads, true);
  assert.equal(r.revisionUnchanged, true);
  assert.deepEqual(r.history.map((h) => h.kind), ['test-window']);
});

test('measureStableRefresh: append between last index save and refresh resyncs baseline then passes', async () => {
  let saved = 'A', input = 'A', rev = 1;
  const stats = {zstDecompressions: 1, plainFullReads: 1};
  input = 'B'; // appended after first scan saved index
  const r = await measureStableRefresh({
    fingerprintSaved: () => saved,
    fingerprintInputs: () => input,
    refresh: async () => {
      if (input !== saved) { saved = input; rev++; stats.plainFullReads++; }
    },
    getRevision: () => rev,
    getStats: () => stats,
    sleep: async () => {},
  });
  assert.equal(r.outcome, 'stable');
  assert.equal(r.inputStable, true);
  assert.equal(r.attempts, 2);
  assert.deepEqual(r.history.map((h) => h.kind), ['resync-before', 'test-window']);
  assert.equal(r.revisionBefore, 2);
  assert.equal(r.revisionAfter, 2);
  assert.equal(r.noReads, true);
  assert.equal(r.revisionUnchanged, true);
});

test('measureStableRefresh: append during scan retries and does not false-fail', async () => {
  let saved = 'A', input = 'A', rev = 1;
  const stats = {zstDecompressions: 1, plainFullReads: 1};
  let calls = 0;
  const r = await measureStableRefresh({
    fingerprintSaved: () => saved,
    fingerprintInputs: () => input,
    refresh: async () => {
      calls++;
      if (calls === 1) { input = 'B'; saved = 'B'; rev++; stats.plainFullReads++; }
    },
    getRevision: () => rev,
    getStats: () => stats,
    sleep: async () => {},
  });
  assert.equal(r.outcome, 'stable');
  assert.equal(r.inputStable, true);
  assert.equal(r.attempts, 2);
  assert.equal(r.history[0].kind, 'test-window');
  assert.equal(r.history[0].inputMatchedDuringScan, false);
  assert.equal(r.history[1].kind, 'test-window');
  assert.equal(r.history[1].inputMatchedDuringScan, true);
  assert.equal(r.revisionBefore, 2);
  assert.equal(r.revisionAfter, 2);
});

test('measureStableRefresh: always-changing input is marked untested, not failed', async () => {
  let saved = 'A', input = 'A', rev = 1, n = 0;
  const stats = {zstDecompressions: 1, plainFullReads: 1};
  const r = await measureStableRefresh({
    fingerprintSaved: () => saved,
    fingerprintInputs: () => input,
    refresh: async () => { n++; input = `B${n}`; saved = input; rev++; },
    getRevision: () => rev,
    getStats: () => stats,
    maxAttempts: 3,
    sleep: async () => {},
  });
  assert.equal(r.outcome, 'untested');
  assert.equal(r.inputStable, false);
  assert.equal(r.attempts, 3);
});

test('measureStableRefresh: three equal fingerprints but rewritten index remains a failure', async () => {
  let saved = 'A', input = 'A', rev = 1;
  const stats = {zstDecompressions: 1, plainFullReads: 1};
  const r = await measureStableRefresh({
    fingerprintSaved: () => saved,
    fingerprintInputs: () => input,
    refresh: async () => { rev++; }, // same input yet rewrites index
    getRevision: () => rev,
    getStats: () => stats,
    sleep: async () => {},
  });
  assert.equal(r.inputStable, true);
  assert.equal(r.outcome, 'rewrite_failure');
  assert.equal(r.revisionUnchanged, false);

  let saved2 = 'A', input2 = 'A', rev2 = 1;
  const stats2 = {zstDecompressions: 1, plainFullReads: 1};
  const r2 = await measureStableRefresh({
    fingerprintSaved: () => saved2,
    fingerprintInputs: () => input2,
    refresh: async () => { stats2.zstDecompressions++; },
    getRevision: () => rev2,
    getStats: () => stats2,
    sleep: async () => {},
  });
  assert.equal(r2.inputStable, true);
  assert.equal(r2.outcome, 'rewrite_failure');
  assert.equal(r2.noReads, false);
});

function makeVerifyFixture(root){
  const codexHome = path.join(root, 'codex');
  const file = path.join(codexHome, 'sessions/2026/06/01/v.jsonl');
  writeAt(file, sessionLines({
    id: 'verify-synth', cwd: 'C:\\synth', model: 'gpt-5.5', tsBase: '2026-06-01T00:00:00.000Z',
    events: [{ts: '2026-06-01T00:00:01.000Z', tc: {cum: [1000, 0, 0, 100, 0, 1100], last: [1000, 0, 0, 100, 0, 1100]}}],
  }));
  return {codexHome, file};
}

test('verifyReal: fixed synthetic input reports stable window, revision unchanged and all checks pass', async () => {
  const root = tmpDir('pt-vr-fixed-');
  try {
    const {codexHome} = makeVerifyFixture(root);
    const report = await verifyReal({codexHome});
    assert.equal(report.checks.length, 10);
    assert.equal(report.checksPassed, true);
    assert.deepEqual(report.checksSkipped, []);
    assert.equal(report.performance.inputStableDuringSecondRefresh, true);
    assert.equal(report.performance.secondRefreshOutcome, 'stable');
    assert.equal(report.performance.secondRefreshAttempts, 1);
    assert.deepEqual(report.performance.stableRefreshHistory.map((h) => h.kind), ['test-window']);
    assert.equal(report.checks.every((c) => c.pass && !c.skipped), true);
  } finally { rmrf(root); }
});

test('verifyReal: append between first scan and refresh resyncs and passes on the next stable window', async () => {
  const root = tmpDir('pt-vr-append-');
  try {
    const {codexHome, file} = makeVerifyFixture(root);
    const report = await verifyReal({
      codexHome,
      hooks: {
        afterFirstScan: () => {
          appendAt(file, lineTc({
            ts: '2026-06-01T00:00:02.000Z',
            cum: [1600, 0, 0, 200, 0, 1800],
            last: [600, 0, 0, 100, 0, 700],
          }) + '\n');
        },
      },
    });
    assert.equal(report.checksPassed, true);
    assert.deepEqual(report.checksSkipped, []);
    assert.equal(report.performance.inputStableDuringSecondRefresh, true);
    assert.equal(report.performance.secondRefreshOutcome, 'stable');
    assert.ok(report.performance.secondRefreshAttempts >= 2);
    const kinds = report.performance.stableRefreshHistory.map((h) => h.kind);
    assert.equal(kinds[0], 'resync-before');
    assert.equal(kinds[kinds.length - 1], 'test-window');
    assert.equal(report.performance.revision, 2);
    assert.equal(report.coverage.events, 2);
    assert.equal(report.coverage.totals.tokens.total, 1800);
  } finally { rmrf(root); }
});

test('verifyReal: unable to obtain a stable window marks the no-change checks as skipped/untested', async () => {
  const root = tmpDir('pt-vr-untested-');
  try {
    const {codexHome, file} = makeVerifyFixture(root);
    const report = await verifyReal({
      codexHome,
      hooks: {
        maxAttempts: 1,
        waitMs: 0,
        sleep: async () => {},
        afterFirstScan: () => {
          appendAt(file, lineTc({
            ts: '2026-06-01T00:00:02.000Z',
            cum: [1600, 0, 0, 200, 0, 1800],
            last: [600, 0, 0, 100, 0, 700],
          }) + '\n');
        },
      },
    });
    assert.equal(report.performance.secondRefreshOutcome, 'untested');
    assert.equal(report.performance.inputStableDuringSecondRefresh, false);
    assert.equal(report.checksSkipped.length, 2);
    assert.equal(report.checks.filter((c) => c.skipped && !c.pass).length, 2);
    // untested is not a failure: other checks pass and skipped checks are surfaced separately
    assert.equal(report.checksPassed, true);
  } finally { rmrf(root); }
});