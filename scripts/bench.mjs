import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {IndexService} from '../src/index/service.mjs';
import {loadPriceTable} from '../src/pricing/table.mjs';
import {buildSummary} from '../src/query/aggregate.mjs';
import {resolveCodexHome} from '../src/util/paths.mjs';
import {resolveTimezone, localDateKeyOf} from '../src/query/time.mjs';
import {sessionLines, writeAt, appendAt, lineTc} from '../fixtures/helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

function parseArgs(argv){
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    out[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  return out;
}

const round = (n) => Math.round(n * 10) / 10;

async function scanFully(svc){
  await svc.ensureFresh({checkUpdates: true, maxWaitMs: 0, reason: 'bench'});
  if (svc.inflight) await svc.inflight;
}

function syntheticLiveFile(){
  // A ~1MB live plain log with response text noise and a handful of token_count events.
  const noise = 'x'.repeat(4000);
  const events = [];
  for (let i = 0; i < 40; i++) events.push({ts: `2026-06-01T00:${String(i).padStart(2, '0')}:00.000Z`, tc: {cum: [(i + 1) * 1000, 0, 0, (i + 1) * 100, 0, (i + 1) * 1100], last: [1000, 0, 0, 100, 0, 1100]}});
  const lines = [sessionLines({id: 'bench-live', cwd: 'C:\\bench\\live', model: 'gpt-6.3-astra', tsBase: '2026-06-01T00:00:00.000Z', events: []}).trimEnd()];
  for (let i = 0; i < 40; i++) {
    const cumIn = (i + 1) * 1000, cumOut = (i + 1) * 100;
    const last = [1000, 0, 0, 100, 0, 1100];
    lines.push(JSON.stringify({timestamp: `2026-06-01T00:${String(i).padStart(2, '0')}:01.000Z`, type: 'response_item', payload: {type: 'message', content: [{type: 'output_text', text: noise}]}}));
    lines.push(lineTc({ts: `2026-06-01T00:${String(i).padStart(2, '0')}:02.000Z`, cum: [cumIn, 0, 0, cumOut, 0, cumIn + cumOut], last, ord: i}));
  }
  return lines.join('\n') + '\n';
}

export async function runBench({codexHome, outPath} = {}){
  const home = codexHome || resolveCodexHome();
  const tz = resolveTimezone();
  const priceTable = loadPriceTable(path.join(ROOT, 'pricing', 'pricing.json'));
  const result = {generatedAt: new Date().toISOString(), node: process.version, timezone: tz};

  // 1) Real data (read-only): first full scan + no-change refresh + query latency + peak RSS
  {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'powertools-bench-'));
    const svc = new IndexService({codexHome: home, dataDir, priceTable, tz, concurrency: 6});
    svc.init();
    let peakRss = process.memoryUsage().rss;
    const sampler = setInterval(() => { const r = process.memoryUsage().rss; if (r > peakRss) peakRss = r; }, 40);
    sampler.unref();
    const t0 = performance.now();
    await scanFully(svc);
    const wallFirst = round(performance.now() - t0);
    clearInterval(sampler);
    const scanDuration = svc.getStatus().durationMs;
    const stats1 = {...svc.stats};
    const snap = svc.getSnapshot();

    const t1 = performance.now();
    await scanFully(svc);
    const wallSecond = round(performance.now() - t1);
    const stats2 = {...svc.stats};

    // query latency (50 summaries over real snapshot)
    const nowMs = Date.now();
    const ctx = {tz, today: localDateKeyOf(nowMs, tz), now: nowMs};
    const from = snap.earliestDate || ctx.today, to = snap.latestDate || ctx.today;
    const tq = performance.now();
    const N = 50;
    for (let i = 0; i < N; i++) {
      buildSummary(snap, {from, to, granularity: i % 3 === 0 ? 'day' : i % 3 === 1 ? 'week' : 'month', projectIds: [], modelIds: []}, ctx);
    }
    const queryAvgMs = round((performance.now() - tq) / N);
    result.realData = {
      filesTotal: svc.index.lastScan ? svc.index.lastScan.filesTotal : svc.getStatus().progress.filesTotal,
      events: snap.eventsCount,
      tokenEventsScanned: stats2.zstDecompressions,
      firstScanDurationMs: scanDuration,
      firstScanWallMs: wallFirst,
      noChangeRefreshMs: wallSecond,
      noChangeRefreshNoZstDecompress: stats2.zstDecompressions === stats1.zstDecompressions,
      noChangeRefreshNoPlainFullRead: stats2.plainFullReads === stats1.plainFullReads,
      peakRssMB: round(peakRss / 1048576),
      indexFileBytes: fs.existsSync(path.join(dataDir, 'index-v1.json')) ? fs.statSync(path.join(dataDir, 'index-v1.json')).size : 0,
      queryAvgMs,
      stats: stats2,
    };
    fs.rmSync(dataDir, {recursive: true, force: true});
  }

  // 2) Incremental append latency on a synthetic live plain log (append 5 complete lines; median)
  {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'powertools-bench-inc-'));
    const codexHome = path.join(root, 'codex');
    const dataDir = path.join(root, 'data');
    const file = path.join(codexHome, 'sessions', 'live.jsonl');
    writeAt(file, syntheticLiveFile());
    const svc = new IndexService({codexHome, dataDir, priceTable, tz, concurrency: 4});
    svc.init();
    await scanFully(svc);
    const times = [];
    let cumInput = 40000, cumOut = 4000;
    for (let i = 0; i < 6; i++) {
      cumInput += 1000; cumOut += 100;
      appendAt(file, lineTc({ts: `2026-06-01T01:0${i}:00.000Z`, cum: [cumInput, 0, 0, cumOut, 0, cumInput + cumOut], last: [1000, 0, 0, 100, 0, 1100]}) + '\n');
      const t = performance.now();
      await scanFully(svc);
      if (i > 0) times.push(round(performance.now() - t)); // first is warmup
    }
    times.sort((a, b) => a - b);
    result.incrementalAppend = {
      fileSizeBytes: fs.statSync(file).size,
      samplesMs: times,
      medianMs: times[Math.floor(times.length / 2)],
      plainTailReads: svc.stats.plainTailReads,
      plainFullReads: svc.stats.plainFullReads,
    };
    fs.rmSync(root, {recursive: true, force: true});
  }
  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), {recursive: true});
    fs.writeFileSync(outPath, JSON.stringify(result, null, 2), 'utf8');
  }
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const res = await runBench({codexHome: args['codex-home'] || null, outPath: args.out || null});
  console.log(JSON.stringify(res, null, 2));
}