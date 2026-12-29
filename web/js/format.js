// Pure formatting and date helpers. Kept free of DOM/statistics so the panel
// can be re-skinned independently.

export function pad2(n){ return String(n).padStart(2, '0'); }

export function parseDateKey(key){
  if (typeof key !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return {year, month, day};
}
export function isValidDateKey(key){ return parseDateKey(key) !== null; }

export function addDaysKey(key, n){
  const p = parseDateKey(key);
  if (!p) return key;
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + n));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}
export function dayOfWeek(key){
  const p = parseDateKey(key);
  if (!p) return 0;
  return new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
}
export function weekStartKey(key){ return addDaysKey(key, -((dayOfWeek(key) + 6) % 7)); }
export function weekEndKey(key){ return addDaysKey(weekStartKey(key), 6); }
export function monthStartKey(key){
  const p = parseDateKey(key);
  return p ? `${p.year}-${pad2(p.month)}-01` : key;
}
export function monthEndKey(key){
  const p = parseDateKey(key);
  if (!p) return key;
  const d = new Date(Date.UTC(p.year, p.month, 0));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}
export function localTodayKey(date = new Date()){
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

// Resolve the selected date range from prefs + "today" (relative dates are
// always recalculated on load; custom range keeps explicit dates).
export function computeRange(prefs, today){
  switch (prefs.rangeMode) {
    case 'today': return {from: today, to: today};
    case 'week': return {from: weekStartKey(today), to: weekEndKey(today)};
    case 'month': return {from: monthStartKey(today), to: monthEndKey(today)};
    case 'custom':
      if (prefs.customFrom && prefs.customTo && prefs.customFrom <= prefs.customTo) return {from: prefs.customFrom, to: prefs.customTo};
      return {from: addDaysKey(today, -29), to: today};
    case '30d':
    default:
      return {from: addDaysKey(today, -29), to: today};
  }
}

export function formatTokens(n){
  const v = Number(n);
  if (!Number.isFinite(v)) return '0';
  return Math.round(v).toLocaleString('zh-CN');
}

const tokenUnits = [[100,'百'], [1000,'千'], [10000,'万'], [1e8,'亿']];
export function formatCompactTokens(n, digits = 2){
  const v = Math.round(Number(n));
  if (!Number.isFinite(v) || v < 100) return formatTokens(v);
  const scale = 10 ** digits;
  for (const [i, [divisor, suffix]] of tokenUnits.entries()) {
    const value = Math.round(v * scale / divisor) / scale;
    if (!tokenUnits[i + 1] || value * divisor < tokenUnits[i + 1][0]) return value + suffix;
  }
}

export function tokenDisplay(n){
  const title = formatTokens(n) + ' Token';
  return {text: formatCompactTokens(n), title, 'aria-label': title};
}

export function formatPercent(num, den){
  if (!den || den <= 0) return '—';
  const pct = (Number(num) / Number(den)) * 100;
  if (pct > 0 && pct < 0.1) return '<0.1%';
  let s = pct.toFixed(1);
  if (s.endsWith('.0')) s = s.slice(0, -2);
  return `${s}%`;
}

// picoUSD integer string -> decimal USD string with half-up rounding.
export function picoToDecimalString(picoInput, decimals = 2){
  let pico = typeof picoInput === 'bigint' ? picoInput : BigInt(picoInput || '0');
  const neg = pico < 0n;
  if (neg) pico = -pico;
  const d = Math.max(0, Math.min(12, decimals));
  if (d < 12) {
    const drop = 10n ** BigInt(12 - d);
    pico = ((pico + drop / 2n) / drop) * drop;
  }
  const whole = pico / 1000000000000n;
  let frac = (pico % 1000000000000n).toString().padStart(12, '0');
  if (d < 12) frac = frac.slice(0, d);
  const s = d > 0 ? `${whole}.${frac}` : `${whole}`;
  return (neg ? '-' : '') + s;
}

export function formatPicoExact(picoInput, maxDecimals = 8){
  let pico = typeof picoInput === 'bigint' ? picoInput : BigInt(picoInput || '0');
  const neg = pico < 0n;
  if (neg) pico = -pico;
  let s = picoToDecimalString(pico, maxDecimals);
  if (s.includes('.')) {
    const [w, f0] = s.split('.');
    let f = f0.replace(/0+$/, '');
    if (f.length < 2) f = f.padEnd(2, '0');
    s = f ? `${w}.${f}` : w;
  }
  return (neg ? '-' : '') + s;
}

/**
 * USD display rules:
 *  - no records -> '—'
 *  - all unpriced -> '未估价' (never shows $)
 *  - complete: $0.00 | < $0.01 (small positive) | $X.XXXX (< $1) | $X.XX
 *  - partial: '已知部分约 $X' + coverage
 * Returns {text, title, kind, coverageText}.
 */
export function formatUsdView(totals){
  if (!totals || !totals.tokens) return {text: '—', title: '', kind: 'empty', coverageText: ''};
  const total = totals.tokens.total || 0;
  if (total <= 0) return {text: '—', title: '该范围没有用量记录', kind: 'empty', coverageText: ''};
  const cost = totals.cost || {};
  const pico = BigInt(cost.picoUsd || '0');
  const covText = totals.coverage ? formatPercent(totals.coverage.num, totals.coverage.den) : '—';
  if (!cost.hasKnown) {
    return {text: '未估价', title: '所选范围没有可估价的 Token', kind: 'unpriced', coverageText: covText};
  }
  const fmtAmount = (p) => {
    if (p <= 0n) return '$0.00';
    if (p < 10000000000n) return '< $0.01';
    if (p < 1000000000000n) return `$${picoToDecimalString(p, 4)}`;
    return `$${picoToDecimalString(p, 2)}`;
  };
  const title = `精确值 $${formatPicoExact(pico, 8)}`;
  if (cost.complete) {
    const text = fmtAmount(pico);
    return {text, title, kind: pico > 0n && pico < 10000000000n ? 'small' : 'known', coverageText: covText};
  }
  return {
    text: `已知部分约 ${fmtAmount(pico)}`,
    title: `精确已估价部分 $${formatPicoExact(pico, 8)} · 覆盖率 ${covText}`,
    kind: 'partial',
    coverageText: covText,
  };
}

export function formatDateTime(iso, tz){
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  try {
    const parts = new Intl.DateTimeFormat('zh-CN', {
      timeZone: tz || undefined, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(d);
    const m = {};
    for (const p of parts) if (p.type !== 'literal') m[p.type] = p.value;
    const h = m.hour === '24' ? '00' : m.hour;
    return `${m.month}-${m.day} ${h}:${m.minute}`;
  } catch {
    return d.toISOString().slice(5, 16).replace('T', ' ');
  }
}

export function formatTimeHM(iso, tz){
  return formatDateTime(iso, tz).split(' ').pop();
}

// Breakdown of a totals object into the categories shown in detail rows.
export function breakdownOf(totals){
  const t = (totals && totals.tokens) || {};
  const input = t.input || 0;
  const cached = t.cached || 0;
  const cacheWrite = t.cacheWrite || 0;
  const output = t.output || 0;
  const reasoning = t.reasoning || 0;
  const unpriced = t.unpricedTokens || 0;
  const normalInput = Math.max(0, input - cached - cacheWrite);
  return {normalInput, cached, cacheWrite, output, reasoning, unpriced};
}

export function periodLabel(bucket, granularity){
  if (granularity === 'day') return bucket.actualStart.slice(5);
  if (bucket.partialStart || bucket.partialEnd) return `${bucket.actualStart.slice(5)}~${bucket.actualEnd.slice(5)}`;
  if (granularity === 'week') return `${bucket.periodStart.slice(5)} 周`;
  return bucket.key;
}

export function periodTitle(bucket, granularity){
  if (granularity === 'day') return bucket.actualStart;
  const natural = `${bucket.periodStart} ~ ${bucket.periodEnd}`;
  if (bucket.partialStart || bucket.partialEnd) {
    return `实际 ${bucket.actualStart} ~ ${bucket.actualEnd}（自然周期 ${natural}）`;
  }
  return natural;
}

export function metricValueNumber(totals, metric){
  if (!totals) return 0;
  if (metric === 'usd') return Number(BigInt((totals.cost && totals.cost.picoUsd) || '0')) / 1e12;
  return totals.tokens ? totals.tokens.total : 0;
}

export function compareByMetric(aTotals, bTotals, metric){
  if (metric === 'usd') {
    const a = BigInt((aTotals.cost && aTotals.cost.picoUsd) || '0');
    const b = BigInt((bTotals.cost && bTotals.cost.picoUsd) || '0');
    return a < b ? -1 : a > b ? 1 : 0;
  }
  const a = (aTotals.tokens && aTotals.tokens.total) || 0;
  const b = (bTotals.tokens && bTotals.tokens.total) || 0;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sharePercent(rowTotals, totalTotals, metric){
  if (!totalTotals) return '—';
  if (metric === 'usd') {
    const den = BigInt((totalTotals.cost && totalTotals.cost.picoUsd) || '0');
    if (den <= 0n) return '—';
    const num = BigInt((rowTotals.cost && rowTotals.cost.picoUsd) || '0');
    const pct = (Number(num) / Number(den)) * 100;
    if (pct > 0 && pct < 0.1) return '<0.1%';
    let s = pct.toFixed(1);
    if (s.endsWith('.0')) s = s.slice(0, -2);
    return `${s}%`;
  }
  return formatPercent(rowTotals.tokens.total, totalTotals.tokens.total);
}
