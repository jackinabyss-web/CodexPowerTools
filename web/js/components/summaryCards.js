import {h, clear, hasSelectionWithin} from './dom.js';
import {formatTokens, formatCompactTokens, formatPercent, formatUsdView} from '../format.js';

const PERIOD_DEFS = [
  {key: 'today', mode: 'today', label: '今日', hint: '自然日'},
  {key: 'thisWeek', mode: 'week', label: '本周', hint: '周一至周日'},
  {key: 'thisMonth', mode: 'month', label: '本月', hint: '自然月'},
];

export function createSummaryCards(ctx){
  const cards = PERIOD_DEFS.map((def) => {
    const labelEl = h('span', {class: 'pt-card__label', text: def.label});
    const hintEl = h('span', {class: 'pt-card__range'});
    const tokensEl = h('span', {class: 'pt-card__tokens', text: '—'});
    const unitEl = h('span', {class: 'pt-card__tokens-unit', text: 'Token'});
    const usdEl = h('div', {class: 'pt-card__usd', text: '—'});
    const subEl = h('div', {class: 'pt-card__sub', text: ''});
    const btn = h('button', {
      class: 'pt-card', type: 'button', 'aria-pressed': 'false',
      on: {click: (e) => { if (e && e.detail > 0 && hasSelectionWithin(btn)) return; ctx.actions.setRangeMode(def.mode); }},
    },
    labelEl,
    hintEl,
    h('div', {class: 'pt-card__token-line'}, tokensEl, unitEl),
    usdEl,
    subEl);
    return {def, btn, hintEl, tokensEl, usdEl, subEl};
  });
  const el = h('section', {class: 'pt-section', 'aria-label': '摘要'}, h('div', {class: 'pt-cards'}, cards.map((c) => c.btn)));

  function update(data, prefs){
    for (const c of cards) {
      const period = data && data.naturalPeriods ? data.naturalPeriods[c.def.key] : null;
      if (!period) {
        c.hintEl.textContent = c.def.hint;
        c.tokensEl.textContent = '—';
        c.tokensEl.removeAttribute('title');
        c.usdEl.textContent = '—';
        c.subEl.textContent = '';
        c.btn.setAttribute('aria-pressed', 'false');
        c.btn.classList.remove('is-active');
        continue;
      }
      const totals = period.totals;
      const stamp = d => d.slice(5).replace('-', '/');
      c.hintEl.textContent = period.from === period.to ? stamp(period.from) : `${stamp(period.from)} – ${stamp(period.to)}`;
      c.btn.title = `${period.from === period.to ? period.from : period.from + ' 至 ' + period.to} · ${c.def.hint}`;
      c.tokensEl.textContent = formatCompactTokens(totals.tokens.total);
      c.tokensEl.title = formatTokens(totals.tokens.total) + ' Token';
      const usd = formatUsdView(totals);
      c.usdEl.textContent = usd.text;
      c.usdEl.title = usd.title;
      c.usdEl.className = `pt-card__usd${usd.kind === 'unpriced' || usd.kind === 'empty' ? ' is-unpriced' : ''}`;
      if (totals.tokens.total <= 0) c.subEl.textContent = '暂无记录';
      else c.subEl.textContent = `已估价 ${formatPercent(totals.coverage ? totals.coverage.num : 0, totals.coverage ? totals.coverage.den : 0)}`;
      const active = prefs && prefs.rangeMode === c.def.mode;
      c.btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      c.btn.classList.toggle('is-active', !!active);
    }
  }
  return {el, update};
}
