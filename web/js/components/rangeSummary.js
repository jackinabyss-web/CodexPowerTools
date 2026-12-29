import {h, clear} from './dom.js';
import {formatTokens, tokenDisplay, formatPercent, formatUsdView} from '../format.js';
import {rangeTitle} from '../state.js';

export function createRangeSummary(ctx){
  const el = h('section', {class: 'pt-panel pt-summary-line', 'aria-label': '范围合计'});

  function update(data, prefs, range){
    clear(el);
    if (!data || !prefs || !range) {
      el.appendChild(h('span', {class: 'pt-muted', text: '范围合计 · 正在加载…'}));
      return;
    }
    const totals = data.totals;
    const usd = formatUsdView(totals);
    const cov = totals.coverage ? formatPercent(totals.coverage.num, totals.coverage.den) : '—';
    el.appendChild(h('strong', {text: `范围合计 · ${rangeTitle(prefs, range)}`}));
    el.appendChild(h('span', {}, h('span', {class: 'pt-key', text: '总 Token '}), h('strong', tokenDisplay(totals.tokens.total))));
    el.appendChild(h('span', {title: usd.title}, h('span', {class: 'pt-key', text: '美元估值 '}), h('strong', {text: usd.text})));
    el.appendChild(h('span', {}, h('span', {class: 'pt-key', text: '已估价比例 '}), h('strong', {text: cov})));
    el.appendChild(h('span', {}, h('span', {class: 'pt-key', text: '事件数 '}), h('strong', {text: formatTokens(totals.events)})));
    if (data.scan && data.scan.partial) el.appendChild(h('span', {class: 'pt-badge pt-badge--warn', text: '数据不完整'}));
  }
  return {el, update};
}
