import fs from 'node:fs';
import {writeFileAtomic} from '../util/atomic.mjs';

export const SCHEMA_VERSION = 1;
export const INDEXER_VERSION = 1;
export const INDEX_FILE = 'index-v1.json';
export const LOCK_FILE = 'index-v1.lock';
export const PREFS_FILE = 'prefs.json';

export function indexFilePath(dataDir){ return join(dataDir, INDEX_FILE); }
export function lockFilePath(dataDir){ return join(dataDir, LOCK_FILE); }
export function prefsFilePath(dataDir){ return join(dataDir, PREFS_FILE); }

import path from 'node:path';
function join(dir, name){ return path.join(dir, name); }

export function createEmptyIndex(codexHome){
  return {
    schemaVersion: SCHEMA_VERSION,
    indexerVersion: INDEXER_VERSION,
    revision: 0,
    codexHome,
    updatedAt: 0,
    lastScan: null,
    files: {},
  };
}

/**
 * Load index from disk. Incompatible schema/indexer versions yield an empty
 * index (rebuilt by next scan). Corrupt JSON is quarantined for diagnostics.
 */
export function loadIndex(dataDir, codexHome){
  const fp = indexFilePath(dataDir);
  if (!fs.existsSync(fp)) {
    return {index: createEmptyIndex(codexHome), exists: false, corrupt: false, incompatible: false};
  }
  let raw;
  try { raw = fs.readFileSync(fp, 'utf8'); }
  catch (e) { return {index: createEmptyIndex(codexHome), exists: true, corrupt: false, readError: String(e)}; }
  let j;
  try { j = JSON.parse(raw); }
  catch (e) {
    try { fs.renameSync(fp, `${fp}.corrupt-${Date.now()}`); } catch {}
    return {index: createEmptyIndex(codexHome), exists: true, corrupt: true, error: String(e)};
  }
  if (!j || typeof j !== 'object' || j.schemaVersion !== SCHEMA_VERSION || j.indexerVersion !== INDEXER_VERSION || !j.files || typeof j.files !== 'object') {
    return {index: createEmptyIndex(codexHome), exists: true, corrupt: false, incompatible: true};
  }
  if (typeof j.revision !== 'number' || !Number.isFinite(j.revision)) j.revision = 0;
  return {index: j, exists: true, corrupt: false, incompatible: false};
}

export function saveIndex(dataDir, index){
  if (!index.updatedAt) index.updatedAt = Date.now();
  writeFileAtomic(indexFilePath(dataDir), JSON.stringify(index));
}

export const PREFS_DEFAULTS = Object.freeze({
  rangeMode: '30d',
  customFrom: null,
  customTo: null,
  granularity: 'day',
  metric: 'tokens',
  sortBy: 'tokens',
  projectIds: [],
  modelIds: [],
});

const RANGE_MODES = ['30d', 'today', 'week', 'month', 'custom'];
const GRANULARITIES = ['day', 'week', 'month'];
const METRICS = ['tokens', 'usd'];
const SORT_BYS = ['tokens', 'usd'];
const PREFS_KEYS = new Set(['rangeMode', 'customFrom', 'customTo', 'granularity', 'metric', 'sortBy', 'projectIds', 'modelIds', 'version']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Strictly validate UI preferences (used by set_usage_prefs). Throws Error
 * with a Chinese message on any invalid field.
 */
export function validatePrefs(input){
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('参数必须是一个对象');
  for (const k of Object.keys(input)) {
    if (!PREFS_KEYS.has(k)) throw new Error(`不支持的字段：${k}`);
  }
  const out = {...PREFS_DEFAULTS, projectIds: [], modelIds: []};
  if (input.rangeMode !== undefined) {
    if (!RANGE_MODES.includes(input.rangeMode)) throw new Error('rangeMode 必须是 30d、today、week、month 或 custom');
    out.rangeMode = input.rangeMode;
  }
  for (const k of ['customFrom', 'customTo']) {
    if (input[k] === undefined || input[k] === null) continue;
    if (typeof input[k] !== 'string' || !DATE_RE.test(input[k])) throw new Error(`${k} 必须是 YYYY-MM-DD 日期`);
    out[k] = input[k];
  }
  if (out.rangeMode === 'custom') {
    if (!out.customFrom || !out.customTo) throw new Error('自定义范围需要同时提供 customFrom 和 customTo');
    if (out.customFrom > out.customTo) throw new Error('customFrom 不能晚于 customTo');
  }
  if (input.granularity !== undefined) {
    if (!GRANULARITIES.includes(input.granularity)) throw new Error('granularity 必须是 day、week 或 month');
    out.granularity = input.granularity;
  }
  if (input.metric !== undefined) {
    if (!METRICS.includes(input.metric)) throw new Error('metric 必须是 tokens 或 usd');
    out.metric = input.metric;
  }
  if (input.sortBy !== undefined) {
    if (!SORT_BYS.includes(input.sortBy)) throw new Error('sortBy 必须是 tokens 或 usd');
    out.sortBy = input.sortBy;
  }
  for (const k of ['projectIds', 'modelIds']) {
    if (input[k] === undefined) continue;
    if (!Array.isArray(input[k])) throw new Error(`${k} 必须是字符串数组`);
    if (input[k].length > 200) throw new Error(`${k} 超过 200 项上限`);
    const seen = new Set();
    const list = [];
    for (const v of input[k]) {
      if (typeof v !== 'string' || !v || v.length > 160) throw new Error(`${k} 含非法元素`);
      if (!seen.has(v)) { seen.add(v); list.push(v); }
    }
    out[k] = list;
  }
  return out;
}

export function readPrefs(dataDir){
  const fp = prefsFilePath(dataDir);
  if (!fs.existsSync(fp)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
    // Permissive restore: validate known fields, fall back to defaults for bad ones.
    const clean = {rangeMode: RANGE_MODES.includes(raw.rangeMode) ? raw.rangeMode : '30d'};
    clean.customFrom = typeof raw.customFrom === 'string' && DATE_RE.test(raw.customFrom) ? raw.customFrom : null;
    clean.customTo = typeof raw.customTo === 'string' && DATE_RE.test(raw.customTo) ? raw.customTo : null;
    if (clean.rangeMode === 'custom' && (!clean.customFrom || !clean.customTo || clean.customFrom > clean.customTo)) clean.rangeMode = '30d';
    clean.granularity = GRANULARITIES.includes(raw.granularity) ? raw.granularity : 'day';
    clean.metric = METRICS.includes(raw.metric) ? raw.metric : 'tokens';
    clean.sortBy = SORT_BYS.includes(raw.sortBy) ? raw.sortBy : 'tokens';
    clean.projectIds = Array.isArray(raw.projectIds) ? raw.projectIds.filter((x) => typeof x === 'string' && x.length <= 160).slice(0, 200) : [];
    clean.modelIds = Array.isArray(raw.modelIds) ? raw.modelIds.filter((x) => typeof x === 'string' && x.length <= 160).slice(0, 200) : [];
    return clean;
  } catch {
    return null;
  }
}

export function writePrefs(dataDir, prefs){
  writeFileAtomic(prefsFilePath(dataDir), JSON.stringify(prefs));
  return prefs;
}