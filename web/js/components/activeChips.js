import {h, clear} from './dom.js';

export function createActiveChips(ctx){
  const el = h('div', {class: 'pt-chips', 'aria-label': '已选筛选标签', hidden: true});

  function update(data, prefs){
    clear(el);
    if (!prefs) { el.hidden = true; return; }
    const projectIds = prefs.projectIds || [];
    const modelIds = prefs.modelIds || [];
    if (projectIds.length === 0 && modelIds.length === 0) { el.hidden = true; return; }
    el.hidden = false;
    const projOpts = data && data.filterOptions ? data.filterOptions.projects : [];
    const modOpts = data && data.filterOptions ? data.filterOptions.models : [];
    const projLabel = (id) => (projOpts.find((p) => p.id === id) || {}).label || id;
    const modLabel = (id) => (modOpts.find((m) => m.id === id) || {}).label || (id === '__unknown__' ? '未知模型' : id);
    for (const id of projectIds) {
      el.appendChild(h('span', {class: 'pt-chip'},
        `项目：${projLabel(id)}`,
        h('button', {class: 'pt-chip__remove', type: 'button', 'aria-label': `移除项目筛选 ${projLabel(id)}`, text: '×', title: '移除', on: {click: () => ctx.actions.toggleFilter('project', id)}})));
    }
    for (const id of modelIds) {
      el.appendChild(h('span', {class: 'pt-chip'},
        `模型：${modLabel(id)}`,
        h('button', {class: 'pt-chip__remove', type: 'button', 'aria-label': `移除模型筛选 ${modLabel(id)}`, text: '×', title: '移除', on: {click: () => ctx.actions.toggleFilter('model', id)}})));
    }
    el.appendChild(h('button', {class: 'pt-btn pt-btn--ghost', type: 'button', text: '返回全部', title: '清除项目与模型筛选', on: {click: () => ctx.actions.clearFilters()}}));
  }
  return {el, update};
}