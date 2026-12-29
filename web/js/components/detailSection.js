import {h, clear} from './dom.js';
import {
  formatTokens, tokenDisplay, formatPercent, formatUsdView, breakdownOf, periodTitle,
} from '../format.js';

const DETAIL_GRAN_LABELS = {day: '日', week: '周', month: '月'};

export function createDetailSection(ctx){
  const titleEl = h('h2', {class: 'pt-section__title', text: '周期明细'});
  const hintEl = h('span', {class: 'pt-section__hint'});
  const totalsEl = h('div', {class: 'pt-summary-line'});
  const tbody = h('tbody', {});
  const table = h('div', {class: 'pt-table-wrap'},
    h('table', {class: 'pt-table'},
      h('thead', {}, h('tr', {},
        h('th', {scope: 'col', text: '周期'}),
        h('th', {scope: 'col', class: 'pt-right', text: '总 Token'}),
        h('th', {scope: 'col', class: 'pt-right', text: '美元估值'}),
        h('th', {scope: 'col', class: 'pt-right', text: '覆盖率'}),
        h('th', {scope: 'col', class: 'pt-right', text: '分量'}))),
      tbody));
  const note = h('p', {class: 'pt-note', text: '普通输入按“输入 − 缓存命中 − 缓存写入”展示；推理子集属于输出子项，不重复计价。展开任意周期可查看全部分量与未估价用量。'});
  const el = h('section', {class: 'pt-panel pt-section', 'aria-label': '周期明细'},
    h('div', {class: 'pt-section__head'}, h('div', {}, titleEl, hintEl)),
    totalsEl, table, note);

  function breakdownStrip(totals){
    const bd = breakdownOf(totals);
    const parts = [
      ['普通输入', bd.normalInput], ['缓存命中', bd.cached], ['缓存写入', bd.cacheWrite],
      ['输出', bd.output], ['推理子集', bd.reasoning], ['未估价用量', bd.unpriced],
    ];
    const frag = document.createDocumentFragment();
    for (const [label, val] of parts) {
      const span = document.createElement('span');
      const k = document.createElement('span'); k.className = 'pt-key'; k.textContent = `${label} `;
      const v = h('strong', tokenDisplay(val));
      span.append(k, v);
      frag.appendChild(span);
    }
    return frag;
  }

  function update(data, prefs, ui){
    clear(totalsEl); clear(tbody);
    const gran = prefs ? prefs.granularity : 'day';
    hintEl.textContent = `按${DETAIL_GRAN_LABELS[gran] || '日'}汇总，展开查看分量`;
    if (!data) {
      totalsEl.appendChild(h('span', {class: 'pt-muted', text: '正在加载周期明细…'}));
      return;
    }
    const totals = data.totals;
    const usd = formatUsdView(totals);
    const cov = totals.coverage ? formatPercent(totals.coverage.num, totals.coverage.den) : '—';
    totalsEl.appendChild(h('strong', {text: '选定范围合计'}));
    totalsEl.appendChild(h('span', {}, h('span', {class: 'pt-key', text: '总 Token '}), h('strong', tokenDisplay(totals.tokens.total))));
    totalsEl.appendChild(breakdownStrip(totals));
    totalsEl.appendChild(h('span', {title: usd.title}, h('span', {class: 'pt-key', text: '美元估值 '}), h('strong', {text: usd.text})));
    totalsEl.appendChild(h('span', {}, h('span', {class: 'pt-key', text: '已估价比例 '}), h('strong', {text: cov})));

    const rows = data.detail || data.trend || [];
    if (rows.length === 0) {
      tbody.appendChild(h('tr', {}, h('td', {colspan: 5, class: 'pt-empty', text: '没有可显示的周期'})));
      return;
    }
    const expanded = (ui && ui.expanded) || new Set();
    for (const bucket of rows) {
      const key = `${gran}:${bucket.key}`;
      const isOpen = expanded.has(key);
      const periodText = periodTitle(bucket, gran);
      const bUsd = formatUsdView(bucket.totals);
      const bCov = bucket.totals.coverage ? formatPercent(bucket.totals.coverage.num, bucket.totals.coverage.den) : '—';
      const expBtn = h('button', {
        class: 'pt-expander', type: 'button',
        'aria-expanded': isOpen ? 'true' : 'false',
        text: isOpen ? '收起 ▾' : '展开 ▸',
        title: isOpen ? '收起分量' : '展开查看分量',
        on: {click: () => ctx.actions.toggleDetail(key)},
      });
      const tr = h('tr', {},
        h('td', {},
          h('span', {text: periodText}),
          (bucket.partialStart || bucket.partialEnd) ? h('span', {class: 'pt-unit', text: '（部分周期）'}) : null),
        h('td', {class: 'pt-right', ...tokenDisplay(bucket.totals.tokens.total)}),
        h('td', {class: 'pt-right'}, h('span', {text: bUsd.text, title: bUsd.title})),
        h('td', {class: 'pt-right', text: bCov}),
        h('td', {class: 'pt-right'}, expBtn));
      tbody.appendChild(tr);
      if (isOpen) {
        const bd = breakdownOf(bucket.totals);
        const items = [
          ['普通输入', formatTokens(bd.normalInput)],
          ['缓存命中', formatTokens(bd.cached)],
          ['缓存写入', formatTokens(bd.cacheWrite)],
          ['输出', formatTokens(bd.output)],
          ['推理子集', formatTokens(bd.reasoning)],
          ['未估价用量', formatTokens(bd.unpriced)],
          ['事件数', formatTokens(bucket.totals.events)],
          ['美元估值', `${bUsd.text}${bUsd.kind === 'partial' ? `（${bUsd.coverageText}）` : ''}`],
        ];
        const dl = h('dl', {class: 'pt-detail-grid'});
        for (const [k, v] of items) dl.append(h('div', {}, h('dt', {text: k}), h('dd', {text: v})));
        tbody.appendChild(h('tr', {class: 'pt-detail-row'}, h('td', {colspan: 5}, dl)));
      }
    }
  }
  return {el, update};
}
