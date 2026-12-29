import {h, clear} from './dom.js';
import {createTrendChart, buildTooltipContent} from '../chart.js';

const GRAN_LABELS = {day: '日', week: '周', month: '月'};
const METRIC_LABELS = {tokens: 'Token', usd: '美元'};

export function createTrendSection(ctx){
  const granButtons = {};
  const metricButtons = {};
  const granSeg = h('div', {class: 'pt-seg', role: 'group', 'aria-label': '趋势粒度'});
  for (const g of ['day', 'week', 'month']) {
    granButtons[g] = h('button', {type: 'button', text: GRAN_LABELS[g], 'aria-pressed': 'false', on: {click: () => ctx.actions.setGranularity(g)}});
    granSeg.appendChild(granButtons[g]);
  }
  const metricSeg = h('div', {class: 'pt-seg', role: 'group', 'aria-label': '趋势指标'});
  for (const m of ['tokens', 'usd']) {
    metricButtons[m] = h('button', {type: 'button', text: METRIC_LABELS[m], 'aria-pressed': 'false', on: {click: () => ctx.actions.setMetric(m)}});
    metricSeg.appendChild(metricButtons[m]);
  }
  const hint = h('span', {class: 'pt-section__hint', text: '悬停查看明细'});
  const controls = h('div', {class: 'pt-section__head__controls'}, granSeg, metricSeg);
  const head = h('div', {class: 'pt-section__head'},
    h('div', {}, h('h2', {class: 'pt-section__title', text: '消耗趋势'}), hint),
    controls);
  const body = h('div', {class: 'pt-chart-body'});
  const tooltip = h('div', {class: 'pt-tooltip', hidden: true, role: 'tooltip'});
  const el = h('section', {class: 'pt-panel pt-section', 'aria-label': '消耗趋势'}, head, body);

  function hideTooltip(){ tooltip.hidden = true; }

  function showTooltip(bucket, anchor, bar, wrapEl){
    clear(tooltip);
    tooltip.appendChild(buildTooltipContent(bucket, ctx.getPrefs().granularity));
    tooltip.hidden = false;
    const wrapRect = wrapEl.getBoundingClientRect();
    const ttW = tooltip.offsetWidth || 200;
    const ttH = tooltip.offsetHeight || 120;
    const rect = anchor.getBoundingClientRect();
    const x = rect.left - wrapRect.left;
    const left = x + rect.width + ttW + 8 <= wrapRect.width ? x + rect.width + 8 : Math.max(0, x - ttW - 8);
    const top = Math.max(4 - wrapRect.top,
      Math.min(document.body.clientHeight - wrapRect.top - ttH - 4, bar.y - ttH / 2));
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  }

  function trendSignature(data, gran, metric){
    if (!data) return 'null';
    const buckets = data.trend || [];
    const parts = [gran, metric, buckets.length];
    for (const b of buckets) {
      const t = b.totals || {};
      const tk = t.tokens || {};
      const c = t.cost || {};
      const cov = t.coverage || {};
      parts.push(`${b.key}:${b.periodStart || ''}:${b.periodEnd || ''}:${b.actualStart}:${b.actualEnd}:${b.partialStart ? 1 : 0}:${b.partialEnd ? 1 : 0}:${t.events || 0}:${tk.total || 0}:${tk.input || 0}:${tk.cached || 0}:${tk.cacheWrite || 0}:${tk.output || 0}:${tk.reasoning || 0}:${tk.unpricedTokens || 0}:${cov.num || 0}/${cov.den || 0}:${c.picoUsd || '0'}:${c.hasKnown ? 1 : 0}:${c.complete ? 1 : 0}`);
    }
    return parts.join('|');
  }

  let redraw = null;
  let lastSig = null;
  const observer = new ResizeObserver(() => redraw?.());
  observer.observe(body);
  function update(data, prefs){
    const gran = prefs ? prefs.granularity : 'day';
    const metric = prefs ? prefs.metric : 'tokens';
    for (const g of Object.keys(granButtons)) granButtons[g].setAttribute('aria-pressed', g === gran ? 'true' : 'false');
    for (const m of Object.keys(metricButtons)) metricButtons[m].setAttribute('aria-pressed', m === metric ? 'true' : 'false');
    const sig = trendSignature(data, gran, metric);
    if (sig === lastSig && body.firstChild) {
      if (redraw) redraw();
      return;
    }
    lastSig = sig;
    redraw = null;
    clear(body);
    clear(tooltip);
    tooltip.hidden = true;
    if (!data) {
      body.appendChild(h('div', {class: 'pt-empty', text: '正在加载趋势数据…'}));
      return;
    }
    const buckets = data.trend || [];
    const hasAny = buckets.some((b) => b.totals.events > 0);
    if (!hasAny) {
      body.appendChild(h('div', {class: 'pt-empty'},
        h('div', {class: 'pt-empty__title', text: '选定范围内没有用量记录'}),
        h('div', {text: '可以切换日期范围，或点击「重置」恢复默认筛选。'})));
      return;
    }
    const wrapHolder = h('div', {class: 'pt-chart-holder'});
    body.appendChild(wrapHolder);
    let previousWidth = 0;
    redraw = () => {
      const width = body.clientWidth;
      if (!width || width === previousWidth) return;
      previousWidth = width;
      hideTooltip();
      const chart = createTrendChart({
        buckets, metric, granularity: gran, width,
        onShow: (bucket, anchor, bar) => showTooltip(bucket, anchor, bar, wrapHolder),
        onHide: hideTooltip,
      });
      wrapHolder.replaceChildren(chart, tooltip);
    };
    redraw();
  }
  return {el, update};
}
