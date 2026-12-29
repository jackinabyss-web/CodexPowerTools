import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDaysKey, weekStartKey, monthEndKey, computeRange, formatTokens, formatCompactTokens,
  formatPercent, picoToDecimalString, formatPicoExact, formatUsdView, formatDateTime,
  breakdownOf, periodLabel, periodTitle, compareByMetric, metricValueNumber,
} from '../web/js/format.js';
import {
  DEFAULT_PREFS, normalizePrefs, toggleId, rangeTitle, sortRankingRows, nextSortState,
} from '../web/js/state.js';
import {computeChartGeometry} from '../web/js/chart.js';

test('format: tokens, percent and date helpers', () => {
  assert.equal(formatTokens(1234567), '1,234,567');
  assert.equal(formatTokens(0), '0');
  assert.equal(formatCompactTokens(99), '99');
  assert.equal(formatCompactTokens(999), '9.99百');
  assert.equal(formatCompactTokens(1234), '1.23千');
  assert.equal(formatCompactTokens(9999), '1万');
  assert.equal(formatCompactTokens(12345), '1.23万');
  assert.equal(formatCompactTokens(15216314), '1521.63万');
  assert.equal(formatCompactTokens(40655094), '4065.51万');
  assert.equal(formatCompactTokens(535813525), '5.36亿');
  assert.equal(formatCompactTokens(99999999), '1亿');
  assert.equal(formatCompactTokens(250000000), '2.5亿');
  assert.equal(formatPercent(3300, 4000), '82.5%');
  assert.equal(formatPercent(100, 100), '100%');
  assert.equal(formatPercent(0, 100), '0%');
  assert.equal(formatPercent(1, 10000), '<0.1%');
  assert.equal(formatPercent(1, 0), '—');
  assert.equal(addDaysKey('2026-05-31', 1), '2026-06-01');
  assert.equal(weekStartKey('2026-06-01'), '2026-06-01');
  assert.equal(weekStartKey('2026-06-07'), '2026-06-01');
  assert.equal(monthEndKey('2026-06-01'), '2026-06-30');
  assert.equal(formatDateTime('2026-05-31T16:00:00.000Z', 'Asia/Shanghai'), '06-01 00:00');
  assert.equal(formatDateTime('2026-06-01T01:30:00.000Z', 'Asia/Shanghai'), '06-01 09:30');
  assert.equal(formatDateTime(null, 'Asia/Shanghai'), '—');
});

test('format: picoUSD decimal rounding and exact display', () => {
  assert.equal(picoToDecimalString('30200000000', 4), '0.0302');
  assert.equal(picoToDecimalString('30200000000', 2), '0.03');
  assert.equal(picoToDecimalString('19000000000', 4), '0.0190');
  assert.equal(picoToDecimalString('9999000000', 2), '0.01'); // half-up at 2 decimals
  assert.equal(picoToDecimalString('12345678901234', 2), '12.35');
  assert.equal(formatPicoExact('30200000000', 6), '0.0302');
  assert.equal(formatPicoExact('1400000', 8), '0.0000014');
  assert.equal(formatPicoExact('12345678901234', 6), '12.345679');
});

const totalsOf = ({total = 0, pricedTokens = 0, pico = '0', hasKnown = false, complete = false, events = 1}) => ({
  events,
  tokens: {total, input: total, cached: 0, cacheWrite: 0, output: 0, reasoning: 0, unpricedTokens: total - pricedTokens},
  pricedTokens,
  coverage: total > 0 ? {num: pricedTokens, den: total} : null,
  cost: {picoUsd: pico, hasKnown, complete},
});

test('format: USD display rules (empty, unpriced, small, normal, partial)', () => {
  // empty range
  let v = formatUsdView(totalsOf({total: 0, events: 0}));
  assert.equal(v.text, '—');
  // all unpriced: never shows $
  v = formatUsdView(totalsOf({total: 700, pricedTokens: 0, pico: '0', hasKnown: false, complete: false}));
  assert.equal(v.text, '未估价');
  assert.ok(!v.text.includes('$'));
  // small positive
  v = formatUsdView(totalsOf({total: 100, pricedTokens: 100, pico: '1400000', hasKnown: true, complete: true}));
  assert.equal(v.text, '< $0.01');
  assert.equal(v.kind, 'small');
  assert.ok(v.title.includes('0.0000014'));
  // zero known complete
  v = formatUsdView(totalsOf({total: 100, pricedTokens: 100, pico: '0', hasKnown: true, complete: true}));
  assert.equal(v.text, '$0.00');
  // normal (< $1 -> 4 decimals, >= $1 -> 2 decimals)
  v = formatUsdView(totalsOf({total: 2800, pricedTokens: 2800, pico: '19000000000', hasKnown: true, complete: true}));
  assert.equal(v.text, '$0.0190');
  v = formatUsdView(totalsOf({total: 1e6, pricedTokens: 1e6, pico: '12345678901234', hasKnown: true, complete: true}));
  assert.equal(v.text, '$12.35');
  assert.equal(v.title, '精确值 $12.3456789');
  // partial
  v = formatUsdView(totalsOf({total: 4000, pricedTokens: 3300, pico: '30200000000', hasKnown: true, complete: false}));
  assert.equal(v.text, '已知部分约 $0.0302');
  assert.equal(v.coverageText, '82.5%');
  assert.equal(v.kind, 'partial');
});

