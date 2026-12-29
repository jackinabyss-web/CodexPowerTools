import {DEFAULT_PREFS, normalizePrefs, toggleId, nextSortState} from './state.js';
import {
  computeRange, localTodayKey, isValidDateKey, formatDateTime, formatTokens,
} from './format.js';
import {initBridge} from './bridge.js';
import {fetchSummary, fetchStatus, savePrefs} from './api.js';
import {createHeader} from './components/header.js';
import {createStatusBanner} from './components/statusBanner.js';
import {createSummaryCards} from './components/summaryCards.js';
import {createFilterBar} from './components/filterBar.js';
import {createActiveChips} from './components/activeChips.js';
import {createRangeSummary} from './components/rangeSummary.js';
import {createTrendSection} from './components/trendSection.js';
import {createRankingTable} from './components/rankingTable.js';
import {createDetailSection} from './components/detailSection.js';
import {createCoveragePanel} from './components/coveragePanel.js';

const PREF_STORAGE_KEY = 'powertools.v1.prefs';

const appState = {
  prefs: {...DEFAULT_PREFS, projectIds: [], modelIds: []},
  prefsTouched: false,
  serverPrefsAdopted: false,
  data: null,
  loading: true,
  refreshing: false,
  refreshError: null,
  scanning: false,
  scanProgress: null,
  scanPollTimer: null,
  pollBusy: false,
  bgTimer: null,
  seq: 0,
  ui: {expanded: new Set(), sortDir: {projects: 'desc', models: 'desc'}},
  saveTimer: null,
  components: {},
};

function getPrefs(){ return appState.prefs; }
function getRange(){
  const today = (appState.data && appState.data.today) || localTodayKey();
  return computeRange(appState.prefs, today);
}

function loadLocalPrefs(){
  try {
    const raw = localStorage.getItem(PREF_STORAGE_KEY);
    if (!raw) return null;
    return normalizePrefs(JSON.parse(raw));
  } catch { return null; }
}
function saveLocalPrefs(){
  try { localStorage.setItem(PREF_STORAGE_KEY, JSON.stringify(appState.prefs)); } catch {}
}
function persistPrefs(){
  saveLocalPrefs();
  if (appState.saveTimer) clearTimeout(appState.saveTimer);
  appState.saveTimer = setTimeout(() => {
    appState.saveTimer = null;
    savePrefs(appState.prefs).catch(() => {});
  }, 300);
}

function summaryParams(){
  const range = getRange();
  return {
    from: range.from,
    to: range.to,
    granularity: appState.prefs.granularity,
    projectIds: appState.prefs.projectIds,
    modelIds: appState.prefs.modelIds,
    checkUpdates: true,
  };
}

function viewState(){
  return {
    data: appState.data,
    loading: appState.loading,
    refreshing: appState.refreshing,
    refreshError: appState.refreshError,
    scanning: appState.scanning,
    scanProgress: appState.scanProgress,
  };
}

function renderAll(){
  const data = appState.data;
  const prefs = appState.prefs;
  const range = data ? computeRange(prefs, data.today) : getRange();
  const view = viewState();
  const y = document.body.scrollTop;
  const c = appState.components;
  if (!c.header) return;
  c.header.update(view);
  c.statusBanner.update(view);
  c.summaryCards.update(data, prefs);
  c.filterBar.update(data, prefs, range);
  c.activeChips.update(data, prefs);
  c.rangeSummary.update(data, prefs, range);
  c.trendSection.update(data, prefs);
  c.rankingProjects.update(data, prefs, appState.ui);
  c.rankingModels.update(data, prefs, appState.ui);
  c.detailSection.update(data, prefs, appState.ui);
  c.coveragePanel.update(data);
  if (Math.abs(document.body.scrollTop - y) > 1) {
    document.body.scrollTop = y;
  }
}

const actions = {
  refresh(){
    refresh({silent: false});
  },
  setRangeMode(mode){
    if (mode === 'custom') {
      const cur = computeRange(appState.prefs, (appState.data && appState.data.today) || localTodayKey());
      const patch = {rangeMode: 'custom'};
      if (!appState.prefs.customFrom) patch.customFrom = cur.from;
      if (!appState.prefs.customTo) patch.customTo = cur.to;
      applyPrefs(patch);
    } else {
      applyPrefs({rangeMode: mode});
    }
  },
  setCustomRange(from, to){
    if (!isValidDateKey(from) || !isValidDateKey(to) || from > to) return;
    applyPrefs({rangeMode: 'custom', customFrom: from, customTo: to});
  },
  setGranularity(g){
    if (appState.prefs.granularity === g) return;
    applyPrefs({granularity: g});
  },
  setMetric(m){
    if (appState.prefs.metric === m) return;
    applyPrefs({metric: m}, {refetch: false});
  },
  clickSort(metric){
    const next = nextSortState(appState.prefs.sortBy, appState.ui.sortDir.projects, metric);
    appState.prefs = {...appState.prefs, sortBy: next.sortBy};
    appState.ui.sortDir = {projects: next.dir, models: next.dir};
    persistPrefs();
    renderAll();
  },
  toggleFilter(dimension, id){
    const key = dimension === 'project' ? 'projectIds' : 'modelIds';
    applyPrefs({[key]: toggleId(appState.prefs[key] || [], id)});
  },
  clearDimension(dimension){
    const key = dimension === 'project' ? 'projectIds' : 'modelIds';
    if ((appState.prefs[key] || []).length === 0) return;
    applyPrefs({[key]: []});
  },
  clearFilters(){
    if ((appState.prefs.projectIds || []).length === 0 && (appState.prefs.modelIds || []).length === 0) return;
    applyPrefs({projectIds: [], modelIds: []});
  },
  resetAll(){
    appState.prefsTouched = true;
    appState.prefs = {...DEFAULT_PREFS, projectIds: [], modelIds: []};
    persistPrefs();
    renderAll();
    refresh({silent: true});
  },
  toggleDetail(key){
    const s = appState.ui.expanded;
    if (s.has(key)) s.delete(key); else s.add(key);
    renderAll();
  },
};

