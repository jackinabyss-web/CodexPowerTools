import test from 'node:test';
import assert from 'node:assert/strict';
import {reduceTimeline} from '../src/parse/timeline.mjs';

let clock = 1000;
const T = () => (clock += 1000);
const u = (input, cached = 0, cw = 0, output = 0, reas = 0) => [input, cached, cw, output, reas, input + output];
const c = (ts, cum, last, model = 'A', cwd = 'C:\\p') => ['c', ts, 1, model, cwd, cum, last];
const files = (entries) => Object.fromEntries(entries.map(([p, threadId, obs]) => [p, {thread: {id: threadId}, obs}]));
const totalOf = (r) => r.events.reduce((s, e) => s + e.total, 0);
const anomaly = (r, type) => r.anomalies.find((a) => a.type === type);

test('duplicate cumulative snapshots 1200 -> 1200 -> 3300 counted once', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(1000, 600, 0, 200), u(1000, 600, 0, 200)),
    c(ts + 5000, u(1000, 600, 0, 200), u(1000, 600, 0, 200)),
    c(ts + 9000, u(2800, 1600, 0, 500), u(1800, 1000, 0, 300)),
  ]]]));
  assert.equal(totalOf(r), 3300);
  assert.equal(r.events.length, 2);
  assert.equal(anomaly(r, 'duplicateSnapshots').count, 1);
});

test('equal-sized different requests are both counted', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(500), u(500)),
    c(ts + 1000, u(1000), u(500)),
  ]]]));
  assert.equal(totalOf(r), 1000);
  assert.equal(r.events.length, 2);
});

test('cumulative rollback rebuilds baseline without negatives or re-adding history', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(5000), u(5000)),
    c(ts + 1000, u(3000), u(3000)),
    c(ts + 2000, u(4500), u(1500)),
  ]]]));
  assert.equal(totalOf(r), 9500);
  assert.deepEqual(r.events.map((e) => e.total), [5000, 3000, 1500]);
  assert.equal(anomaly(r, 'cumulativeRollback').count, 1);
  assert.ok(r.events.every((e) => e.total >= 0 && e.input >= 0 && e.output >= 0));
});

test('inherited first snapshot counts only trustworthy last_token_usage', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(100000), u(2000)),
    c(ts + 1000, u(102000), u(2000)),
  ]]]));
  assert.equal(totalOf(r), 4000);
  assert.deepEqual(r.events.map((e) => e.total), [2000, 2000]);
  assert.ok(r.events[0].flags.includes('inherited_baseline'));
  assert.equal(anomaly(r, 'inheritedBaseline').count, 1);
  assert.equal(anomaly(r, 'inheritedBaseline').tokens, 98000);
});

test('delta != last: only last is counted, remainder is unattributed (never one long request)', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(1000, 0, 0, 0), u(1000, 0, 0, 0)),
    c(ts + 1000, u(5000, 1000, 0, 1000), u(800, 600, 0, 200)),
  ]]]));
  assert.equal(totalOf(r), 2000); // 1000 + last(800 input + 200 output)
  assert.equal(r.events.length, 2);
  assert.ok(r.events[1].flags.includes('delta_mismatch'));
  // residual: input 5000-1000-? diff input = 4000, last input 800 -> 3200; diff output 1000, last 200 -> 800
  assert.equal(r.unattributed.total, 4000);
  assert.equal(r.unattributed.input, 3200);
  assert.equal(r.unattributed.output, 800);
  assert.equal(r.unattributed.count, 1);
  const a = anomaly(r, 'unattributedDelta');
  assert.equal(a.count, 1);
  assert.equal(a.tokens, 4000);
});

test('cumulative delta without last_token_usage is recorded as unattributed gap, not as a request', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(1000), u(1000)),
    c(ts + 1000, u(2500), null),
    c(ts + 2000, u(3000), u(500)),
  ]]]));
  assert.deepEqual(r.events.map((e) => e.total), [1000, 500]);
  assert.equal(totalOf(r), 1500);
  assert.equal(r.unattributed.total, 1500);
  assert.equal(anomaly(r, 'missingLastUsage').count, 1);
  assert.equal(anomaly(r, 'missingLastUsage').tokens, 1500);
});

test('first cumulative snapshot without last_token_usage is not guessed as one request', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(2000), null),
    c(ts + 1000, u(2500), u(500)),
  ]]]));
  assert.deepEqual(r.events.map((e) => e.total), [500]);
  assert.equal(r.unattributed.total, 2000);
  assert.equal(anomaly(r, 'missingLastUsage').tokens, 2000);
});

