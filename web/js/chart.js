// Inline SVG chart helpers. computeBars is pure and unit-tested.
import {
  metricValueNumber, formatTokens, formatCompactTokens, periodLabel, periodTitle,
  formatUsdView, formatPercent, breakdownOf,
} from './format.js';

export function computeChartGeometry(buckets, metric, width = 720, height = 220, padding = {left: 44, right: 12, top: 14, bottom: 34}){
  const values = buckets.map((b) => metricValueNumber(b.totals, metric));
  let max = 0;
  for (const v of values) if (v > max) max = v;
  const innerW = Math.max(10, width - padding.left - padding.right);
  const innerH = Math.max(10, height - padding.top - padding.bottom);
  const n = Math.max(1, buckets.length);
  const slot = innerW / n;
  const barW = Math.min(24, slot * 0.57);
  const bars = buckets.map((b, i) => {
    const v = values[i];
    const h = max > 0 ? (v / max) * innerH : 0;
    const x = padding.left + slot * i + (slot - barW) / 2;
    const y = padding.top + innerH - h;
    const total = (b.totals.tokens && b.totals.tokens.total) || 0;
    const hasKnown = !!(b.totals.cost && b.totals.cost.hasKnown);
    return {
      index: i, x, y, w: barW, h, slotX: padding.left + slot * i, slotW: slot,
      value: v, total, hasKnown,
      unpriced: total > 0 && !hasKnown,
      partial: !!(b.partialStart || b.partialEnd),
      empty: total <= 0,
    };
  });
  return {width, height, padding, innerW, innerH, max, slot, barW, bars, baseY: padding.top + innerH};
}

export function chartAriaLabel(bucket, granularity){
  const usd = formatUsdView(bucket.totals);
  const t = bucket.totals.tokens;
  return `${periodTitle(bucket, granularity)}，总 Token ${formatTokens(t.total)}，美元估值 ${usd.text}，覆盖率 ${formatPercent(bucket.totals.coverage ? bucket.totals.coverage.num : 0, bucket.totals.coverage ? bucket.totals.coverage.den : 0)}`;
}

function svgEl(tag, attrs = {}, ...children){
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.setAttribute('class', v);
    else if (k === 'textContent') el.textContent = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  return el;
}

/**
 * Render the trend bar chart inside a wrapper element. Hover/focus callbacks
 * receive (bucket, anchorElement, barGeometry) so the caller can show a tooltip.
 */
