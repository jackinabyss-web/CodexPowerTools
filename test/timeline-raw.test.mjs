import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {tmpDir, rmrf, writeAt, sessionLines, createService} from '../fixtures/helpers.mjs';
import {buildSummary} from '../src/query/aggregate.mjs';

const TZ = 'Asia/Shanghai';

async function scan(codexHome, dataDir){
  const svc = createService(codexHome, dataDir, {now: Date.parse('2026-06-01T05:00:00.000Z'), tz: TZ});
  await svc.ensureFresh({checkUpdates: true, maxWaitMs: 10000});
  if (svc.inflight) await svc.inflight;
  return svc;
}

function summaryOf(svc){
  return buildSummary(svc.getSnapshot(), {
    from: '2026-06-01', to: '2026-06-01', granularity: 'day', projectIds: [], modelIds: [],
  }, {tz: TZ, today: '2026-06-01', now: Date.parse('2026-06-01T05:00:00.000Z')});
}

test('raw JSONL: no-baseline batched catch-up yields expected total tokens and USD amount', async () => {
  const root = tmpDir('pt-raw-tl1-');
  try {
    const codexHome = path.join(root, 'codex');
    const dataDir = path.join(root, 'data');
    writeAt(path.join(codexHome, 'sessions/2026/06/01/a.jsonl'), sessionLines({
      id: 'raw-1', cwd: 'C:\\p', model: 'A', tsBase: '2026-06-01T00:00:00.000Z',
      events: [
        {ts: '2026-06-01T00:00:01.000Z', tc: {cum: null, last: [200, 0, 0, 0, 0, 200]}},
        {ts: '2026-06-01T00:00:02.000Z', tc: {cum: null, last: [200, 0, 0, 0, 0, 200]}},
        {ts: '2026-06-01T00:00:03.000Z', tc: {cum: [200, 0, 0, 0, 0, 200], last: [200, 0, 0, 0, 0, 200]}},
        {ts: '2026-06-01T00:00:04.000Z', tc: {cum: [400, 0, 0, 0, 0, 400], last: [200, 0, 0, 0, 0, 200]}},
      ],
    }));
    const svc = await scan(codexHome, dataDir);
    const snap = svc.getSnapshot();
    assert.deepEqual(snap.events.map((e) => e.total), [200, 200]);
    assert.equal(snap.events.reduce((s, e) => s + e.total, 0), 400);
    assert.equal(snap.anomalies.find((a) => a.type === 'snapshotConflict'), undefined);
    const sum = summaryOf(svc);
    assert.equal(sum.totals.tokens.total, 400);
    assert.equal(sum.totals.events, 2);
    assert.equal(sum.totals.pricedTokens, 400);
    // fixture model A short input $10/M, output $30/M; two 200-input requests => $0.004
    assert.equal(sum.totals.cost.picoUsd, '4000000000');
  } finally { rmrf(root); }
});

test('raw JSONL: multi-component no-baseline partial catch-up plus a new response_id request yields exact tokens and USD', async () => {
  const root = tmpDir('pt-raw-tl2-');
  try {
    const codexHome = path.join(root, 'codex');
    const dataDir = path.join(root, 'data');
    const part = [200, 50, 0, 50, 10, 250];
    const newReq = [220, 60, 0, 60, 12, 280];
    writeAt(path.join(codexHome, 'sessions/2026/06/01/b.jsonl'), sessionLines({
      id: 'raw-2', cwd: 'C:\\p', model: 'A', tsBase: '2026-06-01T00:00:00.000Z',
      events: [
        {ts: '2026-06-01T00:00:01.000Z', tc: {cum: null, last: part}},
        {ts: '2026-06-01T00:00:02.000Z', tc: {cum: null, last: part}},
        {ts: '2026-06-01T00:00:03.000Z', tc: {cum: [200, 50, 0, 50, 10, 250], last: part}},
        {ts: '2026-06-01T00:00:04.000Z', tc: {cum: [400, 100, 0, 100, 20, 500], last: part}},
        {
          ts: '2026-06-01T00:00:05.000Z',
          tc: {cum: [620, 160, 0, 160, 32, 780], last: newReq},
          tur: {responseId: 'resp_new', model: 'A', usageArr: newReq},
        },
      ],
    }));
    const svc = await scan(codexHome, dataDir);
    const snap = svc.getSnapshot();
    assert.equal(snap.events.length, 3);
    assert.deepEqual(snap.events.map((e) => e.total), [250, 250, 280]);
    assert.equal(snap.events[2].key, 'r:resp_new');
    assert.ok(snap.events.every((e) => e.cached <= e.input && e.reasoning <= e.output));
    const sum = summaryOf(svc);
    assert.equal(sum.totals.tokens.total, 780);
    assert.equal(sum.totals.events, 3);
    assert.equal(sum.totals.pricedTokens, 780);
    // two part requests: (200-50)*10 + 50*2 + 50*30 = 3100 => 2*3.1e9
    // new request: (220-60)*10 + 60*2 + 60*30 = 3520 => 3.52e9
    // total = 9720000000 picoUSD ($0.00972)
    assert.equal(sum.totals.cost.picoUsd, '9720000000');
    const anomalies = Object.fromEntries(snap.anomalies.map((a) => [a.type, a.count]));
    assert.equal(anomalies.lastOnlyEvents, 2);
    assert.equal(anomalies.catchupConflict || 0, 0);
    assert.equal(anomalies.snapshotConflict || 0, 0);
  } finally { rmrf(root); }
});