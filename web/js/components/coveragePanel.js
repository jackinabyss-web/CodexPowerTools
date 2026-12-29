import {h, clear} from './dom.js';
import {formatTokens, formatDateTime} from '../format.js';

export const ANOMALY_LABELS = {
  duplicateSnapshots: '重复累计快照',
  cumulativeRollback: '累计回退',
  unattributedDelta: '未归属差额',
  inheritedBaseline: '首条继承基线',
  firstSnapshotAnomaly: '首条快照异常',
  lastOnlyEvents: '仅有末次用量',
  missingInfo: '用量信息为空',
  missingUsage: '用量字段缺失',
  missingLastUsage: '缺少末次用量差额',
  snapshotConflict: '快照冲突',
  catchupConflict: '分批追平冲突',
  unverifiedRestart: '跨文件重置缺佐证',
  componentConflict: '分量矛盾未归属',
  duplicateAcrossThreads: '跨线程重复副本',
  crossThreadConflict: '跨线程数据冲突',
  parseError: '日志行解析失败',
  zstdError: '压缩包解压失败',
  readError: '文件读取失败',
  badTimestamp: '时间戳无效',
};

function kvList(entries){
  const dl = h('dl', {class: 'pt-kv'});
  for (const [k, v] of entries) dl.append(h('div', {}, h('dt', {text: k}), h('dd', {text: v})));
  return dl;
}

export function createCoveragePanel(ctx){
  const body = h('div', {class: 'pt-coverage-body'});
  const el = h('section', {class: 'pt-panel pt-section', 'aria-label': '数据覆盖与计价说明'},
    h('div', {class: 'pt-section__head'}, h('h2', {class: 'pt-section__title', text: '数据覆盖与计价说明'})),
    body);

  function update(data){
    clear(body);
    if (!data) {
      body.appendChild(h('div', {class: 'pt-empty', text: '正在加载覆盖信息…'}));
      return;
    }
    const cov = data.coverage || {};
    const scanFiles = (data.scan && data.scan.files) || {};
    const unattributed = cov.unattributed || {total: 0, count: 0};
    const anomalies = cov.anomalies || [];

    const block1 = h('div', {class: 'pt-section'},
      h('h3', {class: 'pt-section__subtitle', text: '数据覆盖'}),
      kvList([
        ['记录时间范围', `${cov.earliestDate || '—'} ~ ${cov.latestDate || '—'}`],
        ['会话线程数', formatTokens(cov.threads || 0)],
        ['用量事件数', formatTokens(cov.events || 0)],
        ['日志文件', `${scanFiles.ok || 0} / ${scanFiles.total || 0}${scanFiles.failed ? `（失败 ${scanFiles.failed}）` : ''}`],
        ['最近扫描耗时', data.scan && data.scan.durationMs !== null && data.scan.durationMs !== undefined ? `${data.scan.durationMs} ms` : '—'],
        ['上次成功更新', data.scan && data.scan.lastSuccessAt ? formatDateTime(data.scan.lastSuccessAt, data.timezone) : '—'],
      ]));

    const anomalyParts = anomalies.map((a) => {
      const label = ANOMALY_LABELS[a.type] || a.type;
      return h('span', {class: 'pt-badge', title: a.tokens > 0 ? `涉及 ${formatTokens(a.tokens)} Token` : '', text: `${label} ×${formatTokens(a.count)}${a.tokens > 0 ? `（${formatTokens(a.tokens)} Token）` : ''}`});
    });
    const unpriced = cov.unpricedModels || [];
    const block2 = h('div', {class: 'pt-section'},
      h('h3', {class: 'pt-section__subtitle', text: '异常与未估价'}),
      kvList([
        ['异常记录总数', formatTokens(cov.anomalyTotalCount || 0)],
        ['未归属差额 Token', `${formatTokens(unattributed.total || 0)}（${formatTokens(unattributed.count || 0)} 笔，不计入合计）`],
        ['当前范围未估价模型', unpriced.length ? unpriced.map((m) => `${m.label} ${formatTokens(m.tokens)} Token`).join('、') : '无'],
      ]),
      anomalies.length ? h('div', {class: 'pt-anomaly-list'}, anomalyParts) : null);

    const pt = cov.priceTable || {};
    const block3 = h('div', {class: 'pt-section'},
      h('h3', {class: 'pt-section__subtitle', text: '计价口径'}),
      h('p', {class: 'pt-note', text: '按 API 公开价格估算，仅覆盖本机可读取记录，与订阅实际扣费可能不同。'}),
      h('p', {class: 'pt-note', text: `价目表版本 ${pt.version || '—'} · 核对日期 ${pt.verifiedAt || '—'} · 币种 ${pt.currency || 'USD'}`}),
      (pt.assumptions && pt.assumptions.length) ? h('ul', {class: 'pt-list'}, pt.assumptions.map((a) => h('li', {text: a}))) : null,
      (pt.sources && pt.sources.length) ? h('p', {class: 'pt-note', text: `来源：${pt.sources.map((s) => s.url).join('；')}`}) : null);

    body.append(block1, block2, block3);
  }
  return {el, update};
}