export function createTrendChart({buckets, metric, granularity, onShow, onHide, width = 720}){
  const wrap = document.createElement('div');
  wrap.className = 'pt-chart-wrap';
  if (!buckets || buckets.length === 0) {
    wrap.textContent = '';
    return wrap;
  }
  const W = width, H = Math.max(156, Math.min(186, Math.round(width * .17)));
  const geo = computeChartGeometry(buckets, metric, W, H, {left: 55, right: 10, top: 10, bottom: 25});
  // Round the display scale up to readable intervals without changing the data.
  const steps = 4;
  if (geo.max > 0) {
    const step = geo.max / steps;
    const unit = 10 ** Math.floor(Math.log10(step));
    const ceiling = Math.ceil(step / unit * 2) / 2 * unit * steps;
    for (const bar of geo.bars) {
      bar.h *= geo.max / ceiling;
      bar.y = geo.baseY - bar.h;
    }
    geo.max = ceiling;
  }
  const svg = svgEl('svg', {viewBox: `0 0 ${W} ${H}`, class: 'pt-chart-svg', role: 'img', 'aria-label': '消耗趋势柱状图'});

  // horizontal grid lines + y labels (4 steps)
  for (let i = 0; i <= steps; i++) {
    const v = (geo.max * i) / steps;
    const y = geo.baseY - (geo.innerH * i) / steps;
    svg.appendChild(svgEl('line', {x1: geo.padding.left, x2: W - geo.padding.right, y1: y, y2: y, stroke: 'var(--pt-chart-grid)', 'stroke-width': 1}));
    const label = metric === 'usd' ? (v >= 1 ? `$${v.toFixed(1)}` : `$${v.toFixed(2)}`) : formatCompactTokens(v, 1);
    svg.appendChild(svgEl('text', {x: geo.padding.left - 7, y: y + 3, 'text-anchor': 'end', 'font-size': 11, fill: 'var(--pt-chart-axis)', textContent: label}));
  }

  // bars
  const n = buckets.length;
  const labelStep = Math.max(1, Math.ceil(n / Math.max(2, Math.min(10, Math.floor(geo.innerW / (granularity === 'day' ? 62 : 102))))));
  for (const bar of geo.bars) {
    const b = buckets[bar.index];
    const g = svgEl('g', {
      class: `pt-bar${bar.unpriced ? ' is-unpriced' : ''}${bar.partial ? ' is-partial' : ''}${bar.empty ? ' is-empty' : ''}`,
      tabindex: '0', role: 'button', 'aria-label': chartAriaLabel(b, granularity),
    });
    // hit area covering the whole column for easier focus/hover
    g.appendChild(svgEl('rect', {class: 'pt-bar__hit', x: bar.slotX, y: geo.padding.top, width: Math.max(1, bar.slotW), height: geo.innerH, fill: 'transparent'}));
    const drawH = bar.h > 0 ? Math.max(1.5, bar.h) : 0;
    if (drawH > 0) {
      g.appendChild(svgEl('rect', {class: 'pt-bar__rect', x: bar.x, y: geo.baseY - drawH, width: bar.w, height: drawH, rx: Math.min(3, bar.w / 3), fill: 'var(--pt-chart-bar)'}));
    }
    const show = () => { if (onShow) onShow(b, g, bar); };
    const hide = () => { if (onHide) onHide(b); };
    g.addEventListener('mouseenter', show);
    g.addEventListener('focus', show);
    g.addEventListener('mouseleave', hide);
    g.addEventListener('blur', hide);
    g.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });
    svg.appendChild(g);
  }

  // x-axis labels
  geo.bars.forEach((bar, i) => {
    if (i % labelStep !== 0 && i !== n - 1) return;
    if (i > 0 && i < n - 1 && n - 1 - i < labelStep * .72) return;
    const label = periodLabel(buckets[i], granularity);
    const half = label.length * 3.5;
    const cx = Math.min(W - half, Math.max(half, bar.slotX + bar.slotW / 2));
    svg.appendChild(svgEl('text', {
      x: cx, y: H - 5, 'text-anchor': 'middle', 'font-size': 11,
      fill: 'var(--pt-chart-label)',
      textContent: label,
    }));
  });

  wrap.appendChild(svg);
  return wrap;
}

export function buildTooltipContent(bucket, granularity){
  const frag = document.createDocumentFragment();
  const title = document.createElement('div');
  title.className = 'pt-tooltip__title';
  title.textContent = periodTitle(bucket, granularity);
  frag.appendChild(title);
  const rows = [];
  const t = bucket.totals.tokens;
  const usd = formatUsdView(bucket.totals);
  const bd = breakdownOf(bucket.totals);
  rows.push(['总 Token', formatTokens(t.total)]);
  rows.push(['估值', usd.text + (usd.kind === 'partial' ? `（${usd.coverageText}）` : '')]);
  rows.push(['覆盖率', formatPercent(bucket.totals.coverage ? bucket.totals.coverage.num : 0, bucket.totals.coverage ? bucket.totals.coverage.den : 0)]);
  rows.push(['普通输入', formatTokens(bd.normalInput)]);
  rows.push(['缓存命中', formatTokens(bd.cached)]);
  rows.push(['缓存写入', formatTokens(bd.cacheWrite)]);
  rows.push(['输出', formatTokens(bd.output)]);
  rows.push(['推理子集', formatTokens(bd.reasoning)]);
  rows.push(['未估价用量', formatTokens(bd.unpriced)]);
  rows.push(['事件数', formatTokens(bucket.totals.events)]);
  for (const [k, v] of rows) {
    const row = document.createElement('div');
    row.className = 'pt-tooltip__row';
    const a = document.createElement('span'); a.textContent = k;
    const c = document.createElement('span'); c.textContent = v;
    row.append(a, c);
    frag.appendChild(row);
  }
  return frag;
}
