import {
  localMidnightMs, addDaysKey, rangeOfPreset, buildBuckets,
  localDateKeyOf,
} from './time.mjs';
import {
  UNLINKED_PROJECT_ID, UNLINKED_PROJECT_LABEL,
} from '../parse/projects.mjs';
import {
  UNKNOWN_MODEL_ID, UNKNOWN_MODEL_LABEL,
} from '../index/service.mjs';

export const TOP_N = 8;
export const OTHER_ID = '__other__';
export const OTHER_LABEL = '其他';

function newAcc(){
  return {
    events: 0,
    total: 0, input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0,
    unpricedTokens: 0, unpricedEvents: 0,
    pricedTokens: 0, pricedEvents: 0, pico: 0n,
  };
}

function addEvent(acc, ev){
  acc.events++;
  acc.total += ev.total;
  acc.input += ev.input;
  acc.cached += ev.cached;
  acc.cacheWrite += ev.cacheWrite;
  acc.output += ev.output;
  acc.reasoning += ev.reasoning;
  if (ev.priced) {
    acc.pricedTokens += ev.total;
    acc.pricedEvents++;
    acc.pico += ev.picoUsd;
  } else {
    acc.unpricedTokens += ev.total;
    acc.unpricedEvents++;
  }
}

function addAcc(target, src){
  target.events += src.events;
  target.total += src.total;
  target.input += src.input;
  target.cached += src.cached;
  target.cacheWrite += src.cacheWrite;
  target.output += src.output;
  target.reasoning += src.reasoning;
  target.unpricedTokens += src.unpricedTokens;
  target.unpricedEvents += src.unpricedEvents;
  target.pricedTokens += src.pricedTokens;
  target.pricedEvents += src.pricedEvents;
  target.pico += src.pico;
}

export function serializeTotals(acc){
  const hasKnown = acc.pricedEvents > 0;
  const complete = acc.events > 0 && acc.unpricedTokens === 0 && acc.unpricedEvents === 0;
  return {
    events: acc.events,
    tokens: {
      total: acc.total,
      input: acc.input,
      cached: acc.cached,
      cacheWrite: acc.cacheWrite,
      output: acc.output,
      reasoning: acc.reasoning,
      unpricedTokens: acc.unpricedTokens,
    },
    pricedTokens: acc.pricedTokens,
    coverage: acc.total > 0 ? {num: acc.pricedTokens, den: acc.total} : null,
    cost: {
      picoUsd: acc.pico.toString(),
      hasKnown,
      complete,
    },
  };
}

function labelOfProject(snapshot, id){
  if (id === UNLINKED_PROJECT_ID) return UNLINKED_PROJECT_LABEL;
  const p = snapshot.projectById.get(id);
  return p ? p.label : id;
}

function labelOfModel(id){
  return id === UNKNOWN_MODEL_ID ? UNKNOWN_MODEL_LABEL : id;
}

function buildRanking(accMap, labelOf, isOtherPass){
  const rows = [...accMap.entries()].map(([id, acc]) => ({id, acc}));
  rows.sort((a, b) => {
    if (b.acc.total !== a.acc.total) return b.acc.total - a.acc.total;
    const la = labelOf(a.id), lb = labelOf(b.id);
    if (la !== lb) return la < lb ? -1 : 1;
    return 0;
  });
  const out = [];
  if (rows.length <= TOP_N) {
    for (const r of rows) out.push({id: r.id, label: labelOf(r.id), isOther: false, totals: serializeTotals(r.acc)});
    return out;
  }
  for (let i = 0; i < TOP_N; i++) {
    const r = rows[i];
    out.push({id: r.id, label: labelOf(r.id), isOther: false, totals: serializeTotals(r.acc)});
  }
  const other = newAcc();
  for (let i = TOP_N; i < rows.length; i++) addAcc(other, rows[i].acc);
  out.push({id: OTHER_ID, label: OTHER_LABEL, isOther: true, otherCount: rows.length - TOP_N, totals: serializeTotals(other)});
  return out;
}

/**
 * Aggregate the snapshot for a query.
 * opts: {from,to,granularity,projectIds,modelIds}
 * ctx: {tz, today, now}
 */