test('last-only observations are credited once and subtracted when cumulative recovers', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    ['c', ts, 1, 'A', 'C:\\p', null, u(400)],
    c(ts + 1000, u(1000), u(600)),
  ]]]));
  assert.deepEqual(r.events.map((e) => e.total), [400, 600]);
  assert.ok(r.events[0].flags.includes('last_only'));
  assert.equal(totalOf(r), 1000);
  assert.equal(anomaly(r, 'lastOnlyEvents').count, 1);

  const ts2 = T();
  const r2 = reduceTimeline(files([['b.jsonl', 't2', [
    ['c', ts2, 1, 'A', 'C:\\p', null, u(400)],
    c(ts2 + 1000, u(400), u(400)),
  ]]]));
  assert.equal(totalOf(r2), 400); // all already credited -> nothing new
  assert.equal(r2.events.length, 1);
});

test('last-only duplicates from copies are deduplicated', () => {
  const ts = T();
  const obs = [['c', ts, 1, 'A', 'C:\\p', null, u(400)]];
  const r = reduceTimeline(files([
    ['sessions/a.jsonl', 't1', obs],
    ['archived_sessions/a.jsonl.zst', 't1', obs],
  ]));
  assert.equal(totalOf(r), 400);
});

test('archive/compressed copy does not change totals; copy with new tail is kept', () => {
  const ts = T();
  const baseObs = [c(ts, u(500), u(500))];
  const r1 = reduceTimeline(files([
    ['sessions/a.jsonl', 't1', baseObs],
    ['archived_sessions/a.jsonl.zst', 't1', baseObs],
  ]));
  assert.equal(totalOf(r1), 500);
  assert.equal(r1.events.length, 1);

  const r2 = reduceTimeline(files([
    ['sessions/a.jsonl', 't1', baseObs],
    ['archived_sessions/a.jsonl.zst', 't1', [...baseObs, c(ts + 5000, u(900), u(400))]],
  ]));
  assert.equal(totalOf(r2), 900);
  assert.equal(r2.events.length, 2);
});

test('token_usage_record enriches response_id and model via usage-signature match', () => {
  const ts = T();
  const usage = u(1200, 600, 0, 200);
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    ['r', ts - 500, 'resp_abc', 'gpt-6.3-astra', 'C:\\p', usage],
    c(ts, u(1200, 600, 0, 200), usage, 'wrong-model'),
    // duplicate copy in archived file must not double count
  ], ], ['archived_sessions/a.jsonl.zst', 't1', [
    ['r', ts - 500, 'resp_abc', 'gpt-6.3-astra', 'C:\\p', usage],
    c(ts, u(1200, 600, 0, 200), usage, 'wrong-model'),
  ]]]));
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].model, 'gpt-6.3-astra');
  assert.equal(r.events[0].key, 'r:resp_abc');
});

test('identical events copied into another thread are deduplicated globally', () => {
  const ts = T();
  const obs = [c(ts, u(700, 0, 0, 100), u(700, 0, 0, 100))];
  const r = reduceTimeline(files([
    ['sessions/a.jsonl', 'parent-thread', obs],
    ['sessions/b.jsonl', 'fork-thread', obs],
  ]));
  assert.equal(totalOf(r), 800);
  assert.equal(anomaly(r, 'duplicateAcrossThreads').count, 1);
});

test('info=null observations counted as missingInfo without breaking', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    ['n', ts],
    c(ts + 100, u(100), u(100)),
  ]]]));
  assert.equal(totalOf(r), 100);
  assert.equal(anomaly(r, 'missingInfo').count, 1);
});

test('total_tokens inconsistency falls back to input+output', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    ['c', ts, 1, 'A', 'C:\\p', [100, 0, 0, 50, 0, 999], [100, 0, 0, 50, 0, 999]],
  ]]]));
  assert.equal(r.events[0].total, 150);
  assert.ok(r.events[0].flags.includes('total_fallback'));
});

// ---- regression: last-only recovery when a cumulative baseline already exists ----

const lastOnly = (ts, arr) => ['c', ts, 1, 'A', 'C:\\p', null, arr];

test('baseline + last-only + recovered cum equal to last-only credit is not counted twice', () => {
  // (1000,1000) -> (null,400) -> (1400,400) : expected total 1400, unattributed 0
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(1000), u(1000)),
    lastOnly(ts + 1000, u(400)),
    c(ts + 2000, u(1400), u(400)),
  ]]]));
  assert.equal(totalOf(r), 1400);
  assert.deepEqual(r.events.map((e) => e.total), [1000, 400]);
  assert.equal(r.unattributed.total, 0);
});

