import {h, clear, hasSelectionWithin} from './dom.js';
import {tokenDisplay, formatUsdView, formatPercent, sharePercent, compareByMetric} from '../format.js';
import {sortRankingRows} from '../state.js';

export function createRankingTable(ctx, dimension){
  const isProject = dimension === 'projects';
  const titleText = isProject ? '项目排行' : '模型排行';
  const hint = h('span', {class: 'pt-section__hint', text: '点击名称筛选'});
  const sortArrows = {};
  const sortHeader = (label, metric) => {
    const arrow = h('span', {'aria-hidden': 'true'});
    sortArrows[metric] = arrow;
    const btn = h('button', {class: 'pt-sort', type: 'button', on: {click: () => ctx.actions.clickSort(metric)}}, label, arrow);
    return {btn, arrow};
  };
  const hTokens = sortHeader('总 Token', 'tokens');
  const hUsd = sortHeader('美元估值', 'usd');
  const thead = h('thead', {},
    h('tr', {},
      h('th', {scope: 'col', text: '名称'}),
      h('th', {scope: 'col', class: 'pt-right'}, hTokens.btn),
      h('th', {scope: 'col', class: 'pt-right', text: '占比'}),
      h('th', {scope: 'col', class: 'pt-right'}, hUsd.btn),
      h('th', {scope: 'col', class: 'pt-right', text: '覆盖率'})));
  const tbody = h('tbody', {});
  const tableWrap = h('div', {class: 'pt-table-wrap'}, h('table', {class: 'pt-table'}, thead, tbody));
  const head = h('div', {class: 'pt-section__head'},
    h('div', {}, h('h2', {class: 'pt-section__title', text: titleText}), hint));
  const el = h('section', {class: 'pt-panel pt-section', 'aria-label': titleText}, head, tableWrap);

  function update(data, prefs, ui){
    clear(tbody);
    const sortBy = prefs ? prefs.sortBy : 'tokens';
    const sortDir = ui && ui.sortDir ? ui.sortDir[dimension] : 'desc';
    for (const m of ['tokens', 'usd']) {
      const arrow = sortArrows[m];
      if (sortBy === m) arrow.textContent = sortDir === 'asc' ? '↑' : '↓';
      else arrow.textContent = '↕';
    }
    if (!data) {
      tbody.appendChild(h('tr', {}, h('td', {colspan: 5, class: 'pt-empty', text: '正在加载排行…'})));
      return;
    }
    const rows = (data.rankings && data.rankings[dimension]) || [];
    if (rows.length === 0) {
      tbody.appendChild(h('tr', {}, h('td', {colspan: 5, class: 'pt-empty', text: isProject ? '当前范围内没有可显示的项目' : '当前范围内没有可显示的模型'})));
      return;
    }
    const sorted = sortRankingRows(rows, sortBy, sortDir, compareByMetric);
    const selectedIds = new Set(isProject ? (prefs.projectIds || []) : (prefs.modelIds || []));
    const totals = data.totals;
    for (const row of sorted) {
      const usd = formatUsdView(row.totals);
      const selected = !row.isOther && selectedIds.has(row.id);
      const cov = row.totals.coverage ? formatPercent(row.totals.coverage.num, row.totals.coverage.den) : '—';
      let nameCell;
      if (row.isOther) {
        nameCell = h('span', {text: row.otherCount ? `其他（${row.otherCount} 项）` : '其他'});
      } else {
        nameCell = h('button', {
          class: 'pt-rowbtn', type: 'button', text: row.label,
          title: row.label + (selected ? ' · 点击取消筛选' : ' · 点击筛选'),
          'aria-pressed': selected ? 'true' : 'false',
          on: {click: (e) => { if (e && e.detail > 0 && hasSelectionWithin(e.currentTarget)) return; ctx.actions.toggleFilter(isProject ? 'project' : 'model', row.id); }},
        });
      }
      const usdCell = h('span', {
        text: usd.text,
        title: usd.title,
        class: usd.kind === 'unpriced' || usd.kind === 'empty' ? 'pt-faint' : '',
      });
      const tr = h('tr', {class: `${row.isOther ? 'is-other' : ''}${selected ? ' is-selected' : ''}`},
        h('td', {class: 'pt-name'}, nameCell),
        h('td', {class: 'pt-right', ...tokenDisplay(row.totals.tokens.total)}),
        h('td', {class: 'pt-right', text: sharePercent(row.totals, totals, prefs.metric)}),
        h('td', {class: 'pt-right'}, usdCell),
        h('td', {class: 'pt-right', text: cov}));
      tbody.appendChild(tr);
    }
  }
  return {el, update};
}
