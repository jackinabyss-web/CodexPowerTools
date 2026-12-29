import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  tmpDir, rmrf, writeAt, appendAt, zstdBuf, sessionLines, createService, lineTc, priceTableFixture,
} from '../fixtures/helpers.mjs';

function total(svc){
  return svc.getSnapshot().events.reduce((s, e) => s + e.total, 0);
}

async function flush(svc){
  await svc.ensureFresh({checkUpdates: true, maxWaitMs: 10000});
}

test('incremental: unchanged refresh reuses index, does not re-decompress zstd', async () => {
  const root = tmpDir('pt-inc1-');
  const codexHome = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  try {
    const content = sessionLines({
      id: 's-z', cwd: 'C:\\p\\z', model: 'A', tsBase: '2026-06-01T00:00:00.000Z',
      events: [{ts: '2026-06-01T00:00:00.000Z', tc: {cum: [1000, 0, 0, 200, 0, 1200], last: [1000, 0, 0, 200, 0, 1200]}}],
    });
    writeAt(path.join(codexHome, 'sessions/2026/06/01/a.jsonl.zst'), zstdBuf(content));
    writeAt(path.join(codexHome, 'sessions/2026/06/01/b.jsonl'), sessionLines({
      id: 's-p', cwd: 'C:\\p\\p', model: 'A', tsBase: '2026-06-01T00:00:00.000Z',
      events: [{ts: '2026-06-01T00:00:00.000Z', tc: {cum: [500, 0, 0, 100, 0, 600], last: [500, 0, 0, 100, 0, 600]}}],
    }));
    const svc = createService(codexHome, dataDir);
    await flush(svc);
    assert.equal(total(svc), 1800);
    assert.equal(svc.stats.zstDecompressions, 1);
    assert.equal(svc.stats.plainFullReads, 1);
    const rev1 = svc.revision;
    const scans1 = svc.stats.scans;
    const builds1 = svc.stats.snapshotBuilds;

    await flush(svc);
    assert.equal(total(svc), 1800);
    assert.equal(svc.stats.zstDecompressions, 1, 'unchanged zstd must not be decompressed again');
    assert.equal(svc.stats.plainFullReads, 1, 'unchanged plain file must not be re-read');
    assert.equal(svc.revision, rev1, 'no-change refresh does not rewrite index');
    assert.equal(svc.stats.scans, scans1 + 1);
    assert.equal(svc.stats.snapshotBuilds, builds1, 'no-change refresh must not rebuild snapshot');
    assert.equal(svc.getStatus().snapshotRevision, svc.revision);
    assert.equal(svc.getStatus().durationMs !== null, true);
  } finally { rmrf(root); }
});

test('incremental: partial line is not counted until completed, then counted exactly once', async () => {
  const root = tmpDir('pt-inc2-');
  const codexHome = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  try {
    const f = path.join(codexHome, 'sessions/live.jsonl');
    const head = sessionLines({
      id: 's-live', cwd: 'C:\\p\\live', model: 'A', tsBase: '2026-06-01T00:00:00.000Z',
      events: [{ts: '2026-06-01T00:00:00.000Z', tc: {cum: [1000, 0, 0, 200, 0, 1200], last: [1000, 0, 0, 200, 0, 1200]}}],
    });
    writeAt(f, head);
    const svc = createService(codexHome, dataDir);
    await flush(svc);
    assert.equal(total(svc), 1200);

    const secondLine = lineTc({ts: '2026-06-01T00:01:00.000Z', cum: [1800, 0, 0, 400, 0, 2200], last: [800, 0, 0, 200, 0, 1000], ord: 10}) + '\n';
    const half = Math.floor(secondLine.length / 2);
    appendAt(f, secondLine.slice(0, half));
    await flush(svc);
    assert.equal(total(svc), 1200, 'partial line must not be counted');

    appendAt(f, secondLine.slice(half));
    await flush(svc);
    assert.equal(total(svc), 2200, 'completed line counted once');

    await flush(svc);
    assert.equal(total(svc), 2200, 'no double count on subsequent refresh');
  } finally { rmrf(root); }
});