test('baseline + last-only + recovered cum with new last nets out pending without false unattributed', () => {
  // (1000,1000) -> (null,400) -> (2000,600) : expected total 2000, unattributed 0
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(1000), u(1000)),
    lastOnly(ts + 1000, u(400)),
    c(ts + 2000, u(2000), u(600)),
  ]]]));
  assert.equal(totalOf(r), 2000);
  assert.deepEqual(r.events.map((e) => e.total), [1000, 400, 600]);
  assert.equal(r.unattributed.total, 0);
  assert.equal(anomaly(r, 'unattributedDelta'), undefined);
});

test('baseline + multiple consecutive last-only observations net out on recovery', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(1000), u(1000)),
    lastOnly(ts + 1000, u(200)),
    lastOnly(ts + 2000, u(200)),
    c(ts + 3000, u(1800), u(400)),
  ]]]));
  assert.equal(totalOf(r), 1800);
  assert.deepEqual(r.events.map((e) => e.total), [1000, 200, 200, 400]);
  assert.equal(r.unattributed.total, 0);
  assert.equal(anomaly(r, 'lastOnlyEvents').count, 2);
});

test('baseline + last-only + recovery without last records remaining delta as unattributed', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(1000), u(1000)),
    lastOnly(ts + 1000, u(400)),
    c(ts + 2000, u(2000), null),
  ]]]));
  assert.deepEqual(r.events.map((e) => e.total), [1000, 400]);
  assert.equal(totalOf(r), 1400);
  assert.equal(r.unattributed.total, 600); // 1000 delta - 400 already credited
  assert.equal(anomaly(r, 'missingLastUsage').tokens, 600);
});

test('last-only recovery handles cached/reasoning/output components independently', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, [1000, 600, 0, 200, 80, 1200], [1000, 600, 0, 200, 80, 1200]),
    lastOnly(ts + 1000, [400, 100, 0, 100, 30, 500]),
    c(ts + 2000, [2200, 900, 0, 500, 150, 2700], [800, 200, 0, 200, 40, 1000]),
  ]]]));
  assert.equal(totalOf(r), 2700);
  assert.equal(r.events.length, 3);
  const rec = r.events[2];
  assert.deepEqual([rec.input, rec.cached, rec.output, rec.reasoning, rec.total], [800, 200, 200, 40, 1000]);
  assert.equal(r.unattributed.total, 0);
  // All events preserve their component totals
  assert.equal(r.events.reduce((s, e) => s + e.input, 0), 2200);
  assert.equal(r.events.reduce((s, e) => s + e.cached, 0), 900);
  assert.equal(r.events.reduce((s, e) => s + e.output, 0), 500);
});

test('last-only recovery crossing local days keeps totals and event timestamps', () => {
  const day1 = Date.parse('2026-05-31T15:00:00.000Z'); // 23:00 Beijing
  const day1b = Date.parse('2026-05-31T15:59:00.000Z'); // 23:59 Beijing
  const day2 = Date.parse('2026-05-31T16:01:00.000Z'); // next day 00:01 Beijing
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(day1, u(1000), u(1000)),
    lastOnly(day1b, u(400)),
    c(day2, u(1600), u(200)),
  ]]]));
  assert.equal(totalOf(r), 1600);
  assert.deepEqual(r.events.map((e) => e.ts), [day1, day1b, day2]);
  assert.equal(r.unattributed.total, 0);
});

test('partial overlap: only the uncovered remainder of last is counted once', () => {
  // baseline 1000 -> last-only 400 -> cum 1500 with last 500 => remaining 100
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(1000), u(1000)),
    lastOnly(ts + 1000, u(400)),
    c(ts + 2000, u(1500), u(500)),
  ]]]));
  assert.equal(totalOf(r), 1500);
  assert.deepEqual(r.events.map((e) => e.total), [1000, 400, 100]);
  assert.ok(r.events[2].flags.includes('last_only_partial_recovery'));
  assert.equal(r.unattributed.total, 0);
});

test('old cumulative snapshot duplicate does not discard pending last-only credits', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(1000), u(1000)),
    lastOnly(ts + 1000, u(400)),
    c(ts + 2000, u(1000), u(1000)), // stale duplicate snapshot before counter advances
    c(ts + 3000, u(1400), u(400)),
  ]]]));
  assert.equal(totalOf(r), 1400);
  assert.deepEqual(r.events.map((e) => e.total), [1000, 400]);
  assert.equal(anomaly(r, 'duplicateSnapshots').count, 1);
  assert.equal(r.unattributed.total, 0);
});