function applyPrefs(patch, {refetch = true} = {}){
  appState.prefsTouched = true;
  appState.prefs = {...appState.prefs, ...patch};
  if (appState.prefs.rangeMode === 'custom') {
    const f = appState.prefs.customFrom, t = appState.prefs.customTo;
    if (!f || !t || f > t) appState.prefs.rangeMode = '30d';
  }
  persistPrefs();
  renderAll();
  if (refetch) refresh({silent: true});
}

function handleSummaryData(data, {initial = false} = {}){
  if (!appState.serverPrefsAdopted) {
    appState.serverPrefsAdopted = true;
    if (!appState.prefsTouched && data && data.prefs) {
      appState.prefs = normalizePrefs({...appState.prefs, ...data.prefs});
      saveLocalPrefs();
    }
  }
  appState.data = data;
  void initial;
}

function startScanPolling(){
  if (appState.scanPollTimer) return;
  appState.scanning = true;
  appState.scanPollTimer = setInterval(async () => {
    if (appState.pollBusy) return;
    appState.pollBusy = true;
    try {
      const st = await fetchStatus();
      const scan = st && st.scan ? st.scan : null;
      if (!scan) return;
      if (scan.progress) appState.scanProgress = scan.progress;
      if (scan.status === 'ready' || scan.status === 'error') {
        stopScanPolling();
        appState.scanning = false;
        appState.scanProgress = null;
        refresh({silent: true});
      } else {
        renderAll();
      }
    } catch {
      // transient error: keep polling; the poll interval will retry
    } finally {
      appState.pollBusy = false;
    }
  }, 400);
}

function stopScanPolling(){
  if (appState.scanPollTimer) {
    clearInterval(appState.scanPollTimer);
    appState.scanPollTimer = null;
  }
}

async function refresh({silent = false, initial = false} = {}){
  if (!silent && appState.refreshing) return;
  const seq = ++appState.seq;
  appState.refreshing = true;
  if (initial) appState.loading = true;
  renderAll();
  try {
    const params = summaryParams();
    const data = await fetchSummary(params);
    if (seq !== appState.seq) return;
    handleSummaryData(data, {initial});
    appState.refreshError = null;
    appState.loading = false;
    const scan = data && data.scan ? data.scan : null;
    if (scan && scan.status === 'scanning') {
      if (scan.progress && scan.progress.filesTotal > 0) appState.scanProgress = scan.progress;
      startScanPolling();
    } else {
      stopScanPolling();
      appState.scanning = false;
      appState.scanProgress = null;
    }
  } catch (e) {
    if (seq !== appState.seq) return;
    appState.refreshError = (e && e.message) || '请求失败';
    appState.loading = false;
  } finally {
    if (seq === appState.seq) {
      appState.refreshing = false;
      renderAll();
    }
  }
}

function buildLayout(){
  const root = document.getElementById('app');
  const ctx = {actions, getPrefs, getRange};
  const c = appState.components;
  c.header = createHeader(ctx);
  c.statusBanner = createStatusBanner(ctx);
  c.summaryCards = createSummaryCards(ctx);
  c.filterBar = createFilterBar(ctx);
  c.activeChips = createActiveChips(ctx);
  c.rangeSummary = createRangeSummary(ctx);
  c.trendSection = createTrendSection(ctx);
  c.rankingProjects = createRankingTable(ctx, 'projects');
  c.rankingModels = createRankingTable(ctx, 'models');
  c.detailSection = createDetailSection(ctx);
  c.coveragePanel = createCoveragePanel(ctx);

  root.className = 'pt-app';
  root.textContent = '';
  const rankings = document.createElement('div');
  rankings.className = 'pt-rankings';
  rankings.append(c.rankingProjects.el, c.rankingModels.el);
  root.append(
    c.header.el,
    c.statusBanner.el,
    c.summaryCards.el,
    c.filterBar.el,
    c.activeChips.el,
    c.rangeSummary.el,
    c.trendSection.el,
    rankings,
    c.detailSection.el,
    c.coveragePanel.el,
  );
}

function startBackgroundTimer(){
  if (appState.bgTimer) return;
  appState.bgTimer = setInterval(() => {
    if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    if (!appState.data || appState.scanning || appState.refreshing || appState.scanPollTimer) return;
    refresh({silent: true});
  }, 60000);
}

export async function bootApp(){
  const root = document.getElementById('app');
  if (!root) return;
  const local = loadLocalPrefs();
  if (local) appState.prefs = local;
  buildLayout();
  renderAll();
  initBridge().catch(() => {});
  refresh({initial: true});
  startBackgroundTimer();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (appState.data && !appState.scanning && !appState.refreshing && !appState.scanPollTimer) refresh({silent: true});
    }
  });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootApp);
  else bootApp();
}
