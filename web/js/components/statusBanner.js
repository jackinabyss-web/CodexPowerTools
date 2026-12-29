import {h, clear} from './dom.js';
import {formatDateTime} from '../format.js';

export function createStatusBanner(ctx){
  const el = h('div', {class: 'pt-status', hidden: true});
  function update(view){
    clear(el);
    const items = [];
    const data = view.data || null;
    const scan = data ? data.scan : null;
    if (view.loading) {
      items.push(h('div', {class: 'pt-banner pt-banner--info'}, '正在加载用量统计…'));
    } else if (view.scanning) {
      const p = view.scanProgress || (scan && scan.progress) || {};
      items.push(h('div', {class: 'pt-banner pt-banner--info'},
        `正在读取本机记录：${p.filesDone || 0}/${p.filesTotal || 0} 个文件（${p.percent || 0}%）。数据不完整，完成后会自动更新。`));
    } else if (scan && scan.lastSuccessAt && scan.files && scan.files.failed > 0) {
      items.push(h('div', {class: 'pt-banner pt-banner--warn'},
        `部分文件读取失败（${scan.files.failed} 个），其余数据已正常统计。`));
    }
    if (view.refreshError) {
      const at = scan && scan.lastSuccessAt ? `（更新于 ${formatDateTime(scan.lastSuccessAt, data && data.timezone)}）` : '';
      items.push(h('div', {class: 'pt-banner pt-banner--danger'},
        `刷新失败：${view.refreshError}。当前显示上次成功结果${at}。`));
    } else if (scan && scan.lastError && !view.scanning) {
      items.push(h('div', {class: 'pt-banner pt-banner--danger'},
        `检查更新失败：${scan.lastError.message || '未知错误'}。当前显示上次成功结果。`));
    }
    if (items.length === 0) { el.hidden = true; return; }
    el.hidden = false;
    for (const it of items) el.appendChild(it);
  }
  return {el, update};
}