test('counter rollback with pending last-only credits rebuilds baseline and clears pending', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(1000), u(1000)),
    lastOnly(ts + 1000, u(400)),
    c(ts + 2000, u(500), u(500)), // rollback/reset
    c(ts + 3000, u(900), u(400)),
  ]]]));
  assert.deepEqual(r.events.map((e) => e.total), [1000, 400, 500, 400]);
  assert.equal(totalOf(r), 2300);
  assert.equal(anomaly(r, 'cumulativeRollback').count, 1);
  assert.equal(r.unattributed.total, 0);
});

test('pending last-only credits are batched-caught-up without double counting the remainder', () => {
  // (1000,1000) -> (null,400) -> (1200,200) -> (1400,200) : expected total 1400
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(1000), u(1000)),
    lastOnly(ts + 1000, u(400)),
    c(ts + 2000, u(1200), u(200)),
    c(ts + 3000, u(1400), u(200)),
  ]]]));
  assert.deepEqual(r.events.map((e) => e.total), [1000, 400]);
  assert.equal(totalOf(r), 1400);
  assert.equal(r.unattributed.total, 0);
  assert.equal(anomaly(r, 'snapshotConflict'), undefined);
});

test('multiple batched catch-ups consume pending incrementally', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(1000), u(1000)),
    lastOnly(ts + 1000, u(800)),
    c(ts + 2000, u(1200), u(200)),
    c(ts + 3000, u(1400), u(200)),
    c(ts + 4000, u(1600), u(200)),
    c(ts + 5000, u(1800), u(200)),
  ]]]));
  assert.deepEqual(r.events.map((e) => e.total), [1000, 800]);
  assert.equal(totalOf(r), 1800);
  assert.equal(r.unattributed.total, 0);
  assert.equal(anomaly(r, 'snapshotConflict'), undefined);
});

test('multi-component batched catch-up preserves the unconfirmed remaining components', () => {
  const ts = T();
  const base = [1000, 400, 0, 200, 50, 1200];
  const pend = [400, 100, 0, 100, 20, 500];
  const batch1 = [200, 50, 0, 50, 10, 250];
  const batch2 = [200, 50, 0, 50, 10, 250];
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, base, base),
    lastOnly(ts + 1000, pend),
    c(ts + 2000, [1200, 450, 0, 250, 60, 1450], batch1),
    c(ts + 3000, [1400, 500, 0, 300, 70, 1700], batch2),
  ]]]));
  assert.deepEqual(r.events.map((e) => e.total), [1200, 500]);
  assert.equal(totalOf(r), 1700);
  assert.equal(r.unattributed.total, 0);
  assert.equal(anomaly(r, 'snapshotConflict'), undefined);
  for (const e of r.events) {
    assert.ok(e.cached <= e.input);
    assert.ok(e.reasoning <= e.output);
  }
});

test('batched catch-up whose last exceeds the counter advance is flagged as catchupConflict and replaces nothing', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    c(ts, u(1000), u(1000)),
    lastOnly(ts + 1000, u(400)),
    c(ts + 2000, u(1200), u(300)), // advance 200, last claims 300, pending 400 covers advance
    c(ts + 3000, u(1400), u(200)), // remaining pending 200 fully confirms here
  ]]]));
  assert.deepEqual(r.events.map((e) => e.total), [1000, 400]);
  assert.equal(totalOf(r), 1400);
  const cc = anomaly(r, 'catchupConflict');
  assert.ok(cc);
  assert.equal(cc.count, 1);
  assert.equal(cc.tokens, 100);
});

test('cross-file reset with unique response_id counts the full file snapshot (29583 + 29603, not 29583 + 20)', () => {
  const ts = T();
  const r = reduceTimeline(files([
    ['sessions/a.jsonl', 't1', [c(ts, u(29583), u(29583))]],
    ['sessions/b.jsonl', 't1', [
      ['r', ts + 1995, 'resp_unique_b', 'A', 'C:\\p', u(29603)],
      c(ts + 2000, u(29603), u(29603)),
    ]],
  ]));
  assert.equal(totalOf(r), 29583 + 29603);
  assert.deepEqual(r.events.map((e) => e.total), [29583, 29603]);
  assert.equal(r.events[1].key, 'r:resp_unique_b');
  assert.equal(anomaly(r, 'last_only_partial_recovery'), undefined);
  assert.equal(anomaly(r, 'snapshotConflict'), undefined);
  assert.equal(anomaly(r, 'unverifiedRestart'), undefined);
  assert.ok(!r.events[1].flags.includes('last_only_partial_recovery'));
  assert.ok(r.events.every((e) => e.cached <= e.input && e.reasoning <= e.output));
});

