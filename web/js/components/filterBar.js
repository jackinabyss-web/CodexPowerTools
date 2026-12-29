import {h, clear} from './dom.js';
import {isValidDateKey, tokenDisplay} from '../format.js';

function createMultiDropdown(ctx, {dimension, labelText}){
  const state = {open: false, query: '', options: [], selected: []};
  const button = h('button', {class: 'pt-dropdown__btn', type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false'});
  const search = h('input', {
    class: 'pt-input pt-dropdown__search', type: 'search', placeholder: `搜索${labelText}`,
    'aria-label': `搜索${labelText}`,
  });
  const list = h('div', {class: 'pt-dropdown__list', role: 'listbox', 'aria-multiselectable': 'true'});
  const countEl = h('span', {});
  const clearBtn = h('button', {class: 'pt-btn pt-btn--ghost', type: 'button', text: '清除'});
  const panel = h('div', {class: 'pt-dropdown__panel', hidden: true}, search, list, h('div', {class: 'pt-dropdown__foot'}, countEl, clearBtn));
  const root = h('div', {class: 'pt-dropdown'}, button, panel);

  const setOpen = (v) => {
    state.open = v;
    panel.hidden = !v;
    button.setAttribute('aria-expanded', v ? 'true' : 'false');
    if (v) {
      renderList();
      const left = root.getBoundingClientRect().left;
      panel.style.left = Math.min(0, document.body.clientWidth - left - panel.offsetWidth - 10) + 'px';
      search.focus({preventScroll: true});
    }
  };
  button.addEventListener('click', (e) => { e.stopPropagation(); setOpen(!state.open); });
  search.addEventListener('input', () => { state.query = search.value || ''; renderList(); });
  clearBtn.addEventListener('click', () => { ctx.actions.clearDimension(dimension); });
  document.addEventListener('click', (e) => { if (state.open && !root.contains(e.target)) setOpen(false); });
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape') { setOpen(false); button.focus(); } });

  function renderList(){
    clear(list);
    const q = state.query.trim().toLowerCase();
    const selectedSet = new Set(state.selected);
    const filtered = state.options.filter((o) => !q || String(o.label).toLowerCase().includes(q));
    if (filtered.length === 0) {
      list.appendChild(h('div', {class: 'pt-dropdown__item pt-faint', text: q ? '无匹配项' : '暂无可选项'}));
    }
    for (const opt of filtered) {
      const cb = h('input', {type: 'checkbox', checked: selectedSet.has(opt.id), value: opt.id});
      cb.addEventListener('change', () => { ctx.actions.toggleFilter(dimension, opt.id); });
      list.appendChild(h('label', {class: 'pt-dropdown__item', title: opt.label},
        cb,
        h('span', {class: 'pt-dropdown__item-label', text: opt.label}),
        h('span', {class: 'pt-dropdown__item-meta', ...tokenDisplay(opt.totalTokens || 0)})));
    }
    countEl.textContent = `显示 ${filtered.length} / ${state.options.length} 项`;
    clearBtn.disabled = state.selected.length === 0;
  }

  function update(prefs, options){
    state.options = options || [];
    state.selected = dimension === 'project' ? (prefs.projectIds || []) : (prefs.modelIds || []);
    const n = state.selected.length;
    button.textContent = `${labelText}：${n === 0 ? '全部' : `${n} 项`} ▾`;
    button.classList.toggle('has-selection', n > 0);
    button.className = `pt-dropdown__btn${n > 0 ? ' has-selection' : ''}`;
    if (state.open) renderList();
  }

  return {el: root, update, close: () => setOpen(false)};
}

export function createFilterBar(ctx){
  const rangeSelect = h('select', {class: 'pt-select', 'aria-label': '日期范围'},
    h('option', {value: '30d', text: '近 30 天'}),
    h('option', {value: 'today', text: '今日'}),
    h('option', {value: 'week', text: '本周'}),
    h('option', {value: 'month', text: '本月'}),
    h('option', {value: 'custom', text: '自定义'}));
  const fromInput = h('input', {class: 'pt-input', type: 'date', 'aria-label': '开始日期'});
  const toInput = h('input', {class: 'pt-input', type: 'date', 'aria-label': '结束日期'});
  const customError = h('span', {class: 'pt-inline-error', hidden: true});
  const customWrap = h('span', {class: 'pt-custom-range', hidden: true}, '自定义：', fromInput, '至', toInput, customError);

  const validateCustom = () => {
    const f = fromInput.value, t = toInput.value;
    if (!isValidDateKey(f) || !isValidDateKey(t)) {
      customError.hidden = false; customError.textContent = '请输入有效日期';
      return;
    }
    if (f > t) {
      customError.hidden = false; customError.textContent = '开始日期不能晚于结束日期';
      return;
    }
    customError.hidden = true;
    ctx.actions.setCustomRange(f, t);
  };
  fromInput.addEventListener('change', validateCustom);
  toInput.addEventListener('change', validateCustom);

  rangeSelect.addEventListener('change', () => {
    const v = rangeSelect.value;
    if (v === 'custom') {
      const prefs = ctx.getPrefs();
      const cur = ctx.getRange();
      customWrap.hidden = false;
      fromInput.value = prefs.customFrom || cur.from;
      toInput.value = prefs.customTo || cur.to;
      customError.hidden = true;
      ctx.actions.setRangeMode('custom');
    } else {
      ctx.actions.setRangeMode(v);
    }
  });

  const projectDd = createMultiDropdown(ctx, {dimension: 'project', labelText: '项目'});
  const modelDd = createMultiDropdown(ctx, {dimension: 'model', labelText: '模型'});
  const resetBtn = h('button', {class: 'pt-btn', type: 'button', text: '重置', title: '恢复默认日期范围与筛选', on: {click: () => ctx.actions.resetAll()}});

  const el = h('section', {class: 'pt-filters', 'aria-label': '筛选'},
    rangeSelect, customWrap, projectDd.el, modelDd.el, resetBtn);

  function update(data, prefs, range){
    rangeSelect.value = prefs.rangeMode;
    customWrap.hidden = prefs.rangeMode !== 'custom';
    if (prefs.rangeMode === 'custom') {
      if (document.activeElement !== fromInput) fromInput.value = prefs.customFrom || range.from;
      if (document.activeElement !== toInput) toInput.value = prefs.customTo || range.to;
    }
    const opts = data && data.filterOptions ? data.filterOptions : {projects: [], models: []};
    projectDd.update(prefs, opts.projects);
    modelDd.update(prefs, opts.models);
  }
  return {el, update};
}
