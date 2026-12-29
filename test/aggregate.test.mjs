import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpDir, rmrf, writeAt, sessionLines, createService, priceTableFixture} from '../fixtures/helpers.mjs';
import {buildSummary} from '../src/query/aggregate.mjs';
import {localMidnightMs, addDaysKey, weekStartKey, monthEndKey, buildBuckets} from '../src/query/time.mjs';

const CTX = {tz: 'Asia/Shanghai', today: '2026-06-15', now: Date.parse('2026-06-15T05:00:00.000Z')};
const bigTable = priceTableFixture({
  version: 'agg', currency: 'USD', verifiedAt: '2026-06-01', sources: [],
  models: {
    A: {longContextThreshold: 100000, cacheWriteTreatment: 'unknown', short: {input: 10, cachedInput: 2, cacheWrite: null, output: 30}, long: null},
    B: {longContextThreshold: 100000, cacheWriteTreatment: 'unknown', short: {input: 5, cachedInput: 1, cacheWrite: null, output: 15}, long: null},
  },
});

test('rankings truncate to top 8 + 其他 and keep totals complete', async () => {
  const root = tmpDir('pt-agg1-');
  const codexHome = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  try {
    for (let i = 0; i < 11; i++) {
      const tokens = 100 + i * 10;
      writeAt(path.join(codexHome, `sessions/p${String(i).padStart(2, '0')}.jsonl`), sessionLines({
        id: `s-${i}`, cwd: `C:\\work\\project-${String(i).padStart(2, '0')}`, model: i % 2 ? 'A' : 'B',
        tsBase: '2026-06-10T02:00:00.000Z',
        events: [{ts: '2026-06-10T02:00:00.000Z', tc: {cum: [tokens, 0, 0, 0, 0, tokens], last: [tokens, 0, 0, 0, 0, tokens]}}],
      }));
    }
    const svc = createService(codexHome, dataDir, {priceTable: bigTable, now: CTX.now});
    await svc.ensureFresh({checkUpdates: true, maxWaitMs: 5000});
    const q = buildSummary(svc.getSnapshot(), {from: '2026-06-01', to: '2026-06-15', granularity: 'day', projectIds: [], modelIds: []}, CTX);
    assert.equal(q.rankings.projects.length, 9);
    const other = q.rankings.projects[8];
    assert.equal(other.isOther, true);
    assert.equal(other.label, '其他');
    assert.equal(other.otherCount, 3);
    assert.equal(other.totals.tokens.total, 100 + 110 + 120);
    const sumRows = q.rankings.projects.reduce((s, r) => s + r.totals.tokens.total, 0);
    assert.equal(sumRows, q.totals.tokens.total);
    const sumCost = q.rankings.projects.reduce((s, r) => s + BigInt(r.totals.cost.picoUsd), 0n);
    assert.equal(sumCost, BigInt(q.totals.cost.picoUsd));
    assert.equal(q.rankings.models.length, 2);
  } finally { rmrf(root); }
});

