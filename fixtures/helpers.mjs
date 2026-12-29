import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {IndexService} from '../src/index/service.mjs';
import {compilePriceTable} from '../src/pricing/table.mjs';

export function tmpDir(prefix = 'pt-'){
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function rmrf(dir){
  fs.rmSync(dir, {recursive: true, force: true});
}

export function writeAt(filePath, content){
  fs.mkdirSync(path.dirname(filePath), {recursive: true});
  fs.writeFileSync(filePath, content);
  return filePath;
}

export function appendAt(filePath, content){
  fs.appendFileSync(filePath, content);
}

export function zstdBuf(text){
  return zlib.zstdCompressSync(Buffer.from(text, 'utf8'));
}

export function usage(arr){
  const [input = 0, cached = 0, cw = 0, output = 0, reas = 0, total] = arr || [];
  return {
    input_tokens: input,
    cached_input_tokens: cached,
    cache_write_input_tokens: cw,
    output_tokens: output,
    reasoning_output_tokens: reas,
    total_tokens: total === undefined ? input + output : total,
  };
}

export function lineMeta({id, sessionId = id, cwd = 'C:\\proj\\demo', ts = '2026-06-01T00:00:00.000Z', threadSource = 'user', source = 'vscode', roots = null}){
  const payload = {id, session_id: sessionId, timestamp: ts, cwd, originator: 'Codex Desktop', cli_version: 'test', source, thread_source: threadSource};
  if (roots) payload.runtime_workspace_roots = roots;
  return JSON.stringify({timestamp: ts, type: 'session_meta', payload});
}

export function lineTurn({ts = '2026-06-01T00:00:01.000Z', model = 'A', cwd = null, ord = 1} = {}){
  const payload = {turn_id: 't', model};
  if (cwd) payload.cwd = cwd;
  return JSON.stringify({timestamp: ts, ordinal: ord, type: 'turn_context', payload});
}

export function lineTc({ts, cum = null, last = null, ord = 5, infoOverride = undefined}){
  let info;
  if (infoOverride !== undefined) info = infoOverride;
  else if (cum === null && last === null) info = null;
  else info = {
    total_token_usage: cum ? usage(cum) : undefined,
    last_token_usage: last ? usage(last) : undefined,
    last_usage_includes_reasoning: true,
  };
  return JSON.stringify({timestamp: ts, ordinal: ord, type: 'event_msg', payload: {type: 'token_count', info, rate_limits: {}}});
}

export function lineTur({ts, responseId = 'resp_test', model = 'A', usageArr, cwd = null}){
  const payload = {thread_id: 't', session_id: 's', response_id: responseId, model, usage: usage(usageArr)};
  if (cwd) payload.cwd = cwd;
  return JSON.stringify({timestamp: ts, ordinal: 1, type: 'token_usage_record', payload});
}

export function lineText(ts, text = 'hello world'){
  return JSON.stringify({timestamp: ts, type: 'response_item', payload: {type: 'message', role: 'assistant', content: [{type: 'output_text', text}]}});
}

export function priceTableFixture(raw){
  const base = {
    version: 'test-1',
    currency: 'USD',
    verifiedAt: '2026-06-01',
    sources: [],
    models: {
      A: {
        longContextThreshold: 100000,
        cacheWriteTreatment: 'unknown',
        short: {input: 10, cachedInput: 2, cacheWrite: null, output: 30},
        long: {input: 20, cachedInput: 4, cacheWrite: null, output: 45},
      },
      B: {short: {input: 1, cachedInput: 0.1, cacheWrite: null, output: 2}, long: null, longContextThreshold: null, cacheWriteTreatment: 'unknown'},
    },
  };
  if (raw) return compilePriceTable(raw);
  return compilePriceTable(base);
}

export function createService(codexHome, dataDir, opts = {}){
  const priceTable = opts.priceTable || priceTableFixture();
  const now = typeof opts.now === 'function' ? opts.now : (typeof opts.now === 'number' ? () => opts.now : () => Date.parse('2026-06-01T05:00:00.000Z'));
  const svc = new IndexService({
    codexHome,
    dataDir,
    priceTable,
    tz: opts.tz || 'Asia/Shanghai',
    now,
    concurrency: opts.concurrency || 4,
    lockTimeoutMs: opts.lockTimeoutMs,
    lockStaleMs: opts.lockStaleMs,
  });
  svc.init();
  return svc;
}

export function sessionLines({id, cwd = 'C:\\proj\\demo', model = 'A', events = [], tsBase = '2026-06-01T00:00:00.000Z', roots = null}){
  const lines = [lineMeta({id, cwd, ts: tsBase, roots})];
  if (model) lines.push(lineTurn({ts: tsBase, model, cwd}));
  for (const ev of events) {
    if (ev.turn) lines.push(lineTurn({ts: ev.turn.ts, model: ev.turn.model, cwd: ev.turn.cwd || cwd}));
    if (ev.text) lines.push(lineText(ev.ts, ev.text));
    if (ev.tc) lines.push(lineTc({ts: ev.ts, cum: ev.tc.cum, last: ev.tc.last, ord: ev.tc.ord, infoOverride: ev.tc.infoOverride}));
    if (ev.tur) lines.push(lineTur({ts: ev.ts, responseId: ev.tur.responseId, model: ev.tur.model, usageArr: ev.tur.usageArr, cwd: ev.tur.cwd}));
  }
  return lines.join('\n') + '\n';
}