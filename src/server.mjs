import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createMcpServer} from './protocol.mjs';
import {IndexService} from './index/service.mjs';
import {loadPriceTable} from './pricing/table.mjs';
import {resolveCodexHome, resolveDataDir} from './util/paths.mjs';

const BASE_DIR = path.dirname(fileURLToPath(import.meta.url));

export function findPricingPath(baseDir = BASE_DIR){
  const candidates = [
    path.join(baseDir, '..', 'pricing', 'pricing.json'), // src/ layout
    path.join(baseDir, 'pricing', 'pricing.json'),        // dist/ layout
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return candidates[0];
}

export function findPanelPath(baseDir = BASE_DIR){
  const candidates = [
    path.join(baseDir, 'panel.html'),               // server next to panel.html
    path.join(baseDir, '..', 'panel.html'),         // dist/lib/server.mjs -> dist/panel.html
    path.join(baseDir, '..', 'dist', 'panel.html'), // src/ dev layout -> dist/panel.html
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}

export function createRuntime({env = process.env, priceTablePath = null, toolOptions = {}} = {}){
  const codexHome = resolveCodexHome(env);
  const dataDir = resolveDataDir(env);
  const priceTable = loadPriceTable(priceTablePath || findPricingPath());
  const service = new IndexService({codexHome, dataDir, priceTable});
  service.init();
  const getHtml = async () => {
    const p = findPanelPath();
    if (!p) return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body><p>面板资源尚未构建，请先运行 node scripts/build.mjs。</p></body></html>';
    return fs.readFileSync(p, 'utf8');
  };
  const core = createMcpServer({service, getHtml, toolOptions});
  return {service, core, codexHome, dataDir, priceTable};
}

export async function runStdioServer({env = process.env} = {}){
  const {service, core} = createRuntime({env});
  const write = (obj) => {
    try { process.stdout.write(`${JSON.stringify(obj)}\n`); } catch { /* EPIPE */ }
  };
  const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
  for await (const line of rl) {
    if (!line || !line.trim()) continue;
    let req;
    try { req = JSON.parse(line); }
    catch {
      write({jsonrpc: '2.0', id: null, error: {code: -32700, message: 'Parse error'}});
      continue;
    }
    if (!req || typeof req !== 'object' || Array.isArray(req)) {
      write({jsonrpc: '2.0', id: null, error: {code: -32600, message: 'Invalid Request'}});
      continue;
    }
    const isNotification = req.id === undefined;
    if (typeof req.method !== 'string') {
      if (!isNotification) write({jsonrpc: '2.0', id: req.id, error: {code: -32600, message: 'Invalid Request'}});
      continue;
    }
    try {
      const result = await core.handle(req.method, req.params);
      if (!isNotification) write({jsonrpc: '2.0', id: req.id, result: result === undefined ? {} : result});
    } catch (e) {
      if (!isNotification) {
        const code = Number.isInteger(e && e.code) ? e.code : -32603;
        const message = e && e.message ? String(e.message) : 'Internal error';
        write({jsonrpc: '2.0', id: req.id, error: {code, message}});
      }
    }
  }
  try { await service.ensureFresh({checkUpdates: false}); } catch {}
  try { if (service.inflight) await service.inflight; } catch {}
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runStdioServer();
}