test('project attribution: case-insensitive merge, shortest unique labels, roots, cwd switch', async () => {
  const root = tmpDir('pt-agg2-');
  const codexHome = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  try {
    // Same project with different casing / trailing slash -> one project
    writeAt(path.join(codexHome, 'sessions/a1.jsonl'), sessionLines({
      id: 's-a1', cwd: 'C:\\Work\\Alpha\\', model: 'A', tsBase: '2026-06-10T01:00:00.000Z',
      events: [{ts: '2026-06-10T01:00:00.000Z', tc: {cum: [100, 0, 0, 0, 0, 100], last: [100, 0, 0, 0, 0, 100]}}],
    }));
    writeAt(path.join(codexHome, 'sessions/a2.jsonl'), sessionLines({
      id: 's-a2', cwd: 'c:\\work\\alpha', model: 'A', tsBase: '2026-06-10T02:00:00.000Z',
      events: [{ts: '2026-06-10T02:00:00.000Z', tc: {cum: [200, 0, 0, 0, 0, 200], last: [200, 0, 0, 0, 0, 200]}}],
    }));
    // Two projects with same leaf under different parents -> distinguishable labels
    writeAt(path.join(codexHome, 'sessions/b1.jsonl'), sessionLines({
      id: 's-b1', cwd: 'C:\\team-a\\app', model: 'A', tsBase: '2026-06-10T03:00:00.000Z',
      events: [{ts: '2026-06-10T03:00:00.000Z', tc: {cum: [300, 0, 0, 0, 0, 300], last: [300, 0, 0, 0, 0, 300]}}],
    }));
    writeAt(path.join(codexHome, 'sessions/b2.jsonl'), sessionLines({
      id: 's-b2', cwd: 'C:\\team-b\\app', model: 'A', tsBase: '2026-06-10T04:00:00.000Z',
      events: [{ts: '2026-06-10T04:00:00.000Z', tc: {cum: [400, 0, 0, 0, 0, 400], last: [400, 0, 0, 0, 0, 400]}}],
    }));
    // Workspace root matching + cwd change mid-session (turn_context cwd)
    writeAt(path.join(codexHome, 'sessions/c1.jsonl'), sessionLines({
      id: 's-c1', cwd: 'C:\\Monorepo', model: 'A', roots: ['C:\\Monorepo'], tsBase: '2026-06-10T05:00:00.000Z',
      events: [
        {ts: '2026-06-10T05:00:00.000Z', turn: {ts: '2026-06-10T05:00:00.000Z', model: 'A', cwd: 'C:\\Monorepo\\packages\\web'},
         tc: {cum: [500, 0, 0, 0, 0, 500], last: [500, 0, 0, 0, 0, 500]}},
        {ts: '2026-06-10T06:00:00.000Z', turn: {ts: '2026-06-10T06:00:00.000Z', model: 'A', cwd: 'C:\\Monorepo\\packages\\api'},
         tc: {cum: [900, 0, 0, 0, 0, 900], last: [400, 0, 0, 0, 0, 400]}},
      ],
    }));
    const svc = createService(codexHome, dataDir, {priceTable: bigTable, now: CTX.now});
    await svc.ensureFresh({checkUpdates: true, maxWaitMs: 5000});
    const snap = svc.getSnapshot();
    const labels = snap.projects.map((p) => p.label).sort();
    assert.ok(labels.includes('alpha'));
    assert.ok(labels.includes('team-a/app'));
    assert.ok(labels.includes('team-b/app'));
    assert.ok(labels.includes('monorepo'));
    const q = buildSummary(snap, {from: '2026-06-01', to: '2026-06-15', granularity: 'day', projectIds: [], modelIds: []}, CTX);
    const byLabel = Object.fromEntries(q.rankings.projects.map((r) => [r.label, r.totals.tokens.total]));
    assert.equal(byLabel.alpha, 300); // 100 + 200 merged
    assert.equal(byLabel.monorepo, 900); // both packages under workspace root
    assert.equal(q.totals.tokens.total, 300 + 300 + 400 + 900);
  } finally { rmrf(root); }
});

test('project aliases override display labels', async () => {
  const root = tmpDir('pt-agg3-');
  const codexHome = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  try {
    writeAt(path.join(codexHome, 'sessions/a.jsonl'), sessionLines({
      id: 's-a', cwd: 'C:\\work\\alpha', model: 'A', tsBase: '2026-06-10T01:00:00.000Z',
      events: [{ts: '2026-06-10T01:00:00.000Z', tc: {cum: [100, 0, 0, 0, 0, 100], last: [100, 0, 0, 0, 0, 100]}}],
    }));
    writeAt(path.join(dataDir, 'aliases.json'), JSON.stringify({projects: {'c:\\work\\alpha': '报销系统'}}));
    const svc = createService(codexHome, dataDir, {priceTable: bigTable, now: CTX.now});
    await svc.ensureFresh({checkUpdates: true, maxWaitMs: 5000});
    const q = buildSummary(svc.getSnapshot(), {from: '2026-06-01', to: '2026-06-15', granularity: 'day', projectIds: [], modelIds: []}, CTX);
    assert.equal(q.rankings.projects[0].label, '报销系统');
    assert.equal(q.filterOptions.projects[0].label, '报销系统');
  } finally { rmrf(root); }
});

