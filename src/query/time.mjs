/**
 * Timezone-aware date helpers. All boundaries are computed in the local
 * timezone (default: runtime timezone, overridable with POWERTOOLS_TZ) using
 * Intl formatting plus calendar-component arithmetic (DST safe).
 * Natural weeks start on Monday; months start on day 1.
 */

const fmtCache = new Map();

function formatter(tz){
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hour12: false,
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export function resolveTimezone(explicit){
  if (typeof explicit === 'string' && explicit) return explicit;
  if (typeof process.env.POWERTOOLS_TZ === 'string' && process.env.POWERTOOLS_TZ) return process.env.POWERTOOLS_TZ;
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function pad2(n){ return String(n).padStart(2, '0'); }

export function localParts(ts, tz){
  const parts = formatter(tz).formatToParts(new Date(ts));
  const map = {};
  for (const p of parts) if (p.type !== 'literal') map[p.type] = p.value;
  let hour = Number(map.hour);
  if (hour === 24) hour = 0;
  return {year: Number(map.year), month: Number(map.month), day: Number(map.day), hour, minute: Number(map.minute), second: Number(map.second)};
}

export function dateKeyFromParts(p){
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

export function localDateKeyOf(ts, tz){
  return dateKeyFromParts(localParts(ts, tz));
}

export function parseDateKey(key){
  if (typeof key !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  return {year, month, day};
}

export function isValidDateKey(key){ return parseDateKey(key) !== null; }

function tzOffsetMs(ts, tz){
  const p = localParts(ts, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const sec = Math.floor(ts / 1000) * 1000;
  return asUtc - sec;
}

/** Epoch ms of local midnight (00:00:00.000) for a YYYY-MM-DD date key in tz. */
export function localMidnightMs(dateKey, tz){
  const p = parseDateKey(dateKey);
  if (!p) return NaN;
  const guess = Date.UTC(p.year, p.month - 1, p.day, 0, 0, 0);
  let off = tzOffsetMs(guess, tz);
  let cand = guess - off;
  const off2 = tzOffsetMs(cand, tz);
  if (off2 !== off) cand = guess - off2;
  return cand;
}

export function addDaysKey(key, n){
  const p = parseDateKey(key);
  if (!p) return null;
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + n));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function dayOfWeek(key){
  const p = parseDateKey(key);
  if (!p) return NaN;
  return new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay(); // 0=Sun..6=Sat
}

export function weekStartKey(key){
  const dow = dayOfWeek(key);
  return addDaysKey(key, -((dow + 6) % 7));
}
export function weekEndKey(key){ return addDaysKey(weekStartKey(key), 6); }
export function monthStartKey(key){
  const p = parseDateKey(key);
  return p ? `${p.year}-${pad2(p.month)}-01` : null;
}
export function monthEndKey(key){
  const p = parseDateKey(key);
  if (!p) return null;
  const d = new Date(Date.UTC(p.year, p.month, 0)); // last day of month
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function daysBetweenInclusive(from, to){
  const a = parseDateKey(from), b = parseDateKey(to);
  if (!a || !b) return NaN;
  const ua = Date.UTC(a.year, a.month - 1, a.day);
  const ub = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((ub - ua) / 86400000) + 1;
}

export function compareDateKeys(a, b){ return a < b ? -1 : a > b ? 1 : 0; }

export function rangeOfPreset(mode, today){
  switch (mode) {
    case 'today': return {from: today, to: today};
    case 'week': return {from: weekStartKey(today), to: weekEndKey(today)};
    case 'month': return {from: monthStartKey(today), to: monthEndKey(today)};
    case '30d': return {from: addDaysKey(today, -29), to: today};
    default: return {from: addDaysKey(today, -29), to: today};
  }
}

export function buildBuckets(from, to, granularity, tz){
  const buckets = [];
  if (granularity === 'day') {
    let k = from;
    while (k <= to) {
      buckets.push({
        key: k, periodStart: k, periodEnd: k,
        actualStart: k, actualEnd: k,
        partialStart: false, partialEnd: false,
        startMs: localMidnightMs(k, tz),
        endMs: localMidnightMs(addDaysKey(k, 1), tz),
      });
      k = addDaysKey(k, 1);
    }
    return buckets;
  }
  if (granularity === 'week') {
    let start = weekStartKey(from);
    while (start <= to) {
      const end = weekEndKey(start);
      const actualStart = start < from ? from : start;
      const actualEnd = end > to ? to : end;
      buckets.push({
        key: start, periodStart: start, periodEnd: end,
        actualStart, actualEnd,
        partialStart: actualStart !== start, partialEnd: actualEnd !== end,
        startMs: localMidnightMs(start, tz),
        endMs: localMidnightMs(addDaysKey(end, 1), tz),
      });
      start = addDaysKey(start, 7);
    }
    return buckets;
  }
  if (granularity === 'month') {
    let start = monthStartKey(from);
    while (start <= to) {
      const end = monthEndKey(start);
      const actualStart = start < from ? from : start;
      const actualEnd = end > to ? to : end;
      buckets.push({
        key: start.slice(0, 7), periodStart: start, periodEnd: end,
        actualStart, actualEnd,
        partialStart: actualStart !== start, partialEnd: actualEnd !== end,
        startMs: localMidnightMs(start, tz),
        endMs: localMidnightMs(addDaysKey(end, 1), tz),
      });
      const p = parseDateKey(start);
      const nextMonth = new Date(Date.UTC(p.year, p.month, 1));
      start = `${nextMonth.getUTCFullYear()}-${pad2(nextMonth.getUTCMonth() + 1)}-01`;
    }
    return buckets;
  }
  throw new Error(`unsupported granularity: ${granularity}`);
}