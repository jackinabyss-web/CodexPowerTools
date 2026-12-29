import {h} from './dom.js';
import {formatDateTime} from '../format.js';

export function createHeader(ctx){
  const title = h('h1', {class: 'pt-header__title', text: '用量统计'});
  const tzEl = h('span', {});
  const updatedEl = h('span', {});
  const badgeEl = h('span', {class: 'pt-badge pt-badge--warn', text: '数据不完整'});
  const progressText = h('div', {class: 'pt-progress__text'});
  const progressBar = h('div', {class: 'pt-progress__bar', style: {width: '0%'}});
  const progressEl = h('div', {class: 'pt-progress'}, progressText, h('div', {class: 'pt-progress__track'}, progressBar));
  const refreshBtn = h('button', {
    class: 'pt-btn pt-btn--primary', type: 'button', text: '刷新',
    on: {click: () => ctx.actions.refresh()},
  });
  const meta = h('div', {class: 'pt-header__meta'}, tzEl, updatedEl, badgeEl, progressEl);
  const el = h('header', {class: 'pt-header'},
    h('div', {class: 'pt-header__left'}, title, meta),
    h('div', {class: 'pt-header__actions'}, refreshBtn));

  function update(view){
    const data = view.data || null;
    const scanning = !!view.scanning;
    const refreshing = !!view.refreshing;
    const tz = data && data.timezone ? data.timezone : '本机时区';
    tzEl.textContent = `本机时区 · ${tz === 'Etc/GMT-8' ? 'UTC+8' : tz}`;
    const ls = data && data.scan ? data.scan.lastSuccessAt : null;
    updatedEl.textContent = ls ? `更新于 ${formatDateTime(ls, data.timezone)}` : '尚未完成首次读取';
    const incomplete = !data || scanning || !ls || !!(data.scan && data.scan.partial);
    badgeEl.hidden = !incomplete;
    if (scanning) {
      progressEl.hidden = false;
      const p = view.scanProgress || (data && data.scan && data.scan.progress) || {};
      progressText.textContent = `读取进度 ${p.filesDone || 0}/${p.filesTotal || 0} · ${p.percent || 0}%`;
      progressBar.style.width = `${Math.max(0, Math.min(100, p.percent || 0))}%`;
    } else if (refreshing) {
      progressEl.hidden = false;
      progressText.textContent = '正在检查更新…';
      progressBar.style.width = '100%';
    } else {
      progressEl.hidden = true;
    }
    refreshBtn.disabled = refreshing || scanning;
    refreshBtn.className = `pt-btn pt-btn--primary${refreshing ? ' is-loading' : ''}`;
    refreshBtn.textContent = refreshing ? '刷新中' : '刷新';
  }
  return {el, update};
}
