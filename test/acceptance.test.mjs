import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpDir, rmrf, writeAt, sessionLines, createService, priceTableFixture} from '../fixtures/helpers.mjs';
import {buildSummary} from '../src/query/aggregate.mjs';

// Recomputable acceptance table from the requirements (Section 5).
// Timezone Asia/Shanghai. Model A: $10 normal input, $2 cached input, $30 output per 1M; B unpriced.
// Row 1: 2026-05-31 Sun 23:59 local | 甲 | A | in 1000 (cached 600) | out 200 (reas 80) | total 1200 | $0.0112
// Row 2: 2026-06-01 Mon 00:00 local | 乙 | A | in 2000 (cached 500) | out 100 (reas 40) | total 2100 | $0.0190
// Row 3: 2026-06-01 Mon 12:00 local | 甲 | B | in 500  (cached 0)   | out 200 (reas 0)  | total 700  | unpriced

test('acceptance table: totals, coverage, cost, rankings and natural periods', async () => {
  const root = tmpDir('pt-accept-');
  const codexHome = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  try {
    const rows = [
      {file: 'sessions/2026/05/31/rollout-a.jsonl', id: 'sess-jia-1', project: 'C:\\work\\甲', model: 'A',
        ts: '2026-05-31T15:59:00.000Z', cum: [1000, 600, 0, 200, 80, 1200], last: [1000, 600, 0, 200, 80, 1200]},
      {file: 'sessions/2026/06/01/rollout-b.jsonl', id: 'sess-yi-1', project: 'C:\\work\\乙', model: 'A',
        ts: '2026-05-31T16:00:00.000Z', cum: [2000, 500, 0, 100, 40, 2100], last: [2000, 500, 0, 100, 40, 2100]},
      {file: 'sessions/2026/06/01/rollout-c.jsonl', id: 'sess-jia-2', project: 'C:\\work\\甲', model: 'B',
        ts: '2026-06-01T04:00:00.000Z', cum: [500, 0, 0, 200, 0, 700], last: [500, 0, 0, 200, 0, 700]},
    ];
    for (const r of rows) {
      writeAt(path.join(codexHome, r.file), sessionLines({
        id: r.id, cwd: r.project, model: r.model,
        tsBase: r.ts,
        events: [{ts: r.ts, tc: {cum: r.cum, last: r.last}}],
      }));
    }
    const acceptanceTable = priceTableFixture({version: 'acceptance', currency: 'USD', verifiedAt: '2026-06-01', sources: [], models: {A: {longContextThreshold: 100000, cacheWriteTreatment: 'unknown', short: {input: 10, cachedInput: 2, cacheWrite: null, output: 30}, long: null}}});
    const svc = createService(codexHome, dataDir, {now: () => Date.parse('2026-06-01T05:00:00.000Z'), priceTable: acceptanceTable});
    await svc.ensureFresh({checkUpdates: true, maxWaitMs: 5000});
    assert.equal(svc.getStatus().status, 'ready');
    const snap = svc.getSnapshot();
    assert.equal(snap.eventsCount, 3);
    assert.equal(snap.earliestDate, '2026-05-31');
    assert.equal(snap.latestDate, '2026-06-01');

    const ctx = {tz: 'Asia/Shanghai', today: '2026-06-01', now: Date.parse('2026-06-01T05:00:00.000Z')};
    const q = buildSummary(snap, {from: '2026-05-01', to: '2026-06-30', granularity: 'day', projectIds: [], modelIds: []}, ctx);

    // totals
    assert.equal(q.totals.tokens.total, 4000);
    assert.equal(q.totals.tokens.input, 3500);
    assert.equal(q.totals.tokens.cached, 1100);
    assert.equal(q.totals.tokens.cacheWrite, 0);
    assert.equal(q.totals.tokens.output, 500);
    assert.equal(q.totals.tokens.reasoning, 120);
    assert.equal(q.totals.tokens.unpricedTokens, 700);
    assert.equal(q.totals.pricedTokens, 3300);
    assert.deepEqual(q.totals.coverage, {num: 3300, den: 4000});
    assert.equal(q.totals.cost.picoUsd, '30200000000'); // $0.0302
    assert.equal(q.totals.cost.hasKnown, true);
    assert.equal(q.totals.cost.complete, false);

    // project / model rankings
    const proj = Object.fromEntries(q.rankings.projects.map((r) => [r.label, r.totals.tokens.total]));
    assert.deepEqual(proj, {'甲': 1900, '乙': 2100});
    const models = Object.fromEntries(q.rankings.models.map((r) => [r.label, r.totals.tokens.total]));
    assert.deepEqual(models, {A: 3300, B: 700});

    // natural periods for today = 2026-06-01 (Monday, first day of month)
    assert.equal(q.naturalPeriods.today.from, '2026-06-01');
    assert.equal(q.naturalPeriods.today.totals.tokens.total, 2800);
    assert.equal(q.naturalPeriods.today.totals.cost.picoUsd, '19000000000'); // $0.0190
    assert.equal(q.naturalPeriods.thisWeek.from, '2026-06-01'); // Monday
    assert.equal(q.naturalPeriods.thisWeek.totals.tokens.total, 2800);
    assert.equal(q.naturalPeriods.thisMonth.from, '2026-06-01');
    assert.equal(q.naturalPeriods.thisMonth.totals.tokens.total, 2800);
    assert.equal(q.naturalPeriods.thisMonth.totals.cost.picoUsd, '19000000000');

    // cross-dimension filter: project 甲 AND model A == row 1 only
    const projJia = q.filterOptions.projects.find((p) => p.label === '甲');
    const cross = buildSummary(snap, {from: '2026-05-01', to: '2026-06-30', granularity: 'day', projectIds: [projJia.id], modelIds: ['A']}, ctx);
    assert.equal(cross.totals.tokens.total, 1200);
    assert.equal(cross.totals.cost.picoUsd, '11200000000');
    assert.equal(cross.totals.cost.complete, true);

    // Beijing crossing: day granularity separates May 31 from Jun 1
    const d0531 = q.trend.find((b) => b.key === '2026-05-31');
    const d0601 = q.trend.find((b) => b.key === '2026-06-01');
    assert.equal(d0531.totals.tokens.total, 1200);
    assert.equal(d0601.totals.tokens.total, 2800);
    assert.equal(q.trend.length, 61);

    // week buckets clip partial periods and keep actual dates
    const qw = buildSummary(snap, {from: '2026-05-31', to: '2026-06-01', granularity: 'week', projectIds: [], modelIds: []}, ctx);
    assert.equal(qw.trend.length, 2);
    assert.equal(qw.trend[0].periodStart, '2026-05-25');
    assert.equal(qw.trend[0].actualStart, '2026-05-31');
    assert.equal(qw.trend[0].actualEnd, '2026-05-31');
    assert.equal(qw.trend[0].partialStart, true);
    assert.equal(qw.trend[0].partialEnd, false); // 05-31 is the natural Sunday end of that week
    assert.equal(qw.trend[0].totals.tokens.total, 1200);
    assert.equal(qw.trend[1].key, '2026-06-01');
    assert.equal(qw.trend[1].actualEnd, '2026-06-01');
    assert.equal(qw.trend[1].partialEnd, true);
    assert.equal(qw.trend[1].totals.tokens.total, 2800);

    // month bucket for June = 2800
    const qm = buildSummary(snap, {from: '2026-05-31', to: '2026-06-01', granularity: 'month', projectIds: [], modelIds: []}, ctx);
    assert.equal(qm.trend.length, 2);
    assert.equal(qm.trend[1].key, '2026-06');
    assert.equal(qm.trend[1].totals.tokens.total, 2800);
    assert.equal(qm.trend[1].partialEnd, true);
    assert.equal(qm.trend[0].totals.tokens.total, 1200);

    // totals consistency across granularities
    const sum = (arr) => arr.reduce((s, b) => s + b.totals.tokens.total, 0);
    assert.equal(sum(q.trend), 4000);
    assert.equal(sum(qw.trend), 4000);
    assert.equal(sum(qm.trend), 4000);
  } finally {
    rmrf(root);
  }
});