test('incremental: append continues from cursor; truncation and replacement rebuild', async () => {
  const root = tmpDir('pt-inc3-');
  const codexHome = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  try {
    const f = path.join(codexHome, 'sessions/live.jsonl');
    writeAt(f, sessionLines({
      id: 's-1', cwd: 'C:\\p\\one', model: 'A', tsBase: '2026-06-01T00:00:00.000Z',
      events: [{ts: '2026-06-01T00:00:00.000Z', tc: {cum: [1000, 0, 0, 200, 0, 1200], last: [1000, 0, 0, 200, 0, 1200]}}],
    }));
    const svc = createService(codexHome, dataDir);
    await flush(svc);
    assert.equal(total(svc), 1200);
    const tailReadsBefore = svc.stats.plainTailReads;

    appendAt(f, lineTc({ts: '2026-06-01T00:01:00.000Z', cum: [1800, 0, 0, 400, 0, 2200], last: [800, 0, 0, 200, 0, 1000]}) + '\n');
    await flush(svc);
    assert.equal(total(svc), 2200);
    assert.ok(svc.stats.plainTailReads > tailReadsBefore, 'append uses tail reader');
    assert.equal(svc.stats.plainFullReads, 1, 'no full re-read for plain append');

    // Truncation: rewrite with only the first event again -> full rebuild
    writeAt(f, sessionLines({
      id: 's-1', cwd: 'C:\\p\\one', model: 'A', tsBase: '2026-06-01T00:00:00.000Z',
      events: [{ts: '2026-06-01T00:00:00.000Z', tc: {cum: [1000, 0, 0, 200, 0, 1200], last: [1000, 0, 0, 200, 0, 1200]}}],
    }));
    await flush(svc);
    assert.equal(total(svc), 1200);
    const fullReadsAfterTrunc = svc.stats.plainFullReads;
    assert.ok(fullReadsAfterTrunc >= 2);

    // Replacement with different content and same-ish size -> rebuild
    writeAt(f, sessionLines({
      id: 's-2', cwd: 'C:\\p\\two', model: 'A', tsBase: '2026-06-01T02:00:00.000Z',
      events: [{ts: '2026-06-01T02:00:00.000Z', tc: {cum: [2000, 0, 0, 100, 0, 2100], last: [2000, 0, 0, 100, 0, 2100]}}],
    }));
    await flush(svc);
    assert.equal(total(svc), 2100);
    const labels = svc.getSnapshot().events.map((e) => e.projectId);
    assert.equal(new Set(labels).size, 1);
  } finally { rmrf(root); }
});

test('migration/archive/delete: compressed copy, migration, move and removal keep totals correct', async () => {
  const root = tmpDir('pt-inc4-');
  const codexHome = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  try {
    const content = sessionLines({
      id: 's-mig', cwd: 'C:\\p\\mig', model: 'A', tsBase: '2026-06-01T00:00:00.000Z',
      events: [
        {ts: '2026-06-01T00:00:00.000Z', tc: {cum: [1000, 0, 0, 200, 0, 1200], last: [1000, 0, 0, 200, 0, 1200]}},
        {ts: '2026-06-01T01:00:00.000Z', tc: {cum: [2000, 0, 0, 300, 0, 2300], last: [1000, 0, 0, 100, 0, 1100]}},
      ],
    });
    const plainPath = path.join(codexHome, 'sessions/2026/06/01/mig.jsonl');
    writeAt(plainPath, content);
    const svc = createService(codexHome, dataDir);
    await flush(svc);
    assert.equal(total(svc), 2300);

    // Archive copy (compressed) of the same session -> no change in totals
    writeAt(path.join(codexHome, 'archived_sessions/2026/mig.jsonl.zst'), zstdBuf(content));
    await flush(svc);
    assert.equal(total(svc), 2300, 'compressed archive copy must not double count');

    // Compression migration: remove plain, add compressed in sessions
    fs.unlinkSync(plainPath);
    writeAt(path.join(codexHome, 'sessions/2026/06/01/mig.jsonl.zst'), zstdBuf(content));
    await flush(svc);
    assert.equal(total(svc), 2300, 'plain -> zst migration must not change totals');

    // Archive move: rename compressed file into archived_sessions (same fingerprint) -> no re-read
    const zstReadsBefore = svc.stats.zstDecompressions;
    fs.mkdirSync(path.join(codexHome, 'archived_sessions/2026/06'), {recursive: true});
    fs.renameSync(path.join(codexHome, 'sessions/2026/06/01/mig.jsonl.zst'), path.join(codexHome, 'archived_sessions/2026/06/mig.jsonl.zst'));
    await flush(svc);
    assert.equal(total(svc), 2300);
    assert.equal(svc.stats.zstDecompressions, zstReadsBefore, 'moved file reuses parsed observations');

    // Delete all copies -> totals drop to 0
    fs.unlinkSync(path.join(codexHome, 'archived_sessions/2026/mig.jsonl.zst'));
    fs.unlinkSync(path.join(codexHome, 'archived_sessions/2026/06/mig.jsonl.zst'));
    await flush(svc);
    assert.equal(total(svc), 0);
  } finally { rmrf(root); }
});

