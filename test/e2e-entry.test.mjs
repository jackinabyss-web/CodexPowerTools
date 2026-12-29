import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {tmpDir, rmrf} from '../fixtures/helpers.mjs';
import {createSampleCodexHome} from '../fixtures/make-sample.mjs';
import {LAUNCHER_BYTES, ORIGINAL_POC_SHA256, isOriginalPoc, isExactLauncher} from '../scripts/launcher.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const SWITCH = path.join(ROOT, 'scripts', 'switch.mjs');
const ROLLBACK = path.join(ROOT, 'scripts', 'rollback.mjs');
const HOSTSIM = path.join(ROOT, 'scripts', 'host-sim.mjs');
const ORIGINAL_POC = path.join(ROOT, 'fixtures', 'sidebar-v0.mjs');
const PROJECT_DIST = path.join(ROOT, 'dist');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startMcpClient(entry, env = {}){
  const child = spawn(process.execPath, [entry], {
    env: {...process.env, ...env},
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  let stderr = '';
  let exitInfo = null;
  let spawnError = null;
  const pending = new Map();
  let nextId = 1;
  let resolveExit;
  const exitPromise = new Promise((resolve) => { resolveExit = resolve; });
  const failAll = (message) => {
    for (const [id, p] of [...pending.entries()]) {
      pending.delete(id);
      clearTimeout(p.timer);
      p.reject(new Error(message));
    }
  };
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => { stderr += d; });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg && msg.id !== undefined && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(`JSON-RPC error ${msg.error.code}: ${msg.error.message}`));
        else p.resolve(msg.result);
      }
    }
  });
  child.on('exit', (code, signal) => {
    const tail = stderr.slice(-1200);
    exitInfo = {code, signal, stderr: tail};
    failAll(`entry exited early (code=${code}${signal ? `, signal=${signal}` : ''}) before responding: ${tail}`);
    resolveExit(exitInfo);
  });
  child.on('error', (err) => {
    spawnError = err;
    failAll(`entry spawn error: ${err.message}`);
    if (!exitInfo) { exitInfo = {code: null, signal: null, stderr, error: err.message}; resolveExit(exitInfo); }
  });

  function request(method, params = {}, timeoutMs = 10000){
    if (exitInfo) return Promise.reject(new Error(`entry exited early (code=${exitInfo.code}) before ${method}: ${exitInfo.stderr || exitInfo.error || ''}`));
    if (spawnError) return Promise.reject(new Error(`entry spawn error: ${spawnError.message}`));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`timeout waiting for ${method} (id=${id}); stderr=${stderr.slice(-400)}`));
      }, timeoutMs);
      pending.set(id, {resolve, reject, timer});
      try {
        child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');
      } catch (e) {
        pending.delete(id);
        clearTimeout(timer);
        reject(new Error(`stdin write failed for ${method}: ${e.message}`));
      }
    });
  }
  function notify(method, params = {}){
    if (exitInfo) return;
    try { child.stdin.write(JSON.stringify({jsonrpc: '2.0', method, params}) + '\n'); } catch {}
  }
  async function close(timeoutMs = 5000){
    try { child.stdin.end(); } catch {}
    const result = await Promise.race([
      exitPromise,
      sleep(timeoutMs).then(() => null),
    ]);
    if (!result) {
      try { child.kill(); } catch {}
      return await Promise.race([exitPromise, sleep(2000).then(() => ({code: null, signal: 'timeout'}))]);
    }
    return result;
  }
  return {child, request, notify, close, getExit: () => exitInfo, getStderr: () => stderr};
}