test('cross-file reset without independent response_id is counted by file-local counter and disclosed as unverifiedRestart', () => {
  const ts = T();
  const r = reduceTimeline(files([
    ['sessions/a.jsonl', 't1', [c(ts, u(29583), u(29583))]],
    ['sessions/b.jsonl', 't1', [c(ts + 2000, u(29603), u(29603))]],
  ]));
  assert.equal(totalOf(r), 29583 + 29603);
  assert.deepEqual(r.events.map((e) => e.total), [29583, 29603]);
  assert.ok(r.events[1].flags.includes('restart_unverified'));
  const ua = anomaly(r, 'unverifiedRestart');
  assert.ok(ua);
  assert.equal(ua.count, 1);
  assert.equal(ua.tokens, 29603);
  assert.ok(!r.events[1].flags.includes('last_only_partial_recovery'));
});

test('same-thread files with fresh local counters count each file snapshot, not deltas across files', () => {
  const ts = T();
  const r = reduceTimeline(files([
    ['sessions/a.jsonl', 't1', [c(ts, u(24057), u(24057))]],
    ['sessions/b.jsonl', 't1', [c(ts + 1000, u(24817), u(24817))]],
    ['sessions/c.jsonl', 't1', [c(ts + 2000, u(25528), u(25528))]],
  ]));
  assert.equal(totalOf(r), 24057 + 24817 + 25528);
  assert.deepEqual(r.events.map((e) => e.total), [24057, 24817, 25528]);
  assert.equal(anomaly(r, 'last_only_partial_recovery'), undefined);
});

test('new file that exactly continues the previous cumulative counter is a clean continuation', () => {
  const ts = T();
  const r = reduceTimeline(files([
    ['sessions/a.jsonl', 't1', [c(ts, u(1000), u(1000))]],
    ['sessions/b.jsonl', 't1', [c(ts + 2000, u(1400), u(400))]],
  ]));
  assert.equal(totalOf(r), 1400);
  assert.deepEqual(r.events.map((e) => e.total), [1000, 400]);
  assert.equal(anomaly(r, 'inheritedBaseline'), undefined);
  assert.equal(anomaly(r, 'snapshotConflict'), undefined);
  assert.ok(!r.events[1].flags.includes('inherited_baseline'));
});

test('new file replaying the previous cumulative snapshot at its boundary is skipped as duplicate', () => {
  const ts = T();
  const r = reduceTimeline(files([
    ['sessions/a.jsonl', 't1', [c(ts, u(1000), u(1000)), c(ts + 1000, u(1300), u(300))]],
    ['sessions/b.jsonl', 't1', [
      c(ts + 2000, u(1300), u(300)), // same cum as previous baseline replayed at new timestamp
      c(ts + 3000, u(1700), u(400)),
    ]],
  ]));
  assert.deepEqual(r.events.map((e) => e.total), [1000, 300, 400]);
  assert.equal(totalOf(r), 1700);
  assert.equal(anomaly(r, 'duplicateSnapshots').count, 1);
});

test('fresh file with same cumulative total as previous file but unique response_id counts as a distinct request', () => {
  const ts = T();
  const r = reduceTimeline(files([
    ['sessions/a.jsonl', 't1', [
      ['r', ts - 5, 'resp_a', 'A', 'C:\\p', u(1000)],
      c(ts, u(1000), u(1000)),
    ]],
    ['sessions/b.jsonl', 't1', [
      ['r', ts + 1995, 'resp_b', 'A', 'C:\\p', u(1000)],
      c(ts + 2000, u(1000), u(1000)),
    ]],
  ]));
  assert.equal(totalOf(r), 2000);
  assert.deepEqual(r.events.map((e) => e.total), [1000, 1000]);
  assert.equal(r.events[0].key, 'r:resp_a');
  assert.equal(r.events[1].key, 'r:resp_b');
  assert.equal(anomaly(r, 'duplicateSnapshots'), undefined);
});

