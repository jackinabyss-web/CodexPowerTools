import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {IndexService} from '../src/index/service.mjs';
import {createSampleCodexHome} from '../fixtures/make-sample.mjs';
import {
  tmpDir, rmrf, writeAt, appendAt, sessionLines, lineTc, priceTableFixture,
} from '../fixtures/helpers.mjs';

const TZ = 'Asia/Shanghai';
const priceTable = priceTableFixture();

function makeService(codexHome, dataDir){
  const svc = new IndexService({codexHome, dataDir, priceTable, tz: TZ, concurrency: 4});
  svc.init();
  return svc;
}

async function refresh(svc){
  await svc.ensureFresh({checkUpdates: true, maxWaitMs: 0, reason: 'test'});
  if (svc.inflight) await svc.inflight;
  return snapshotView(svc);
}

function snapshotView(svc){
  const snap = svc.getSnapshot();
  const st = svc.getStatus();
  return {
    status: st.status,
    revision: st.revision,
    snapshotRevision: st.snapshotRevision,
    snapshotSource: st.snapshotSource,
    events: snap.eventsCount,
    total: snap.events.reduce((s, e) => s + e.total, 0),
    pricedTokens: snap.events.reduce((s, e) => s + (e.priced ? e.total : 0), 0),
    firstTs: snap.events.length ? snap.events[0].ts : null,
    lastTs: snap.events.length ? snap.events[snap.events.length - 1].ts : null,
  };
}

function assertConsistent(view, label = ''){
  assert.equal(view.status, 'ready', `${label} status`);
  assert.equal(view.snapshotRevision, view.revision, `${label} snapshotRevision == revision`);
  assert.ok(view.snapshotSource, `${label} snapshotSource present`);
}

// Deterministic fixture where the same token count can come from different priced models;
// compare all dimensions between two instances and against a fresh full rebuild.
function makeLiveCodexHome(root){
  const codexHome = path.join(root, 'codex');
  const liveRel = 'sessions/2026/06/01/live.jsonl';
  const liveAbs = path.join(codexHome, liveRel);
  writeAt(liveAbs, sessionLines({
    id: 'live-1', cwd: 'C:\\p\\live', model: 'A', tsBase: '2026-06-01T00:00:00.000Z',
    events: [{ts: '2026-06-01T00:00:00.000Z', tc: {cum: [1000, 0, 0, 200, 0, 1200], last: [1000, 0, 0, 200, 0, 1200]}}],
  }));
  const extraAbs = path.join(codexHome, 'sessions/2026/06/01/extra.jsonl');
  return {codexHome, liveAbs, extraAbs};
}

test('multi-instance cold start: A then B then B all publish the same revision and snapshot', async () => {
  const root = tmpDir('pt-mi1-');
  try {
    const codexHome = createSampleCodexHome(path.join(root, 'codex'));
    const dataDir = path.join(root, 'data');
    const A = makeService(codexHome, dataDir);
    const B = makeService(codexHome, dataDir); // both init on empty cache
    assert.equal(A.getSnapshot().eventsCount, 0);
    assert.equal(B.getSnapshot().eventsCount, 0);

    const rA = await refresh(A);
    const rB1 = await refresh(B);
    const rB2 = await refresh(B);

    for (const [label, r] of [['A', rA], ['B#1', rB1], ['B#2', rB2]]) {
      assertConsistent(r, label);
      assert.equal(r.revision, 1, label);
      assert.equal(r.events, 7, label);
      assert.equal(r.total, 106250, label);
    }
    assert.equal(rB1.snapshotSource, rA.snapshotSource);
    assert.equal(rB2.snapshotSource, rA.snapshotSource);
    assert.equal(B.getStatus().snapshotEvents, 7);
    // No-change refresh of B should not rebuild the snapshot again.
    const buildsBefore = B.stats.snapshotBuilds;
    const rB3 = await refresh(B);
    assert.equal(B.stats.snapshotBuilds, buildsBefore);
    assert.equal(rB3.revision, 1);
    assert.equal(rB3.total, 106250);
  } finally { rmrf(root); }
});

test('multi-instance cold start race: concurrent ensureFresh on a shared empty cache converge', async () => {
  for (let round = 0; round < 3; round++) {
    const root = tmpDir(`pt-mi2-${round}-`);
    try {
      const codexHome = createSampleCodexHome(path.join(root, 'codex'));
      const dataDir = path.join(root, 'data');
      const A = makeService(codexHome, dataDir);
      const B = makeService(codexHome, dataDir);
      const [rA, rB] = await Promise.all([refresh(A), refresh(B)]);
      for (const [label, r] of [[`A r${round}`, rA], [`B r${round}`, rB]]) {
        assertConsistent(r, label);
        assert.equal(r.events, 7, label);
        assert.equal(r.total, 106250, label);
      }
      assert.equal(rA.revision, 1);
      assert.equal(rB.revision, 1);
      assert.equal(rB.snapshotSource, rA.snapshotSource);
      assert.equal(B.getSnapshot().eventsCount, 7);
    } finally { rmrf(root); }
  }
});

