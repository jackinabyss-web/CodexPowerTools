import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {tmpDir, rmrf, writeAt, sessionLines} from '../fixtures/helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(HERE, '..', 'src', 'server.mjs');

class RpcClient {
  constructor(child){
    this.child = child;
    this.nextId = 1;
    this.pending = new Map();
    this.rawLines = [];
    this.notifications = [];
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        this.rawLines.push(line);
        const msg = JSON.parse(line);
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const {resolve, reject} = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(Object.assign(new Error(msg.error.message), {rpcError: msg.error}));
          else resolve(msg.result);
        } else {
          this.notifications.push(msg);
        }
      }
    });
  }
  sendRaw(line){
    this.child.stdin.write(line + '\n');
  }
  request(method, params, {id = this.nextId++} = {}){
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`timeout waiting ${method}`)); }, 15000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');
    });
  }
  notify(method, params){
    this.child.stdin.write(JSON.stringify({jsonrpc: '2.0', method, params}) + '\n');
  }
}

function startServer(env){
  const child = spawn(process.execPath, [SERVER], {env: {...process.env, ...env}, stdio: ['pipe', 'pipe', 'pipe']});
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  return {child, client: new RpcClient(child), getStderr: () => stderr};
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('MCP protocol: initialize, tools/list, resources, tool calls, errors and stdout purity', async () => {
  const root = tmpDir('pt-proto-');
  const codexHome = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  writeAt(path.join(codexHome, 'sessions/a.jsonl'), sessionLines({
    id: 's-proto', cwd: 'C:\\proto\\proj', model: 'gpt-6.3-astra', tsBase: '2026-06-01T00:00:00.000Z',
    events: [{ts: '2026-06-01T00:00:00.000Z', tc: {cum: [1000, 0, 0, 200, 0, 1200], last: [1000, 0, 0, 200, 0, 1200]}}],
  }));
  const {child, client, getStderr} = startServer({CODEX_HOME: codexHome, POWERTOOLS_DATA_DIR: dataDir, POWERTOOLS_TZ: 'Asia/Shanghai'});
  try {
    // initialize
    const init = await client.request('initialize', {protocolVersion: '2026-01-26', appInfo: {name: 'powertools-poc', version: '0.1.0'}, appCapabilities: {}}, {id: 1});
    assert.equal(init.protocolVersion, '2026-01-26');
    assert.equal(init.serverInfo.name, 'powertools-poc');
    assert.equal(init.serverInfo.title, 'Codex PowerTools');
    assert.ok(init.serverInfo.icons && init.serverInfo.icons.length === 1);
    assert.deepEqual(init.capabilities, {tools: {}, resources: {}});
    client.notify('ui/notifications/initialized', {}); // PoC-style notification; must not draw a reply

    const ping = await client.request('ping', {});
    assert.deepEqual(ping, {});

    // tools/list metadata preservation
    const list = await client.request('tools/list', {});
    const names = list.tools.map((t) => t.name);
    assert.deepEqual(names, ['open_powertools', 'get_usage_summary', 'get_usage_status', 'set_usage_prefs']);
    const open = list.tools.find((t) => t.name === 'open_powertools');
    assert.equal(open.title, 'Codex PowerTools');
    assert.deepEqual(open.inputSchema, {type: 'object', properties: {}, additionalProperties: false});
    assert.equal(open._meta.ui.resourceUri, 'ui://powertools/panel.html');
    assert.deepEqual(open._meta.ui.visibility, ['app']);
    assert.deepEqual(open._meta['openai/ui'], {entrypoints: [{type: 'global'}], preferredModelDisplayMode: 'fullscreen'});
    for (const t of list.tools.slice(1)) {
      assert.deepEqual(t._meta.ui.visibility, ['app']);
      assert.equal(t.annotations.destructiveHint, false);
      assert.equal(t.annotations.openWorldHint, false);
    }

    // resources
    const rl = await client.request('resources/list', {});
    assert.equal(rl.resources.length, 1);
    assert.equal(rl.resources[0].uri, open._meta.ui.resourceUri);
    assert.equal(rl.resources[0].mimeType, 'text/html;profile=mcp-app');
    const templates = await client.request('resources/templates/list', {});
    assert.deepEqual(templates.resourceTemplates, []);
    const read = await client.request('resources/read', {uri: 'ui://powertools/panel.html'});
    assert.equal(read.contents[0].uri, 'ui://powertools/panel.html');
    for (const uri of ['ui://powertools/panel-776751dc9d703776.html', 'ui://powertools/panel-d46d9b7c62dd68c1.html']) {
      const cached = await client.request('resources/read', {uri});
      assert.equal(cached.contents[0].uri, uri);
      assert.equal(cached.contents[0].text, read.contents[0].text);
    }
    assert.equal(read.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(typeof read.contents[0].text === 'string' && read.contents[0].text.includes('<!doctype html>'));
    assert.deepEqual(read.contents[0]._meta.ui.csp, {connectDomains: [], resourceDomains: []});
    assert.deepEqual(read.contents[0]._meta.ui.permissions, {clipboardWrite: {}});

    // open_powertools keeps original text
    const openRes = await client.request('tools/call', {name: 'open_powertools', arguments: {}});
    assert.equal(openRes.content[0].text, 'Codex PowerTools');

    // First summary triggers async scan; returns scanning/partial status quickly.
    const first = await client.request('tools/call', {name: 'get_usage_summary', arguments: {from: '2026-06-01', to: '2026-06-01', granularity: 'day'}});
    assert.equal(first.isError, undefined);
    assert.equal(first.structuredContent.scan.partial, true);
    assert.equal(first.structuredContent.timezone, 'Asia/Shanghai');

    // Poll status until ready.
    let status;
    for (let i = 0; i < 100; i++) {
      const sres = await client.request('tools/call', {name: 'get_usage_status', arguments: {}});
      status = sres.structuredContent;
      if (status.scan.status === 'ready') break;
      await sleep(50);
    }
    assert.equal(status.scan.status, 'ready');
    assert.ok(status.scan.lastSuccessAt);

    const second = await client.request('tools/call', {name: 'get_usage_summary', arguments: {from: '2026-06-01', to: '2026-06-01', granularity: 'day'}});
    const payload = second.structuredContent;
    assert.equal(payload.scan.partial, false);
    assert.equal(payload.totals.tokens.total, 1200);
    assert.equal(payload.totals.cost.picoUsd, '16000000000'); // 1000*/M + 200*/M = .016
    assert.equal(payload.totals.cost.complete, true);
    assert.equal(payload.trend.length, 1);
    assert.equal(payload.detail.length, 1);
    assert.equal(JSON.parse(second.content[0].text).totals.tokens.total, 1200);

    // default range when from/to omitted = last 30 days including today
    const def = await client.request('tools/call', {name: 'get_usage_summary', arguments: {checkUpdates: false}});
    assert.equal(def.structuredContent.trend.length, 30);
    assert.equal(def.structuredContent.range.to, def.structuredContent.today);

    // invalid params are rejected with structured tool errors
    for (const badArgs of [
      {from: '2026-06-01'},
      {from: '2026-02-30', to: '2026-03-01'},
      {from: '2026-06-02', to: '2026-06-01'},
      {from: '2026-06-01', to: '2026-06-01', granularity: 'year'},
      {from: '2026-06-01', to: '2026-06-01', path: 'C:\\Windows'},
      {from: '2026-06-01', to: '2026-06-01', modelIds: ['x'.repeat(200)]},
      {from: '2026-06-01', to: '2026-06-01', checkUpdates: 'yes'},
    ]) {
      const r = await client.request('tools/call', {name: 'get_usage_summary', arguments: badArgs});
      assert.equal(r.isError, true, JSON.stringify(badArgs));
      assert.equal(r.structuredContent.error.code, 'INVALID_ARGUMENTS');
    }

    // prefs persistence
    const goodPrefs = {rangeMode: 'week', granularity: 'week', metric: 'usd', sortBy: 'usd', projectIds: [], modelIds: ['A']};
    const saved = await client.request('tools/call', {name: 'set_usage_prefs', arguments: goodPrefs});
    assert.equal(saved.isError, undefined);
    assert.deepEqual(saved.structuredContent.prefs, {...goodPrefs, customFrom: null, customTo: null});
    const badPrefs = await client.request('tools/call', {name: 'set_usage_prefs', arguments: {rangeMode: 'custom', customFrom: '2026-06-02', customTo: '2026-06-01'}});
    assert.equal(badPrefs.isError, true);
    const after = await client.request('tools/call', {name: 'get_usage_summary', arguments: {checkUpdates: false}});
    assert.equal(after.structuredContent.prefs.metric, 'usd');
    assert.ok(fs.existsSync(path.join(dataDir, 'prefs.json')));

    // JSON-RPC errors
    await assert.rejects(() => client.request('no/such/method', {}), (e) => e.rpcError && e.rpcError.code === -32601);
    await assert.rejects(() => client.request('tools/call', {name: 'nope', arguments: {}}), (e) => e.rpcError && e.rpcError.code === -32602);
    await assert.rejects(() => client.request('resources/read', {uri: 'file:///etc/passwd'}), (e) => e.rpcError && e.rpcError.code === -32602);

    // parse error response (id null)
    const before = client.rawLines.length;
    client.sendRaw('{not valid json');
    for (let i = 0; i < 40 && client.rawLines.length === before; i++) await sleep(20);
    assert.ok(client.rawLines.length > before);
    const parseErrMsg = JSON.parse(client.rawLines[client.rawLines.length - 1]);
    assert.equal(parseErrMsg.id, null);
    assert.equal(parseErrMsg.error.code, -32700);

    // stdout purity: every single line is valid JSON-RPC 2.0 with jsonrpc string
    assert.ok(client.rawLines.length > 10);
    for (const line of client.rawLines) {
      const m = JSON.parse(line);
      assert.equal(m.jsonrpc, '2.0');
    }
    assert.equal(getStderr().trim(), '', 'server writes no noise to stderr in normal operation');
  } finally {
    child.kill();
    await sleep(50);
    rmrf(root);
  }
});
