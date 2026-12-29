import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {tmpDir, rmrf, writeAt, sessionLines} from '../fixtures/helpers.mjs';
import {acquireLock} from '../src/util/lock.mjs';
import {loadIndex} from '../src/index/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHILD = path.resolve(HERE, '..', 'fixtures', 'scan-child.mjs');
const PRICING = path.resolve(HERE, '..', 'pricing', 'pricing.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('lock: exclusive acquire, timeout, release and stale takeover', async () => {
  const root = tmpDir('pt-lock-');
  const lockPath = path.join(root, 'x.lock');
  try {
    const l1 = await acquireLock(lockPath, {timeoutMs: 200, pollMs: 20});
    assert.ok(l1);
    const l2 = await acquireLock(lockPath, {timeoutMs: 150, pollMs: 20});
    assert.equal(l2, null, 'second acquire must time out while held');
    l1.release();
    const l3 = await acquireLock(lockPath, {timeoutMs: 200, pollMs: 20});
    assert.ok(l3);
    l3.release();
    assert.equal(fs.existsSync(lockPath), false);

    // stale by dead pid
    fs.writeFileSync(lockPath, JSON.stringify({pid: 999999, token: 'x', startedAt: Date.now()}));
    const l4 = await acquireLock(lockPath, {timeoutMs: 500, pollMs: 10, staleMs: 60000});
    assert.ok(l4, 'dead pid lock is considered stale');
    l4.release();

    // stale by age even if pid is alive (the current process)
    fs.writeFileSync(lockPath, JSON.stringify({pid: process.pid, token: 'y', startedAt: Date.now() - 10 * 60000}));
    const l5 = await acquireLock(lockPath, {timeoutMs: 500, pollMs: 10, staleMs: 60000});
    assert.ok(l5, 'expired lock is taken over');
    l5.release();
  } finally { rmrf(root); }
});

function runScanChild(codexHome, dataDir){
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, [CHILD, codexHome, dataDir, PRICING], {stdio: ['ignore', 'pipe', 'pipe']});
    let out = '', err = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { err += d; });
    c.on('close', (code) => {
      if (code !== 0) reject(new Error(`child exit ${code}: ${err}`));
      else { try { resolve(JSON.parse(out)); } catch (e) { reject(new Error(`bad child output: ${out} ${err}`)); } }
    });
  });
}

// Retained multi-process test, now executed for 10 consecutive rounds with
// concurrent cold-start scanners sharing one data directory.
test('multi-process: 4 concurrent scanners on one data dir (10 consecutive rounds) never corrupt or regress the index', async () => {
  for (let round = 0; round < 10; round++) {
    const root = tmpDir(`pt-mp-${round}-`);
    const codexHome = path.join(root, 'codex');
    const dataDir = path.join(root, 'data');
    try {
      let expected = 0;
      for (let i = 0; i < 8; i++) {
        const total = 500 + i * 100;
        expected += total;
        writeAt(path.join(codexHome, `sessions/2026/06/01/s${i}.jsonl`), sessionLines({
          id: `s-${i}`, cwd: `C:\\p\\proj-${i}`, model: 'A', tsBase: '2026-06-01T00:00:00.000Z',
          events: [{ts: '2026-06-01T00:00:00.000Z', tc: {cum: [total, 0, 0, 0, 0, total], last: [total, 0, 0, 0, 0, total]}}],
        }));
      }
      const results = await Promise.all([runScanChild(codexHome, dataDir), runScanChild(codexHome, dataDir), runScanChild(codexHome, dataDir), runScanChild(codexHome, dataDir)]);
      for (const r of results) {
        assert.equal(r.ok, true, `round ${round}`);
        assert.equal(r.total, expected, `round ${round} total`);
        assert.equal(r.events, 8, `round ${round} events`);
      }
      const disk = loadIndex(dataDir, codexHome);
      assert.equal(disk.exists, true, `round ${round}`);
      assert.equal(disk.corrupt, false, `round ${round}`);
      assert.equal(disk.incompatible, false, `round ${round}`);
      assert.ok(disk.index.revision >= 1, `round ${round}`);
      assert.equal(Object.keys(disk.index.files).length, 8, `round ${round}`);
      assert.equal(disk.index.schemaVersion, 1);
      assert.equal(disk.index.indexerVersion, 1);
      const leftovers = fs.readdirSync(dataDir).filter((f) => f.includes('.tmp-') || f.endsWith('.lock'));
      assert.deepEqual(leftovers, [], `round ${round}`);

      // Deletion round: removing one file must reduce totals for a new instance.
      fs.unlinkSync(path.join(codexHome, 'sessions/2026/06/01/s7.jsonl'));
      const after = await runScanChild(codexHome, dataDir);
      assert.equal(after.total, expected - 1200, `round ${round} after delete`);
    } finally {
      rmrf(root);
    }
  }
});

test('index version mismatch and corrupt index are rebuilt without crashing', async () => {
  const root = tmpDir('pt-corrupt-');
  const codexHome = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  try {
    writeAt(path.join(codexHome, 'sessions/a.jsonl'), sessionLines({
      id: 'sa', cwd: 'C:\\p\\a', model: 'A', tsBase: '2026-06-01T00:00:00.000Z',
      events: [{ts: '2026-06-01T00:00:00.000Z', tc: {cum: [300, 0, 0, 0, 0, 300], last: [300, 0, 0, 0, 0, 300]}}],
    }));
    fs.mkdirSync(dataDir, {recursive: true});
    // corrupt JSON
    fs.writeFileSync(path.join(dataDir, 'index-v1.json'), '{broken');
    const disk1 = loadIndex(dataDir, codexHome);
    assert.equal(disk1.corrupt, true);
    assert.equal(disk1.exists, true);
    // incompatible version
    fs.writeFileSync(path.join(dataDir, 'index-v1.json'), JSON.stringify({schemaVersion: 99, indexerVersion: 1, files: {}}));
    const disk2 = loadIndex(dataDir, codexHome);
    assert.equal(disk2.incompatible, true);
    assert.equal(disk2.exists, true);
    await sleep(5);
    rmrf(root);
  } catch (e) { rmrf(root); throw e; }
});