test('unknown model and missing cwd fall back to 未知模型 / 未关联项目', async () => {
  const root = tmpDir('pt-agg4-');
  const codexHome = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  try {
    const lines = [
      JSON.stringify({timestamp: '2026-06-10T00:00:00.000Z', type: 'session_meta', payload: {id: 's-u', session_id: 's-u', timestamp: '2026-06-10T00:00:00.000Z', thread_source: 'user', source: 'vscode'}}),
      JSON.stringify({timestamp: '2026-06-10T00:00:01.000Z', ordinal: 1, type: 'event_msg', payload: {type: 'token_count', info: {total_token_usage: {input_tokens: 100, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 50, reasoning_output_tokens: 0, total_tokens: 150}, last_token_usage: {input_tokens: 100, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 50, reasoning_output_tokens: 0, total_tokens: 150}}}}),
    ];
    writeAt(path.join(codexHome, 'sessions/u.jsonl'), lines.join('\n') + '\n');
    const svc = createService(codexHome, dataDir, {priceTable: bigTable, now: CTX.now});
    await svc.ensureFresh({checkUpdates: true, maxWaitMs: 5000});
    const snap = svc.getSnapshot();
    assert.equal(snap.events[0].modelId, '__unknown__');
    assert.equal(snap.events[0].projectId, '__unlinked__');
    assert.equal(snap.events[0].priced, false);
    assert.equal(snap.events[0].priceReason, 'unknown_model');
    const q = buildSummary(snap, {from: '2026-06-01', to: '2026-06-15', granularity: 'day', projectIds: [], modelIds: []}, CTX);
    assert.equal(q.rankings.projects[0].label, '未关联项目');
    assert.equal(q.rankings.models[0].label, '未知模型');
    assert.equal(q.totals.cost.hasKnown, false);
    assert.equal(q.totals.coverage.num, 0);
    assert.equal(q.coverage.unpricedModels[0].label, '未知模型');
  } finally { rmrf(root); }
});

test('consistency: day/week/month sums, project/model sums and cost all agree', async () => {
  const root = tmpDir('pt-agg5-');
  const codexHome = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  try {
    const defs = [
      {id: 'k1', cwd: 'C:\\p\\one', model: 'A', ts: '2026-05-31T15:30:00.000Z', arr: [1000, 600, 0, 200, 80, 1200]},
      {id: 'k2', cwd: 'C:\\p\\two', model: 'B', ts: '2026-05-31T16:30:00.000Z', arr: [500, 0, 0, 200, 0, 700]},
      {id: 'k3', cwd: 'C:\\p\\one', model: 'A', ts: '2026-06-01T03:00:00.000Z', arr: [2000, 1500, 0, 300, 50, 2300]},
      {id: 'k4', cwd: 'C:\\p\\three', model: 'ZZZ', ts: '2026-06-07T10:00:00.000Z', arr: [800, 0, 0, 100, 0, 900]},
      {id: 'k5', cwd: 'C:\\p\\one', model: 'B', ts: '2026-06-08T10:00:00.000Z', arr: [300, 100, 0, 50, 0, 350]},
      {id: 'k6', cwd: 'C:\\p\\two', model: 'A', ts: '2026-06-30T15:59:00.000Z', arr: [400, 200, 0, 100, 10, 500]},
    ];
    for (const d of defs) {
      writeAt(path.join(codexHome, `sessions/${d.id}.jsonl`), sessionLines({
        id: d.id, cwd: d.cwd, model: d.model, tsBase: d.ts, events: [{ts: d.ts, tc: {cum: d.arr, last: d.arr}}],
      }));
    }
    const svc = createService(codexHome, dataDir, {priceTable: bigTable, now: CTX.now});
    await svc.ensureFresh({checkUpdates: true, maxWaitMs: 5000});
    const snap = svc.getSnapshot();
    const base = {from: '2026-05-25', to: '2026-07-05', projectIds: [], modelIds: []};
    const day = buildSummary(snap, {...base, granularity: 'day'}, CTX);
    for (const g of ['day', 'week', 'month']) {
      const q = g === 'day' ? day : buildSummary(snap, {...base, granularity: g}, CTX);
      assert.equal(q.trend.reduce((s, b) => s + b.totals.tokens.total, 0), q.totals.tokens.total, `${g} token sum`);
      assert.equal(q.trend.reduce((s, b) => s + BigInt(b.totals.cost.picoUsd), 0n), BigInt(q.totals.cost.picoUsd), `${g} cost sum`);
      assert.equal(q.trend.reduce((s, b) => s + b.totals.pricedTokens, 0), q.totals.pricedTokens, `${g} priced sum`);
      assert.equal(q.trend.reduce((s, b) => s + b.totals.tokens.unpricedTokens, 0), q.totals.tokens.unpricedTokens, `${g} unpriced sum`);
      assert.equal(q.trend.reduce((s, b) => s + b.totals.events, 0), q.totals.events, `${g} event count`);
    }
    for (const dim of ['projects', 'models']) {
      const rows = day.rankings[dim];
      assert.equal(rows.reduce((s, r) => s + r.totals.tokens.total, 0), day.totals.tokens.total, `${dim} tokens`);
      assert.equal(rows.reduce((s, r) => s + r.totals.pricedTokens, 0), day.totals.pricedTokens, `${dim} priced`);
      assert.equal(rows.reduce((s, r) => s + r.totals.tokens.unpricedTokens, 0), day.totals.tokens.unpricedTokens, `${dim} unpriced`);
      assert.equal(rows.reduce((s, r) => s + BigInt(r.totals.cost.picoUsd), 0n), BigInt(day.totals.cost.picoUsd), `${dim} cost`);
      assert.equal(rows.reduce((s, r) => s + r.totals.events, 0), day.totals.events, `${dim} events`);
    }
    assert.equal(day.totals.tokens.total, 1200 + 700 + 2300 + 900 + 350 + 500);
    // filter union within dimension & intersection across dimensions
    const projOne = day.filterOptions.projects.find((p) => p.label === 'one').id;
    const projTwo = day.filterOptions.projects.find((p) => p.label === 'two').id;
    const union = buildSummary(snap, {...base, granularity: 'day', projectIds: [projOne, projTwo], modelIds: []}, CTX);
    assert.equal(union.totals.tokens.total, 1200 + 2300 + 350 + 700 + 500); // 1200+2300+350 (one) + 700+500 (two)
    const inter = buildSummary(snap, {...base, granularity: 'day', projectIds: [projOne, projTwo], modelIds: ['A']}, CTX);
    assert.equal(inter.totals.tokens.total, 1200 + 2300 + 500);
    // empty range serialization
    const empty = buildSummary(snap, {from: '2024-01-01', to: '2024-01-02', granularity: 'day', projectIds: [], modelIds: []}, CTX);
    assert.equal(empty.totals.tokens.total, 0);
    assert.equal(empty.totals.coverage, null);
    assert.equal(empty.totals.cost.hasKnown, false);
    assert.equal(empty.totals.cost.complete, false);
    assert.equal(empty.trend.length, 2);
    assert.deepEqual(empty.rankings.projects, []);
  } finally { rmrf(root); }
});