test('actual switch-generated entry runs full MCP stdio flow, host-sim selftest, and rollback', async () => {
  const root = tmpDir('pt-e2e-');
  let client = null;
  try {
    const outputs = path.join(root, 'outputs');
    const dist = path.join(root, 'powertools', 'dist');
    fs.mkdirSync(outputs, {recursive: true});
    const originalPoc = fs.readFileSync(ORIGINAL_POC);
    assert.equal(isOriginalPoc(originalPoc), true, 'protected original PoC hash must match');
    fs.writeFileSync(path.join(outputs, 'powertools-poc.mjs'), originalPoc);
    fs.cpSync(PROJECT_DIST, dist, {recursive: true});
    const codexHome = createSampleCodexHome(path.join(root, 'codex'));
    const dataDir = path.join(root, 'data');
    const entry = path.join(outputs, 'powertools-poc.mjs');

    // 1) Isolated copy switch through the real switch script
    const sw = spawnSync(process.execPath, [SWITCH, '--outputs', outputs, '--dist', dist], {encoding: 'utf8'});
    assert.equal(sw.status, 0, `switch failed: ${sw.stderr}\n${sw.stdout}`);
    const entryBuf = fs.readFileSync(entry);
    assert.equal(isExactLauncher(entryBuf), true, 'entry must equal the exact known launcher template');
    assert.deepEqual(entryBuf, LAUNCHER_BYTES);
    assert.equal(isOriginalPoc(fs.readFileSync(path.join(outputs, 'powertools-poc.orig.mjs'))), true);

    // 2) Start the generated entry and speak real stdio MCP JSON-RPC
    client = startMcpClient(entry, {
      CODEX_HOME: codexHome,
      POWERTOOLS_DATA_DIR: dataDir,
      POWERTOOLS_TZ: 'Asia/Shanghai',
    });
    const init = await client.request('initialize', {
      protocolVersion: '2026-01-26',
      capabilities: {},
      clientInfo: {name: 'switched-entry-e2e', version: '1'},
    });
    assert.equal(init.serverInfo.name, 'powertools-poc');
    assert.equal(init.serverInfo.title, 'Codex PowerTools');
    assert.ok(init.capabilities && init.capabilities.tools && init.capabilities.resources);
    client.notify('notifications/initialized', {});

    const toolList = await client.request('tools/list', {});
    const names = toolList.tools.map((t) => t.name);
    for (const n of ['open_powertools', 'get_usage_summary', 'get_usage_status', 'set_usage_prefs']) {
      assert.ok(names.includes(n), `missing tool ${n}`);
    }
    const openTool = toolList.tools.find((t) => t.name === 'open_powertools');
    const panelUri = openTool._meta.ui.resourceUri;
    assert.equal(panelUri, 'ui://powertools/panel.html');
    assert.deepEqual(openTool._meta['openai/ui'].entrypoints, [{type: 'global'}]);
    assert.equal(openTool._meta['openai/ui'].preferredModelDisplayMode, 'fullscreen');

    const resRead = await client.request('resources/read', {uri: panelUri});
    assert.equal(resRead.contents.length, 1);
    assert.equal(resRead.contents[0].uri, panelUri);
    const cached = await client.request('resources/read', {uri: 'ui://powertools/panel-d46d9b7c62dd68c1.html'});
    assert.equal(cached.contents[0].text, resRead.contents[0].text);
    assert.equal(resRead.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(resRead.contents[0].text.includes('<!doctype html'));
    assert.ok(resRead.contents[0].text.includes('pt-app'));

    let summary = null;
    for (let i = 0; i < 100; i++) {
      const call = await client.request('tools/call', {
        name: 'get_usage_summary',
        arguments: {from: '2026-11-01', to: '2026-12-31', granularity: 'day'},
      }, 15000);
      assert.equal(call.isError, undefined);
      assert.ok(Array.isArray(call.content) && call.content[0] && call.content[0].type === 'text');
      summary = call.structuredContent || JSON.parse(call.content[0].text);
      if (summary.scan && summary.scan.status === 'ready') break;
      await sleep(100);
    }
    assert.ok(summary, 'summary response missing');
    assert.equal(summary.scan.status, 'ready');
    assert.equal(summary.totals.events, 7);
    assert.equal(summary.totals.tokens.total, 106250);
    assert.equal(summary.coverage.anomalyTotalCount, 1); // duplicate snapshot in synthetic sample
    assert.equal(summary.tz || summary.timezone, 'Asia/Shanghai');

    const ex = await client.close();
    assert.equal(ex.code, 0, `server should exit cleanly after stdin close, stderr=${client.getStderr()}`);
    client = null;

    // 3) Host simulator driving the SAME switched entry (synthetic cold-start selftest)
    const hs = spawnSync(process.execPath, [
      HOSTSIM, '--entry', entry, '--codex-home', createSampleCodexHome(path.join(root, 'demo'), {relative: true}), '--data-dir', path.join(root, 'data-hs'), '--selftest',
    ], {encoding: 'utf8', timeout: 120000});
    assert.equal(hs.status, 0, `host-sim failed (status=${hs.status}): ${hs.stderr}\n${hs.stdout}`);
    assert.match(hs.stdout, /SELFTEST PASS \(31\/31\)/);

    // 4) Rollback through the real rollback script restores exact original bytes
    const rb = spawnSync(process.execPath, [ROLLBACK, '--outputs', outputs], {encoding: 'utf8'});
    assert.equal(rb.status, 0, `rollback failed: ${rb.stderr}\n${rb.stdout}`);
    const restored = fs.readFileSync(entry);
    assert.equal(isOriginalPoc(restored), true);
    assert.equal(crypto.createHash('sha256').update(restored).digest('hex'), ORIGINAL_POC_SHA256);
    assert.deepEqual(restored, originalPoc);
  } finally {
    if (client) await client.close().catch(() => {});
    rmrf(root);
  }
});

test('MCP stdio client reports early child exit immediately instead of hanging', async () => {
  const root = tmpDir('pt-e2e-early-');
  try {
    const earlyEntry = path.join(root, 'early.mjs');
    fs.writeFileSync(earlyEntry, 'process.exit(0);\n');
    const client = startMcpClient(earlyEntry, {});
    const t0 = Date.now();
    await assert.rejects(
      () => client.request('initialize', {protocolVersion: '2026-01-26'}),
      (err) => /exited early/.test(err.message) && /code=0/.test(err.message),
    );
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 2000, `early exit reported after ${elapsed}ms`);
  } finally { rmrf(root); }
});