test('multi-instance preheated cache: another instance append/delete updates snapshot, revision and totals', async () => {
  const root = tmpDir('pt-mi3-');
  try {
    const {codexHome, liveAbs, extraAbs} = makeLiveCodexHome(root);
    const dataDir = path.join(root, 'data');
    const A = makeService(codexHome, dataDir);
    const rA0 = await refresh(A);
    assert.equal(rA0.revision, 1);
    assert.equal(rA0.total, 1200);

    // B initialized from the warm cache (same revision/source as A)
    const B = makeService(codexHome, dataDir);
    assert.equal(B.getSnapshot().eventsCount, 1);
    assert.equal(B.getStatus().revision, 1);

    // 1) A appends a second event (same live file) -> revision 2
    appendAt(liveAbs, lineTc({ts: '2026-06-01T00:05:00.000Z', cum: [1800, 0, 0, 400, 0, 2200], last: [800, 0, 0, 200, 0, 1000]}) + '\n');
    const rA1 = await refresh(A);
    assertConsistent(rA1, 'A append');
    assert.equal(rA1.revision, 2);
    assert.equal(rA1.total, 2200);
    assert.equal(rA1.events, 2);

    // B has stale memory (revision 1 snapshot). Its refresh must adopt disk revision 2 AND rebuild snapshot.
    const buildsBefore = B.stats.snapshotBuilds;
    const rB1 = await refresh(B);
    assertConsistent(rB1, 'B adopt append');
    assert.equal(rB1.revision, 2);
    assert.equal(rB1.total, 2200);
    assert.equal(rB1.events, 2);
    assert.equal(rB1.snapshotSource, rA1.snapshotSource);
    assert.ok(B.stats.snapshotBuilds > buildsBefore, 'B rebuilt its snapshot after external update');

    // 2) B adds a new file -> revision 3
    writeAt(extraAbs, sessionLines({
      id: 'extra-1', cwd: 'C:\\p\\extra', model: 'B', tsBase: '2026-06-01T01:00:00.000Z',
      events: [{ts: '2026-06-01T01:00:00.000Z', tc: {cum: [700, 0, 0, 100, 0, 800], last: [700, 0, 0, 100, 0, 800]}}],
    }));
    const rB2 = await refresh(B);
    assertConsistent(rB2, 'B add file');
    assert.equal(rB2.revision, 3);
    assert.equal(rB2.total, 3000);
    assert.equal(rB2.events, 3);

    const rA2 = await refresh(A);
    assertConsistent(rA2, 'A adopt new file');
    assert.equal(rA2.revision, 3);
    assert.equal(rA2.total, 3000);
    assert.equal(rA2.events, 3);
    assert.equal(rA2.snapshotSource, rB2.snapshotSource);

    // 3) A deletes the extra file -> revision 4; B must reflect deletion too
    fs.unlinkSync(extraAbs);
    const rA3 = await refresh(A);
    assertConsistent(rA3, 'A delete');
    assert.equal(rA3.revision, 4);
    assert.equal(rA3.total, 2200);
    assert.equal(rA3.events, 2);

    const rB3 = await refresh(B);
    assertConsistent(rB3, 'B adopt delete');
    assert.equal(rB3.revision, 4);
    assert.equal(rB3.total, 2200);
    assert.equal(rB3.events, 2);
    assert.equal(rB3.snapshotSource, rA3.snapshotSource);

    // Compare with a fresh full rebuild from the same final files.
    const fresh = makeService(codexHome, path.join(root, 'data-fresh'));
    const rF = await refresh(fresh);
    assert.equal(rF.events, rB3.events);
    assert.equal(rF.total, rB3.total);
    assert.equal(rF.pricedTokens, rB3.pricedTokens);
  } finally { rmrf(root); }
});

test('multi-instance continuous interleaved refreshes stay consistent with a fresh rebuild', async () => {
  const root = tmpDir('pt-mi4-');
  try {
    const {codexHome, liveAbs} = makeLiveCodexHome(root);
    const dataDir = path.join(root, 'data');
    const A = makeService(codexHome, dataDir);
    const B = makeService(codexHome, dataDir);
    await refresh(A);
    let cumIn = 1000, cumOut = 200;
    let expectedTotal = 1200;
    let expectedEvents = 1;
    for (let i = 0; i < 5; i++) {
      cumIn += 500; cumOut += 100;
      expectedTotal += 600; expectedEvents++;
      appendAt(liveAbs, lineTc({ts: `2026-06-01T00:${String(10 + i).padStart(2, '0')}:00.000Z`, cum: [cumIn, 0, 0, cumOut, 0, cumIn + cumOut], last: [500, 0, 0, 100, 0, 600]}) + '\n');
      const first = i % 2 === 0 ? A : B;
      const second = i % 2 === 0 ? B : A;
      const r1 = await refresh(first);
      const r2 = await refresh(second);
      const r1b = await refresh(first); // consecutive refresh on the same instance
      for (const [label, r] of [[`round${i} first`, r1], [`round${i} second`, r2], [`round${i} first#2`, r1b]]) {
        assertConsistent(r, label);
        assert.equal(r.total, expectedTotal, `${label} total`);
        assert.equal(r.events, expectedEvents, `${label} events`);
      }
      assert.equal(r1.revision, r2.revision);
      assert.equal(r1b.revision, r2.revision);
      assert.equal(r1.snapshotSource, r2.snapshotSource);
      assert.equal(r1b.snapshotSource, r2.snapshotSource);
    }
    const fresh = makeService(codexHome, path.join(root, 'data-fresh'));
    const rF = await refresh(fresh);
    const rA = await refresh(A);
    assertConsistent(rA, 'final A');
    assert.equal(rA.total, rF.total);
    assert.equal(rA.events, rF.events);
    assert.equal(rA.pricedTokens, rF.pricedTokens);
    assert.equal(rA.firstTs, rF.firstTs);
    assert.equal(rA.lastTs, rF.lastTs);
  } finally { rmrf(root); }
});