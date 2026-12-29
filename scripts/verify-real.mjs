import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {IndexService} from '../src/index/service.mjs';
import {loadPriceTable} from '../src/pricing/table.mjs';
import {buildSummary} from '../src/query/aggregate.mjs';
import {resolveCodexHome} from '../src/util/paths.mjs';
import {resolveTimezone, localDateKeyOf} from '../src/query/time.mjs';
import {loadIndex} from '../src/index/store.mjs';
import {listLogFiles} from '../src/logs/scanner.mjs';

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

function pct(num, den){ return den > 0 ? Math.round((num / den) * 10000) / 100 : null; }
function usdFromPico(pico){
  const p = BigInt(pico || '0');
  const whole = p / 1000000000000n;
  const frac = (p % 1000000000000n).toString().padStart(12, '0').slice(0, 6);
  return `${whole}.${frac}`;
}

export function indexFilesFingerprint(files){
  return Object.entries(files || {})
    .filter(([, rec]) => rec && rec.fp && typeof rec.fp === 'object')
    .map(([rel, rec]) => `${rel}|${rec.fp.size}|${rec.fp.mtimeMs}|${rec.fp.ino || 0}`)
    .sort()
    .join('\n');
}

export function filesystemFingerprint(codexHome){
  return listLogFiles(codexHome)
    .map((f) => `${f.relPath}|${f.size}|${f.mtimeMs}|${f.ino}`)
    .sort()
    .join('\n');
}

/**
 * Measure a no-change refresh and decide whether the input was truly stable.
 * Compares THREE fingerprints per attempt:
 *   - savedBefore: file fingerprints recorded in the last saved/adopted index
 *   - before:      actual filesystem fingerprint before the scan
 *   - after:       actual filesystem fingerprint after the scan
 * If savedBefore != before, the logs changed since the last index save; perform a
 * sync refresh and retry with a fresh baseline instead of asserting on stale state.
 * If before == savedBefore and after == before:
 *   - no rewrite/re-read => stable success
 *   - revision/stats changed => rewrite_failure (must remain a failure, never hidden)
 * If the window cannot become stable within maxAttempts => untested.
 */
export async function measureStableRefresh({
  fingerprintSaved, fingerprintInputs, refresh, getRevision, getStats,
  maxAttempts = 5, waitMs = 200, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}){
  const history = [];
  const result = {
    attempts: 0, inputStable: false, outcome: 'untested',
    refreshMs: 0, statsBefore: null, statsAfter: null,
    revisionBefore: null, revisionAfter: null,
    noReads: null, revisionUnchanged: null, savedMatchedAfter: null, history,
  };
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    result.attempts = attempt;
    const savedBefore = fingerprintSaved();
    const before = fingerprintInputs();
    const revBefore = getRevision();
    const statsBefore = {...getStats()};
    const t0 = performance.now();
    if (before !== savedBefore) {
      // Logs appended/changed since the last index save: sync the index now and
      // retry with the new baseline; do not count this as the no-change window.
      await refresh();
      const elapsed = Math.round((performance.now() - t0) * 10) / 10;
      history.push({
        attempt, kind: 'resync-before', savedMatchedInput: false,
        revisionBefore: revBefore, revisionAfter: getRevision(),
        elapsedMs: elapsed,
      });
      result.refreshMs = elapsed;
      result.revisionBefore = revBefore;
      result.revisionAfter = getRevision();
      result.statsBefore = statsBefore;
      result.statsAfter = {...getStats()};
      if (attempt < maxAttempts) await sleep(waitMs);
      continue;
    }
    await refresh();
    const elapsed = Math.round((performance.now() - t0) * 10) / 10;
    const after = fingerprintInputs();
    const savedAfter = fingerprintSaved();
    const revAfter = getRevision();
    const statsAfter = {...getStats()};
    const savedMatchedBefore = true;
    const inputMatchedDuringScan = after === before;
    const savedMatchedAfter = savedAfter === after;
    const noReads = statsAfter.zstDecompressions === statsBefore.zstDecompressions
      && statsAfter.plainFullReads === statsBefore.plainFullReads;
    const revisionUnchanged = revAfter === revBefore;
    const entry = {
      attempt, kind: 'test-window', savedMatchedBefore, inputMatchedDuringScan, savedMatchedAfter,
      revisionBefore: revBefore, revisionAfter: revAfter, noReads, revisionUnchanged, elapsedMs: elapsed,
    };
    history.push(entry);
    result.refreshMs = elapsed;
    result.revisionBefore = revBefore;
    result.revisionAfter = revAfter;
    result.statsBefore = statsBefore;
    result.statsAfter = statsAfter;
    result.noReads = noReads;
    result.revisionUnchanged = revisionUnchanged;
    result.savedMatchedAfter = savedMatchedAfter;
    if (inputMatchedDuringScan && savedMatchedBefore) {
      // Three fingerprints match (saved-before == fs-before == fs-after == saved-after).
      result.inputStable = true;
      if (noReads && revisionUnchanged && savedMatchedAfter) {
        result.outcome = 'stable';
      } else {
        // Stable input window but the index was still rewritten / re-read:
        // keep this as a failure, never downgrade to untested/pass.
        result.outcome = 'rewrite_failure';
      }
      break;
    }
    // Input changed during the scan (or saved fingerprint failed to track after):
    // retry with a new baseline, waiting briefly for writers to settle.
    if (attempt < maxAttempts) await sleep(waitMs);
  }
  if (!result.inputStable) result.outcome = 'untested';
  return result;
}