test('state: ranges, prefs normalization, toggling, sorting and range titles', () => {
  const today = '2026-06-01'; // Monday
  assert.deepEqual(computeRange({rangeMode: '30d'}, today), {from: '2026-05-03', to: '2026-06-01'});
  assert.deepEqual(computeRange({rangeMode: 'today'}, today), {from: '2026-06-01', to: '2026-06-01'});
  assert.deepEqual(computeRange({rangeMode: 'week'}, today), {from: '2026-06-01', to: '2026-06-07'});
  assert.deepEqual(computeRange({rangeMode: 'month'}, today), {from: '2026-06-01', to: '2026-06-30'});
  assert.deepEqual(computeRange({rangeMode: 'custom', customFrom: '2026-05-01', customTo: '2026-05-10'}, today), {from: '2026-05-01', to: '2026-05-10'});
  assert.deepEqual(computeRange({rangeMode: 'custom', customFrom: '2026-05-10', customTo: '2026-05-01'}, today), {from: '2026-05-03', to: '2026-06-01'});

  const prefs = normalizePrefs({rangeMode: 'custom', customFrom: '2026-05-01', customTo: '2026-05-02', granularity: 'week', metric: 'usd', sortBy: 'usd', projectIds: ['a', 'a', 'b', 3], modelIds: ['m'], junk: 1});
  assert.equal(prefs.rangeMode, 'custom');
  assert.deepEqual(prefs.projectIds, ['a', 'b']);
  assert.deepEqual(prefs.modelIds, ['m']);
  assert.equal(prefs.granularity, 'week');
  assert.equal(prefs.junk, undefined);
  assert.equal(normalizePrefs({granularity: 'year'}).granularity, 'day');
  assert.deepEqual(DEFAULT_PREFS.projectIds, []);

  assert.deepEqual(toggleId(['a'], 'b'), ['a', 'b']);
  assert.deepEqual(toggleId(['a', 'b'], 'a'), ['b']);
  assert.deepEqual(nextSortState('tokens', 'desc', 'tokens'), {sortBy: 'tokens', dir: 'asc'});
  assert.deepEqual(nextSortState('tokens', 'desc', 'usd'), {sortBy: 'usd', dir: 'desc'});

  assert.equal(rangeTitle({rangeMode: 'month'}, {from: '2026-06-01', to: '2026-06-30'}), '本月（2026-06-01 ~ 2026-06-30）');
  assert.equal(rangeTitle({rangeMode: 'custom'}, {from: '2026-05-01', to: '2026-05-10'}), '自定义范围（2026-05-01 ~ 2026-05-10）');
  assert.equal(rangeTitle({rangeMode: '30d'}, {from: '2026-05-03', to: '2026-06-01'}), '近 30 天（2026-05-03 ~ 2026-06-01）');

  const rows = [
    {id: '1', label: '甲', isOther: false, totals: totalsOf({total: 100, pricedTokens: 100, pico: '100', hasKnown: true, complete: true})},
    {id: '__other__', label: '其他', isOther: true, totals: totalsOf({total: 500, pricedTokens: 500, pico: '500', hasKnown: true, complete: true})},
    {id: '2', label: '乙', isOther: false, totals: totalsOf({total: 300, pricedTokens: 300, pico: '300', hasKnown: true, complete: true})},
  ];
  assert.deepEqual(sortRankingRows(rows, 'tokens', 'desc', compareByMetric).map((r) => r.label), ['乙', '甲', '其他']);
  assert.deepEqual(sortRankingRows(rows, 'tokens', 'asc', compareByMetric).map((r) => r.label), ['甲', '乙', '其他']);
});

test('format: period labels, breakdown and chart geometry', () => {
  const partialWeek = {key: '2026-06-01', periodStart: '2026-06-01', periodEnd: '2026-06-07', actualStart: '2026-06-01', actualEnd: '2026-06-03', partialStart: false, partialEnd: true};
  assert.equal(periodLabel(partialWeek, 'week'), '06-01~06-03');
  assert.ok(periodTitle(partialWeek, 'week').includes('实际 2026-06-01 ~ 2026-06-03'));
  const fullMonth = {key: '2026-06', periodStart: '2026-06-01', periodEnd: '2026-06-30', actualStart: '2026-06-01', actualEnd: '2026-06-30', partialStart: false, partialEnd: false};
  assert.equal(periodLabel(fullMonth, 'month'), '2026-06');
  assert.equal(periodTitle(fullMonth, 'month'), '2026-06-01 ~ 2026-06-30');

  const bd = breakdownOf({tokens: {input: 2000, cached: 500, cacheWrite: 100, output: 300, reasoning: 50, unpricedTokens: 700}});
  assert.deepEqual(bd, {normalInput: 1400, cached: 500, cacheWrite: 100, output: 300, reasoning: 50, unpriced: 700});

  const buckets = [
    {key: 'a', totals: totalsOf({total: 100, pricedTokens: 100, pico: '10000000000', hasKnown: true, complete: true, events: 1})},
    {key: 'b', totals: totalsOf({total: 300, pricedTokens: 300, pico: '30000000000', hasKnown: true, complete: true, events: 1})},
  ];
  const geo = computeChartGeometry(buckets, 'tokens', 720, 230);
  assert.equal(geo.max, 300);
  assert.equal(geo.bars.length, 2);
  assert.equal(geo.bars[1].h, geo.innerH);
  assert.ok(geo.bars[0].h < geo.bars[1].h && geo.bars[0].h > 0);
  assert.ok(geo.bars[0].x < geo.bars[1].x);
  assert.equal(geo.bars[0].baseY === undefined ? geo.baseY : geo.bars[0].baseY, geo.baseY);
  const geoUsd = computeChartGeometry(buckets, 'usd', 720, 230);
  assert.ok(Math.abs(geoUsd.max - 0.03) < 1e-12);
  assert.equal(metricValueNumber(buckets[1].totals, 'tokens'), 300);
});