test('time helpers: Beijing boundaries, Monday weeks, month ends and DST-safe midnights', () => {
  assert.equal(localMidnightMs('2026-06-01', 'Asia/Shanghai'), Date.parse('2026-05-31T16:00:00.000Z'));
  assert.equal(addDaysKey('2026-05-31', 1), '2026-06-01');
  assert.equal(addDaysKey('2026-12-31', 1), '2027-01-01');
  assert.equal(weekStartKey('2026-05-31'), '2026-05-25'); // Sunday -> previous Monday
  assert.equal(weekStartKey('2026-06-01'), '2026-06-01'); // Monday
  assert.equal(monthEndKey('2026-02-01'), '2026-02-28');
  assert.equal(monthEndKey('2024-02-01'), '2024-02-29');
  assert.equal(monthEndKey('2026-12-01'), '2026-12-31');
  const b = buildBuckets('2026-05-31', '2026-06-02', 'day', 'Asia/Shanghai');
  assert.equal(b.length, 3);
  assert.equal(b[0].startMs, Date.parse('2026-05-30T16:00:00.000Z'));
  assert.equal(b[0].endMs, Date.parse('2026-05-31T16:00:00.000Z'));
  const m = buildBuckets('2026-05-15', '2026-07-03', 'month', 'Asia/Shanghai');
  assert.deepEqual(m.map((x) => x.key), ['2026-05', '2026-06', '2026-07']);
  assert.equal(m[0].partialStart, true);
  assert.equal(m[0].partialEnd, false);
  assert.equal(m[1].partialStart, false);
  assert.equal(m[1].partialEnd, false);
  assert.equal(m[2].partialStart, false);
  assert.equal(m[2].partialEnd, true);
  // DST spring forward (2026-03-08) and fall back (2026-11-01) in America/New_York
  const spring = localMidnightMs('2026-03-09', 'America/New_York') - localMidnightMs('2026-03-08', 'America/New_York');
  assert.equal(spring, 23 * 3600 * 1000);
  const fall = localMidnightMs('2026-11-02', 'America/New_York') - localMidnightMs('2026-11-01', 'America/New_York');
  assert.equal(fall, 25 * 3600 * 1000);
});