export function buildSummary(snapshot, opts, ctx){
  const {tz, today} = ctx;
  const {from, to, granularity} = opts;
  const projectSet = opts.projectIds && opts.projectIds.length ? new Set(opts.projectIds) : null;
  const modelSet = opts.modelIds && opts.modelIds.length ? new Set(opts.modelIds) : null;
  const matchDim = (ev) => (!projectSet || projectSet.has(ev.projectId)) && (!modelSet || modelSet.has(ev.modelId));

  const rangeStartMs = localMidnightMs(from, tz);
  const rangeEndMs = localMidnightMs(addDaysKey(to, 1), tz);

  const periods = {
    today: {...rangeOfPreset('today', today), acc: newAcc()},
    thisWeek: {...rangeOfPreset('week', today), acc: newAcc()},
    thisMonth: {...rangeOfPreset('month', today), acc: newAcc()},
  };
  const periodBounds = {};
  for (const [k, p] of Object.entries(periods)) {
    periodBounds[k] = [localMidnightMs(p.from, tz), localMidnightMs(addDaysKey(p.to, 1), tz)];
  }

  const buckets = buildBuckets(from, to, granularity, tz);
  const bucketAccs = buckets.map(() => newAcc());
  const rangeAcc = newAcc();
  const projectMap = new Map();
  const modelMap = new Map();
  const allProjectTokens = new Map();
  const allModelTokens = new Map();
  const unpricedByModel = new Map();

  const events = snapshot.events;
  let bIdx = 0;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    // filter options (all dataset, ignoring range/filters)
    allProjectTokens.set(ev.projectId, (allProjectTokens.get(ev.projectId) || 0) + ev.total);
    allModelTokens.set(ev.modelId, (allModelTokens.get(ev.modelId) || 0) + ev.total);

    if (!matchDim(ev)) continue;

    // natural periods (project/model filters only, independent of range)
    if (ev.ts >= periodBounds.today[0] && ev.ts < periodBounds.today[1]) addEvent(periods.today.acc, ev);
    if (ev.ts >= periodBounds.thisWeek[0] && ev.ts < periodBounds.thisWeek[1]) addEvent(periods.thisWeek.acc, ev);
    if (ev.ts >= periodBounds.thisMonth[0] && ev.ts < periodBounds.thisMonth[1]) addEvent(periods.thisMonth.acc, ev);

    if (ev.ts < rangeStartMs || ev.ts >= rangeEndMs) continue;

    addEvent(rangeAcc, ev);
    let pa = projectMap.get(ev.projectId);
    if (!pa) { pa = newAcc(); projectMap.set(ev.projectId, pa); }
    addEvent(pa, ev);
    let ma = modelMap.get(ev.modelId);
    if (!ma) { ma = newAcc(); modelMap.set(ev.modelId, ma); }
    addEvent(ma, ev);
    if (!ev.priced) {
      unpricedByModel.set(ev.modelId, (unpricedByModel.get(ev.modelId) || 0) + ev.total);
    }

    while (bIdx < buckets.length - 1 && ev.ts >= buckets[bIdx].endMs) bIdx++;
    const b = buckets[bIdx];
    if (b && ev.ts >= b.startMs && ev.ts < b.endMs) addEvent(bucketAccs[bIdx], ev);
  }

  const trend = buckets.map((b, i) => ({
    key: b.key,
    periodStart: b.periodStart,
    periodEnd: b.periodEnd,
    actualStart: b.actualStart,
    actualEnd: b.actualEnd,
    partialStart: b.partialStart,
    partialEnd: b.partialEnd,
    totals: serializeTotals(bucketAccs[i]),
  }));

  const projectOptions = snapshot.projects
    .map((p) => ({id: p.id, label: p.label, totalTokens: allProjectTokens.get(p.id) || 0}))
    .sort((a, b) => b.totalTokens - a.totalTokens || (a.label < b.label ? -1 : 1));
  if (allProjectTokens.has(UNLINKED_PROJECT_ID)) {
    projectOptions.push({id: UNLINKED_PROJECT_ID, label: UNLINKED_PROJECT_LABEL, totalTokens: allProjectTokens.get(UNLINKED_PROJECT_ID)});
  }
  const modelOptions = [...allModelTokens.entries()]
    .map(([id, t]) => ({id, label: labelOfModel(id), totalTokens: t}))
    .sort((a, b) => b.totalTokens - a.totalTokens || (a.label < b.label ? -1 : 1));

  const anomalies = (snapshot.anomalies || []).map((a) => ({type: a.type, count: a.count, tokens: a.tokens}));
  const anomalyTotalCount = anomalies.reduce((s, a) => s + a.count, 0);

  const unpricedModels = [...unpricedByModel.entries()]
    .map(([id, tokens]) => ({model: id, label: labelOfModel(id), tokens}))
    .sort((a, b) => b.tokens - a.tokens);

  const detailSameAsTrend = trend;

  return {
    range: {from, to, days: buckets.length},
    granularity,
    naturalPeriods: {
      today: {from: periods.today.from, to: periods.today.to, totals: serializeTotals(periods.today.acc)},
      thisWeek: {from: periods.thisWeek.from, to: periods.thisWeek.to, totals: serializeTotals(periods.thisWeek.acc)},
      thisMonth: {from: periods.thisMonth.from, to: periods.thisMonth.to, totals: serializeTotals(periods.thisMonth.acc)},
    },
    totals: serializeTotals(rangeAcc),
    trend,
    detail: detailSameAsTrend,
    rankings: {
      projects: buildRanking(projectMap, (id) => labelOfProject(snapshot, id)),
      models: buildRanking(modelMap, labelOfModel),
    },
    filterOptions: {projects: projectOptions, models: modelOptions},
    coverage: {
      earliestDate: snapshot.earliestDate,
      latestDate: snapshot.latestDate,
      threads: snapshot.threadsCount,
      events: snapshot.eventsCount,
      anomalies,
      anomalyTotalCount,
      unattributed: snapshot.unattributed,
      unpricedModels,
      priceTable: snapshot.priceTableMeta,
    },
  };
}