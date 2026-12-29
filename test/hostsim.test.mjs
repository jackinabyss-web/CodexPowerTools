import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {tmpDir, rmrf} from '../fixtures/helpers.mjs';
import {waitChildExit, removeDirWithRetry, selftestExitCode, startHostSim} from '../scripts/host-sim.mjs';

test('host-sim: selftest exit codes distinguish assertion failure and cleanup failure', () => {
  assert.equal(selftestExitCode(true, true), 0);
  assert.equal(selftestExitCode(false, true), 1);
  assert.equal(selftestExitCode(false, false), 1);
  assert.equal(selftestExitCode(true, false), 2);
});

test('host-sim: waitChildExit waits for a terminated child and returns', async () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 5000)'], {stdio: 'ignore'});
  setTimeout(() => { try { child.kill(); } catch {} }, 50);
  const exited = await waitChildExit(child, 4000);
  assert.equal(exited, true);
});

test('host-sim reports an MCP server child early exit immediately on /rpc', async () => {
  const root = tmpDir('pt-hostsim-early-');
  let sim = null;
  try {
    const early = path.join(root, 'early.mjs');
    fs.writeFileSync(early, 'process.exit(0);\n');
    sim = await startHostSim({codexHome: root, dataDir: path.join(root, 'data'), serverEntry: early});
    const t0 = Date.now();
    while (!sim.getChildExit() && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 20));
    assert.ok(sim.getChildExit(), 'child exit should be observed');
    const res = await fetch(`${sim.url}/rpc`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({jsonrpc: '2.0', id: 7, method: 'tools/list', params: {}}),
    });
    assert.equal(res.status, 502);
    const msg = await res.json();
    assert.equal(msg.id, 7);
    assert.match(msg.error.message, /exited early/);
    assert.ok(Date.now() - t0 < 3000);
  } finally {
    if (sim) await sim.close();
    rmrf(root);
  }
});

test('host-sim: removeDirWithRetry removes a directory and never throws on missing paths', async () => {
  const root = tmpDir('pt-hostsim-clean-');
  try {
    const d = path.join(root, 'profile');
    fs.mkdirSync(path.join(d, 'nested'), {recursive: true});
    fs.writeFileSync(path.join(d, 'nested', 'x.txt'), 'x');
    const res = await removeDirWithRetry(d, {attempts: 2, delayMs: 10});
    assert.equal(res.ok, true);
    assert.equal(fs.existsSync(d), false);
    // Missing directory is already gone => ok (force: true)
    const res2 = await removeDirWithRetry(d, {attempts: 1, delayMs: 1});
    assert.equal(res2.ok, true);
    // A path with a non-removable ancestor fails cleanly with ok:false, not throw
    const res3 = await removeDirWithRetry(path.join('\0invalid', 'x'), {attempts: 1, delayMs: 1});
    assert.equal(res3.ok, false);
    assert.ok(res3.error);
  } finally { rmrf(root); }
});