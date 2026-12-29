// Pure state helpers (no DOM).

export const DEFAULT_PREFS = Object.freeze({
  rangeMode: '30d',
  customFrom: null,
  customTo: null,
  granularity: 'day',
  metric: 'tokens',
  sortBy: 'tokens',
  projectIds: [],
  modelIds: [],
});

const RANGE_MODES = ['30d', 'today', 'week', 'month', 'custom'];
const GRANULARITIES = ['day', 'week', 'month'];
const METRICS = ['tokens', 'usd'];

export function normalizePrefs(input){
  const out = {...DEFAULT_PREFS, projectIds: [], modelIds: []};
  if (!input || typeof input !== 'object') return out;
  if (RANGE_MODES.includes(input.rangeMode)) out.rangeMode = input.rangeMode;
  if (typeof input.customFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.customFrom)) out.customFrom = input.customFrom;
  if (typeof input.customTo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.customTo)) out.customTo = input.customTo;
  if (out.rangeMode === 'custom' && (!out.customFrom || !out.customTo || out.customFrom > out.customTo)) out.rangeMode = '30d';
  if (GRANULARITIES.includes(input.granularity)) out.granularity = input.granularity;
  if (METRICS.includes(input.metric)) out.metric = input.metric;
  if (METRICS.includes(input.sortBy)) out.sortBy = input.sortBy;
  out.projectIds = Array.isArray(input.projectIds) ? [...new Set(input.projectIds.filter((x) => typeof x === 'string' && x))].slice(0, 200) : [];
  out.modelIds = Array.isArray(input.modelIds) ? [...new Set(input.modelIds.filter((x) => typeof x === 'string' && x))].slice(0, 200) : [];
  return out;
}

export function toggleId(list, id){
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

export function rangeTitle(prefs, range){
  switch (prefs.rangeMode) {
    case 'today': return `今日（${range.from}）`;
    case 'week': return `本周（${range.from} ~ ${range.to}）`;
    case 'month': return `本月（${range.from} ~ ${range.to}）`;
    case 'custom': return `自定义范围（${range.from} ~ ${range.to}）`;
    case '30d':
    default: return `近 30 天（${range.from} ~ ${range.to}）`;
  }
}

export function isNaturalPeriodMode(mode){
  return mode === 'today' || mode === 'week' || mode === 'month';
}

// Sort ranking rows client-side; "其他" always stays last.
export function sortRankingRows(rows, sortBy, dir, compareFn){
  const factor = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (a.isOther !== b.isOther) return a.isOther ? 1 : -1;
    const c = compareFn(a.totals, b.totals, sortBy);
    if (c !== 0) return c * factor;
    return String(a.label).localeCompare(String(b.label), 'zh-CN');
  });
}

export function nextSortState(currentSortBy, currentDir, clickedMetric){
  if (currentSortBy === clickedMetric) return {sortBy: clickedMetric, dir: currentDir === 'desc' ? 'asc' : 'desc'};
  return {sortBy: clickedMetric, dir: 'desc'};
}