test('no-baseline batched catch-up keeps unconfirmed pending (reviewer sequences)', () => {
  const seq1 = reduceTimeline(files([['a.jsonl', 't1', [
    lastOnly(1000, u(200)), lastOnly(2000, u(200)),
    c(3000, u(200), u(200)), c(4000, u(400), u(200)),
  ]]]));
  assert.equal(totalOf(seq1), 400);
  assert.deepEqual(seq1.events.map((e) => e.total), [200, 200]);
  assert.equal(anomaly(seq1, 'snapshotConflict'), undefined);

  const seq2 = reduceTimeline(files([['a.jsonl', 't1', [
    lastOnly(1000, u(400)), c(2000, u(200), u(200)), c(3000, u(400), u(200)),
  ]]]));
  assert.equal(totalOf(seq2), 400);
  assert.deepEqual(seq2.events.map((e) => e.total), [400]);

  const seq3 = reduceTimeline(files([['a.jsonl', 't1', [
    lastOnly(1000, u(600)), c(2000, u(200), u(200)), c(3000, u(400), u(200)), c(4000, u(600), u(200)),
  ]]]));
  assert.equal(totalOf(seq3), 600);
  assert.deepEqual(seq3.events.map((e) => e.total), [600]);

  const seq4 = reduceTimeline(files([['a.jsonl', 't1', [
    c(1000, u(1000), u(1000)), lastOnly(2000, u(400)),
    c(3000, u(1200), u(200)), c(4000, u(1400), u(200)),
  ]]]));
  assert.equal(totalOf(seq4), 1400);
});

test('no-baseline full catch-up and multi-component batched catch-up preserve pending correctly', () => {
  const full = reduceTimeline(files([['a.jsonl', 't1', [
    lastOnly(1000, u(400)), c(2000, u(400), u(400)),
  ]]]));
  assert.equal(totalOf(full), 400);
  assert.deepEqual(full.events.map((e) => e.total), [400]);
  assert.equal(anomaly(full, 'snapshotConflict'), undefined);

  const unit = [200, 50, 0, 50, 10, 250];
  const multi = reduceTimeline(files([['a.jsonl', 't1', [
    lastOnly(1000, unit), lastOnly(2000, unit),
    c(3000, [200, 50, 0, 50, 10, 250], unit),
    c(4000, [400, 100, 0, 100, 20, 500], unit),
  ]]]));
  assert.equal(totalOf(multi), 500);
  assert.deepEqual(multi.events.map((e) => e.total), [250, 250]);
  assert.equal(multi.unattributed.total, 0);
  assert.equal(anomaly(multi, 'catchupConflict'), undefined);
  assert.ok(multi.events.every((e) => e.cached <= e.input && e.reasoning <= e.output));
});

test('no-baseline catch-up followed by a new request with independent response_id counts the new request once', () => {
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    lastOnly(1000, u(200)), lastOnly(2000, u(200)),
    c(3000, u(400), u(200)),
    ['r', 3995, 'resp_new', 'A', 'C:\\p', u(150)],
    c(4000, u(550), u(150)),
  ]]]));
  assert.equal(totalOf(r), 550);
  assert.deepEqual(r.events.map((e) => e.total), [200, 200, 150]);
  assert.equal(r.events[2].key, 'r:resp_new');
  assert.equal(anomaly(r, 'snapshotConflict'), undefined);
  assert.equal(anomaly(r, 'catchupConflict'), undefined);
});

test('no-baseline catch-up conflict is disclosed and never re-counts confirmed amounts', () => {
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    lastOnly(1000, u(400)),
    c(2000, u(200), u(300)), // counter advance 200, last claims 300, pending 400 covers advance
    c(3000, u(400), u(200)), // remaining pending 200 confirmed fully here
  ]]]));
  assert.equal(totalOf(r), 400);
  assert.deepEqual(r.events.map((e) => e.total), [400]);
  assert.equal(anomaly(r, 'catchupConflict').count, 1);
  assert.equal(anomaly(r, 'catchupConflict').tokens, 100);
  assert.equal(anomaly(r, 'snapshotConflict'), undefined);
});

test('impossible component combinations (cached > input or reasoning > output) are never emitted', () => {
  const ts = T();
  const r = reduceTimeline(files([['a.jsonl', 't1', [
    ['c', ts, 1, 'A', 'C:\\p', [100, 200, 0, 10, 20, 110], [100, 200, 0, 10, 20, 110]],
  ]]]));
  assert.equal(r.events.length, 0);
  assert.equal(anomaly(r, 'componentConflict').count, 1);
  assert.equal(r.unattributed.total, 110);
});