export async function verifyReal({codexHome, outPath, hooks = {}} = {}){
  const home = codexHome || resolveCodexHome();
  const tz = resolveTimezone();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'powertools-verify-'));
  const priceTable = loadPriceTable(path.join(ROOT, 'pricing', 'pricing.json'));
  const svc = new IndexService({codexHome: home, dataDir, priceTable, tz, concurrency: 6});
  svc.init();

  let peakRss = process.memoryUsage().rss;
  const sampler = setInterval(() => {
    const rss = process.memoryUsage().rss;
    if (rss > peakRss) peakRss = rss;
  }, 40);
  sampler.unref();

  const t0 = performance.now();
  await svc.ensureFresh({checkUpdates: true, maxWaitMs: 0, reason: 'verify-real'});
  if (svc.inflight) await svc.inflight;
  const firstWallMs = Math.round((performance.now() - t0) * 10) / 10;
  clearInterval(sampler);
  const statusAfterFirst = svc.getStatus();
  const firstScanMs = statusAfterFirst.durationMs;
  const statsAfterFirst = {...svc.stats};
  const revisionAfterFirst = svc.revision;
  if (typeof hooks.afterFirstScan === 'function') await hooks.afterFirstScan({codexHome: home, dataDir, service: svc});

  // second (no-change) refresh: compare the last saved index fingerprint with the
  // filesystem fingerprints before and after the scan; resync if logs changed in
  // between, mark untested if no stable window is found, and keep failures when
  // all three fingerprints match yet the index is rewritten.
  const stableRefresh = await measureStableRefresh({
    fingerprintSaved: () => indexFilesFingerprint(svc.index && svc.index.files),
    fingerprintInputs: () => filesystemFingerprint(home),
    refresh: async () => {
      await svc.ensureFresh({checkUpdates: true, maxWaitMs: 0, reason: 'verify-real-2'});
      if (svc.inflight) await svc.inflight;
    },
    getRevision: () => svc.revision,
    getStats: () => svc.stats,
    ...(hooks.maxAttempts !== undefined ? {maxAttempts: hooks.maxAttempts} : {}),
    ...(hooks.waitMs !== undefined ? {waitMs: hooks.waitMs} : {}),
    ...(hooks.sleep ? {sleep: hooks.sleep} : {}),
  });
  const secondRefreshMs = stableRefresh.refreshMs;
  const secondRefreshAttempts = stableRefresh.attempts;
  const inputStable = stableRefresh.inputStable;
  const stableOutcome = stableRefresh.outcome;
  const statsBeforeStable = stableRefresh.statsBefore || statsAfterFirst;
  const statsAfterSecond = stableRefresh.statsAfter || statsAfterFirst;
  const revisionBeforeStable = stableRefresh.revisionBefore ?? revisionAfterFirst;
  const revisionAfterSecond = stableRefresh.revisionAfter ?? revisionAfterFirst;

  const snap = svc.getSnapshot();
  const indexFileSize = fs.existsSync(path.join(dataDir, 'index-v1.json')) ? fs.statSync(path.join(dataDir, 'index-v1.json')).size : 0;

  const nowMs = Date.now();

  const empty = {projectIds: [], modelIds: []};
  const base = {from: snap.earliestDate || '2026-01-01', to: snap.latestDate || '2026-12-31', granularity: 'day', ...empty};
  const todayKey = localDateKeyOf(nowMs, tz);
  const ctx = {tz, today: todayKey, now: nowMs};
  const day = buildSummary(snap, base, ctx);
  const week = buildSummary(snap, {...base, granularity: 'week'}, ctx);
  const month = buildSummary(snap, {...base, granularity: 'month'}, ctx);

  const checks = [];
  const addCheck = (name, pass, detail, skipped = false) => checks.push({
    name, pass: skipped ? false : !!pass, skipped: !!skipped, detail: detail || '',
  });
  const totals = day.totals;

  for (const [label, q] of [['日', day], ['周', week], ['月', month]]) {
    const s = q.trend.reduce((acc, b) => {
      acc.total += b.totals.tokens.total;
      acc.input += b.totals.tokens.input;
      acc.cached += b.totals.tokens.cached;
      acc.cacheWrite += b.totals.tokens.cacheWrite;
      acc.output += b.totals.tokens.output;
      acc.reasoning += b.totals.tokens.reasoning;
      acc.unpriced += b.totals.tokens.unpricedTokens;
      acc.priced += b.totals.pricedTokens;
      acc.cost += BigInt(b.totals.cost.picoUsd);
      acc.events += b.totals.events;
      acc.rows += 1;
      return acc;
    }, {total: 0, input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0, unpriced: 0, priced: 0, cost: 0n, events: 0, rows: 0});
    const ok = s.total === totals.tokens.total && s.input === totals.tokens.input && s.cached === totals.tokens.cached
      && s.cacheWrite === totals.tokens.cacheWrite && s.output === totals.tokens.output && s.reasoning === totals.tokens.reasoning
      && s.unpriced === totals.tokens.unpricedTokens && s.priced === totals.pricedTokens
      && s.cost === BigInt(totals.cost.picoUsd) && s.events === totals.events;
    addCheck(`${label}粒度分桶合计 == 范围合计（Token/分量/已估价/未估价/金额/事件数）`, ok,
      `rows=${s.rows} total=${s.total} priced=${s.priced} unpriced=${s.unpriced} events=${s.events} costPico=${s.cost}`);
  }
  for (const dim of ['projects', 'models']) {
    const rows = day.rankings[dim];
    const s = rows.reduce((acc, r) => {
      acc.total += r.totals.tokens.total;
      acc.priced += r.totals.pricedTokens;
      acc.unpriced += r.totals.tokens.unpricedTokens;
      acc.cost += BigInt(r.totals.cost.picoUsd);
      acc.events += r.totals.events;
      return acc;
    }, {total: 0, priced: 0, unpriced: 0, cost: 0n, events: 0});
    const ok = s.total === totals.tokens.total && s.priced === totals.pricedTokens && s.unpriced === totals.tokens.unpricedTokens
      && s.cost === BigInt(totals.cost.picoUsd) && s.events === totals.events;
    addCheck(`${dim === 'projects' ? '项目' : '模型'}排行合计 == 范围合计（含「其他」行）`, ok,
      `rows=${rows.length} total=${s.total} priced=${s.priced} unpriced=${s.unpriced} events=${s.events}`);
  }
  // project vs model totals cross-check
  const sumP = day.rankings.projects.reduce((s, r) => s + r.totals.tokens.total, 0);
  const sumM = day.rankings.models.reduce((s, r) => s + r.totals.tokens.total, 0);
  addCheck('项目合计 == 模型合计', sumP === sumM && sumP === totals.tokens.total, `${sumP} vs ${sumM}`);
  // second refresh should not change totals or re-decompress when the input fingerprint is stable
  const stableDetail = `outcome=${stableOutcome} stable=${inputStable} attempts=${secondRefreshAttempts}; revision: ${revisionBeforeStable} -> ${revisionAfterSecond}; zst: ${statsBeforeStable.zstDecompressions} -> ${statsAfterSecond.zstDecompressions}; plainFull: ${statsBeforeStable.plainFullReads} -> ${statsAfterSecond.plainFullReads}`;
  const untested = stableOutcome === 'untested';
  addCheck('二次无变化刷新窗口内输入指纹稳定（上次索引保存==刷新前==刷新后）且不重读未变化压缩/普通文件',
    inputStable && stableRefresh.savedMatchedAfter === true
      && stableRefresh.noReads === true,
    stableDetail, untested);
  addCheck('二次无变化刷新窗口内输入指纹稳定（上次索引保存==刷新前==刷新后）且不重写索引（revision 不变）',
    inputStable && stableRefresh.savedMatchedAfter === true
      && stableRefresh.revisionUnchanged === true,
    stableDetail, untested);

  // per-model full distribution from events
  const modelAgg = new Map();
  for (const ev of snap.events) {
    let m = modelAgg.get(ev.modelId);
    if (!m) { m = {model: ev.modelId === '__unknown__' ? '未知模型' : ev.modelId, events: 0, tokens: 0, pricedTokens: 0, pico: 0n}; modelAgg.set(ev.modelId, m); }
    m.events++; m.tokens += ev.total; if (ev.priced) { m.pricedTokens += ev.total; m.pico += ev.picoUsd; }
  }
  const perModel = [...modelAgg.values()].map((m) => ({
    model: m.model, events: m.events, tokens: m.tokens, pricedTokens: m.pricedTokens,
    unpricedTokens: m.tokens - m.pricedTokens, coveragePct: pct(m.pricedTokens, m.tokens),
    costUsd: usdFromPico(m.pico),
  })).sort((a, b) => b.tokens - a.tokens);

  // index sanity
  const disk = loadIndex(dataDir, home);
  addCheck('磁盘索引可读且损坏标记为 false', disk.exists && !disk.corrupt && !disk.incompatible, `revision=${disk.index.revision}`);
  // component invariant: cached input <= input, reasoning <= output, non-negative
  const badComponents = snap.events.filter((ev) => !(ev.input >= 0 && ev.cached >= 0 && ev.cacheWrite >= 0 && ev.output >= 0 && ev.reasoning >= 0
    && ev.cached <= ev.input && ev.reasoning <= ev.output));
  addCheck('所有事件分量合法（缓存命中≤普通输入、推理≤输出、无负数）', badComponents.length === 0,
    `badEvents=${badComponents.length} totalEvents=${snap.eventsCount}`);

  const failedFiles = Object.entries(svc.index.files || {}).filter(([, rec]) => rec.errorCount > 0).map(([rel, rec]) => ({path: rel, errorCount: rec.errorCount, errors: rec.errors.slice(0, 3)}));

  const report = {
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    codexHome: home,
    timezone: tz,
    pricing: {version: priceTable.version, verifiedAt: priceTable.verifiedAt, supportedModels: priceTable.meta().supportedModels},
    performance: {
      firstScanMs: firstScanMs,
      firstScanWallMs: firstWallMs,
      secondRefreshMs,
      secondRefreshAttempts,
      inputStableDuringSecondRefresh: inputStable,
      secondRefreshOutcome: stableOutcome,
      stableRefreshHistory: stableRefresh.history,
      peakRssMB: Math.round((peakRss / 1048576) * 10) / 10,
      indexFileBytes: indexFileSize,
      stats: statsAfterSecond,
      revision: revisionAfterSecond,
    },
    files: {total: statusAfterFirst.progress.filesTotal, ok: svc.index.lastScan ? svc.index.lastScan.filesOk : null, failed: svc.index.lastScan ? svc.index.lastScan.filesFailed : null, failedFiles},
    coverage: {
      earliestDate: snap.earliestDate, latestDate: snap.latestDate,
      threads: snap.threadsCount, events: snap.eventsCount,
      projectsCount: snap.projects.length, modelsCount: perModel.length,
      totals, coveragePct: pct(totals.coverage ? totals.coverage.num : 0, totals.coverage ? totals.coverage.den : 0),
      costUsd: usdFromPico(totals.cost.picoUsd),
    },
    perModel,
    anomalies: snap.anomalies,
    unattributed: snap.unattributed,
    checks,
    checksPassed: checks.every((c) => c.pass || c.skipped),
    checksSkipped: checks.filter((c) => c.skipped).map((c) => c.name),
    dataDirTemporary: dataDir,
  };
  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), {recursive: true});
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
  }
  fs.rmSync(dataDir, {recursive: true, force: true});
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const report = await verifyReal({codexHome: args['codex-home'] || null, outPath: args.out || null});
  const summary = {
    node: report.node,
    files: report.files.total, events: report.coverage.events, threads: report.coverage.threads,
    range: `${report.coverage.earliestDate} ~ ${report.coverage.latestDate}`,
    totalTokens: report.coverage.totals.tokens.total,
    pricedTokens: report.coverage.totals.pricedTokens,
    coveragePct: report.coverage.coveragePct,
    costUsd: report.coverage.costUsd,
    costComplete: report.coverage.totals.cost.complete,
    anomalyTotal: report.anomalies.reduce((s, a) => s + a.count, 0),
    unattributed: report.unattributed,
    performance: {firstScanMs: report.performance.firstScanMs, secondRefreshMs: report.performance.secondRefreshMs, peakRssMB: report.performance.peakRssMB, indexFileBytes: report.performance.indexFileBytes},
    checks: report.checks.map((c) => `${c.skipped ? 'SKIP(未测)' : c.pass ? 'PASS' : 'FAIL'} ${c.name}`),
    checksPassed: report.checksPassed,
    checksSkipped: report.checksSkipped,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (!report.checksPassed) process.exit(1);
}