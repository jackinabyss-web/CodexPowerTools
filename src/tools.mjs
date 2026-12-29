import {
  isValidDateKey, daysBetweenInclusive, localDateKeyOf, rangeOfPreset,
} from './query/time.mjs';
import {buildSummary} from './query/aggregate.mjs';
import {validatePrefs, readPrefs, writePrefs} from './index/store.mjs';

export class ToolError extends Error {
  constructor(message, code = 'INVALID_ARGUMENTS'){
    super(message);
    this.code = code;
  }
}

const SUMMARY_KEYS = new Set(['from', 'to', 'granularity', 'projectIds', 'modelIds', 'checkUpdates']);

function validateIdArray(v, name){
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new ToolError(`${name} 必须是字符串数组`);
  if (v.length > 200) throw new ToolError(`${name} 超过 200 项上限`);
  const out = [];
  const seen = new Set();
  for (const x of v) {
    if (typeof x !== 'string' || !x || x.length > 160) throw new ToolError(`${name} 含非法元素`);
    if (!seen.has(x)) { seen.add(x); out.push(x); }
  }
  return out;
}

export function validateSummaryArgs(args, today){
  if (args === undefined || args === null) args = {};
  if (typeof args !== 'object' || Array.isArray(args)) throw new ToolError('参数必须是一个对象');
  for (const k of Object.keys(args)) {
    if (!SUMMARY_KEYS.has(k)) throw new ToolError(`不支持的参数：${k}`);
  }
  const hasFrom = args.from !== undefined && args.from !== null;
  const hasTo = args.to !== undefined && args.to !== null;
  if (hasFrom !== hasTo) throw new ToolError('from 与 to 必须同时提供');
  let from, to;
  if (hasFrom) {
    if (typeof args.from !== 'string' || !isValidDateKey(args.from)) throw new ToolError('from 必须是有效的 YYYY-MM-DD 日期');
    if (typeof args.to !== 'string' || !isValidDateKey(args.to)) throw new ToolError('to 必须是有效的 YYYY-MM-DD 日期');
    if (args.from > args.to) throw new ToolError('开始日期不能晚于结束日期');
    const span = daysBetweenInclusive(args.from, args.to);
    if (!Number.isFinite(span) || span > 3660) throw new ToolError('日期范围不能超过 10 年');
    from = args.from;
    to = args.to;
  } else {
    const r = rangeOfPreset('30d', today);
    from = r.from;
    to = r.to;
  }
  const granularity = args.granularity === undefined ? 'day' : args.granularity;
  if (!['day', 'week', 'month'].includes(granularity)) throw new ToolError('granularity 必须是 day、week 或 month');
  const projectIds = validateIdArray(args.projectIds, 'projectIds');
  const modelIds = validateIdArray(args.modelIds, 'modelIds');
  const checkUpdates = args.checkUpdates === undefined ? true : args.checkUpdates;
  if (typeof checkUpdates !== 'boolean') throw new ToolError('checkUpdates 必须是布尔值');
  return {from, to, granularity, projectIds, modelIds, checkUpdates};
}

export function createTools(service, {maxWaitMs = 2500} = {}){
  const dataDir = service.dataDir;

  async function getUsageSummary(args){
    const nowMs = service.now();
    const tz = service.tz;
    const today = localDateKeyOf(nowMs, tz);
    const params = validateSummaryArgs(args, today);

    if (params.checkUpdates) {
      // First scan: kick off asynchronously and return immediately with scanning status.
      // Subsequent refreshes: wait briefly for the incremental stat check.
      const wait = service.lastSuccessAt ? maxWaitMs : 0;
      await service.ensureFresh({checkUpdates: true, maxWaitMs: wait, reason: 'get_usage_summary'});
    }

    const status = service.getStatus();
    const snapshot = service.getSnapshot();
    const summary = buildSummary(snapshot, {
      from: params.from, to: params.to, granularity: params.granularity,
      projectIds: params.projectIds, modelIds: params.modelIds,
    }, {tz, today, now: nowMs});

    const ls = service.index && service.index.lastScan ? service.index.lastScan : null;
    const scanning = status.status === 'scanning';
    const scanPayload = {
      status: status.status,
      partial: scanning || status.partial || !service.lastSuccessAt,
      progress: status.progress,
      lastSuccessAt: status.lastSuccessAt,
      durationMs: status.durationMs,
      files: {
        total: ls ? ls.filesTotal : 0,
        ok: ls ? ls.filesOk : 0,
        failed: ls ? ls.filesFailed : 0,
        unchanged: ls ? ls.unchanged : 0,
        changed: ls ? ls.changed : 0,
      },
      lastError: status.lastError,
      anomalies: {
        total: summary.coverage.anomalyTotalCount,
        byType: summary.coverage.anomalies,
        unattributed: summary.coverage.unattributed,
      },
    };

    return {
      generatedAt: new Date(nowMs).toISOString(),
      timezone: tz,
      today,
      scan: scanPayload,
      ...summary,
      prefs: readPrefs(dataDir),
    };
  }

  async function getUsageStatus(){
    const status = service.getStatus();
    return {
      generatedAt: new Date(service.now()).toISOString(),
      timezone: service.tz,
      scan: status,
      revision: status.revision,
      schemaVersion: status.schemaVersion,
      indexerVersion: status.indexerVersion,
    };
  }

  async function setUsagePrefs(args){
    const prefs = validatePrefs(args);
    writePrefs(dataDir, prefs);
    return {prefs};
  }

  return {getUsageSummary, getUsageStatus, setUsagePrefs};
}