test('natural period cards follow project/model filter but ignore date range', async () => {
  const root = tmpDir('pt-accept2-');
  const codexHome = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  try {
    writeAt(path.join(codexHome, 'sessions/a.jsonl'), sessionLines({
      id: 's1', cwd: 'C:\\p\\alpha', model: 'A', tsBase: '2026-06-01T01:00:00.000Z',
      events: [{ts: '2026-06-01T01:00:00.000Z', tc: {cum: [100, 0, 0, 20, 0, 120], last: [100, 0, 0, 20, 0, 120]}}],
    }));
    writeAt(path.join(codexHome, 'sessions/b.jsonl'), sessionLines({
      id: 's2', cwd: 'C:\\p\\beta', model: 'B', tsBase: '2026-06-01T02:00:00.000Z',
      events: [{ts: '2026-06-01T02:00:00.000Z', tc: {cum: [300, 0, 0, 40, 0, 340], last: [300, 0, 0, 40, 0, 340]}}],
    }));
    const svc = createService(codexHome, dataDir);
    await svc.ensureFresh({checkUpdates: true, maxWaitMs: 5000});
    const snap = svc.getSnapshot();
    const ctx = {tz: 'Asia/Shanghai', today: '2026-06-01', now: Date.parse('2026-06-01T05:00:00.000Z')};
    const alpha = snap.projects.find((p) => p.label === 'alpha');
    // Range excludes today, yet natural periods still show today's filtered totals.
    const q = buildSummary(snap, {from: '2026-05-01', to: '2026-05-31', granularity: 'day', projectIds: [alpha.id], modelIds: []}, ctx);
    assert.equal(q.totals.tokens.total, 0);
    assert.equal(q.naturalPeriods.today.totals.tokens.total, 120);
    assert.equal(q.naturalPeriods.thisMonth.totals.tokens.total, 120);
    // Rankings follow the selected date range (empty here), while natural cards follow dimension filters only.
    assert.equal(q.rankings.projects.length, 0);
    const q2 = buildSummary(snap, {from: '2026-06-01', to: '2026-06-01', granularity: 'day', projectIds: [alpha.id], modelIds: []}, ctx);
    assert.equal(q2.rankings.projects.length, 1);
    assert.equal(q2.rankings.projects[0].label, 'alpha');
  } finally {
    rmrf(root);
  }
});