test('robustness: empty dir, missing archive dir, corrupt zstd, bad lines, unknown model coexist', async () => {
  const root = tmpDir('pt-inc5-');
  const codexHome = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  try {
    fs.mkdirSync(path.join(codexHome, 'sessions'), {recursive: true});
    let svc = createService(codexHome, dataDir);
    await flush(svc);
    assert.equal(svc.getStatus().status, 'ready');
    assert.equal(svc.getSnapshot().eventsCount, 0);

    // corrupt zst
    writeAt(path.join(codexHome, 'sessions/broken.jsonl.zst'), Buffer.from('not a zstd frame at all'));
    // bad json lines + good event + unknown model
    const good = sessionLines({
      id: 's-good', cwd: 'C:\\p\\good', model: 'MYSTERY-MODEL', tsBase: '2026-06-01T00:00:00.000Z',
      events: [{ts: '2026-06-01T00:00:00.000Z', tc: {cum: [100, 0, 0, 20, 0, 120], last: [100, 0, 0, 20, 0, 120]}}],
    });
    writeAt(path.join(codexHome, 'sessions/2026/06/01/good.jsonl'), '{"type":"event_msg","payload":{"type":"token_count" broken\n' + good + '{"type":"session_meta" broken\n');
    const svc2 = createService(codexHome, dataDir);
    await flush(svc2);
    const st = svc2.getStatus();
    assert.equal(st.status, 'ready');
    assert.equal(st.partial, true, 'corrupt file marks partial failure');
    const snap = svc2.getSnapshot();
    assert.equal(snap.eventsCount, 1);
    assert.equal(snap.events[0].total, 120);
    assert.equal(snap.events[0].priced, false);
    assert.equal(snap.events[0].priceReason, 'unknown_model');
    assert.ok(snap.anomalies.find((a) => a.type === 'parseError' && a.count >= 2));
    assert.ok(snap.anomalies.find((a) => a.type === 'zstdError' && a.count >= 1));
    const rec = svc2.index.files['sessions/2026/06/01/good.jsonl'];
    assert.ok(rec.errors.length >= 2);
  } finally { rmrf(root); }
});

test('fresh full rebuild equals incremental result after mixed operations', async () => {
  const root = tmpDir('pt-inc6-');
  const codexHome = path.join(root, 'codex');
  const dataDirInc = path.join(root, 'data-inc');
  const dataDirFresh = path.join(root, 'data-fresh');
  try {
    const f1 = path.join(codexHome, 'sessions/a.jsonl');
    writeAt(f1, sessionLines({id: 'sa', cwd: 'C:\\p\\a', model: 'A', tsBase: '2026-06-01T00:00:00.000Z', events: [
      {ts: '2026-06-01T00:00:00.000Z', tc: {cum: [1000, 0, 0, 200, 0, 1200], last: [1000, 0, 0, 200, 0, 1200]}},
    ]}));
    const svc = createService(codexHome, dataDirInc);
    await flush(svc);
    appendAt(f1, lineTc({ts: '2026-06-01T00:05:00.000Z', cum: [1500, 0, 0, 300, 0, 1800], last: [500, 0, 0, 100, 0, 600]}) + '\n');
    await flush(svc);
    writeAt(path.join(codexHome, 'sessions/b.jsonl.zst'), zstdBuf(sessionLines({id: 'sb', cwd: 'C:\\p\\b', model: 'B', tsBase: '2026-06-01T01:00:00.000Z', events: [
      {ts: '2026-06-01T01:00:00.000Z', tc: {cum: [700, 0, 0, 100, 0, 800], last: [700, 0, 0, 100, 0, 800]}},
    ]})));
    await flush(svc);
    fs.unlinkSync(path.join(codexHome, 'sessions/b.jsonl.zst'));
    writeAt(path.join(codexHome, 'archived_sessions/b.jsonl.zst'), zstdBuf(sessionLines({id: 'sb', cwd: 'C:\\p\\b', model: 'B', tsBase: '2026-06-01T01:00:00.000Z', events: [
      {ts: '2026-06-01T01:00:00.000Z', tc: {cum: [700, 0, 0, 100, 0, 800], last: [700, 0, 0, 100, 0, 800]}},
    ]})));
    await flush(svc);

    const fresh = createService(codexHome, dataDirFresh);
    await flush(fresh);
    const a = svc.getSnapshot();
    const b = fresh.getSnapshot();
    const sum = (s) => s.events.reduce((x, e) => x + e.total, 0);
    assert.equal(sum(a), sum(b));
    assert.equal(a.eventsCount, b.eventsCount);
    assert.equal(a.events.length, b.events.length);
    assert.deepEqual(a.anomalies.map((x) => [x.type, x.count, x.tokens]), b.anomalies.map((x) => [x.type, x.count, x.tokens]));
    assert.equal(sum(a), 1800 + 800);
  } finally { rmrf(root); }
});