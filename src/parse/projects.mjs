import {sha1Hex} from '../util/hash.mjs';

export const UNLINKED_PROJECT_ID = '__unlinked__';
export const UNLINKED_PROJECT_LABEL = '未关联项目';

export function normalizePathKey(p){
  if (typeof p !== 'string' || !p.trim()) return null;
  let s = p.trim().replace(/\\/g, '/').replace(/\/+/g, '/');
  if (s.length > 1) s = s.replace(/\/+$/, '');
  return s.toLowerCase();
}

/**
 * Choose the project root for a cwd: longest matching workspace root that
 * contains cwd; otherwise the normalized cwd itself.
 */
export function pickProjectRoot(cwdRaw, roots){
  const cwd = normalizePathKey(cwdRaw);
  if (!cwd) return null;
  let best = null;
  for (const r of roots || []) {
    const rk = normalizePathKey(r);
    if (!rk) continue;
    if (cwd === rk || cwd.startsWith(rk.endsWith('/') ? rk : `${rk}/`)) {
      if (!best || rk.length > best.length) best = rk;
    }
  }
  return best || cwd;
}

function segments(key){
  return key.split('/').filter(Boolean);
}

/**
 * Build a project registry: normalized path key -> {id, label, pathKey}.
 * Labels come from local aliases when configured, otherwise the shortest
 * unique suffix of path segments (leaf first, extended upwards on collision).
 */
export function buildProjectRegistry(pathKeys, aliases = {}){
  const uniq = [...new Set(pathKeys.filter((k) => typeof k === 'string' && k))].sort();
  const aliasMap = new Map();
  for (const [k, v] of Object.entries(aliases || {})) {
    const nk = normalizePathKey(k);
    if (nk && typeof v === 'string' && v.trim()) aliasMap.set(nk, v.trim());
  }
  const labels = new Map();
  const depth = new Map();
  for (const k of uniq) {
    if (aliasMap.has(k)) labels.set(k, aliasMap.get(k));
    else depth.set(k, 1);
  }
  const MAX_DEPTH = 32;
  for (let iter = 0; iter < MAX_DEPTH; iter++) {
    // assign labels for non-aliased keys at current depth
    for (const k of depth.keys()) {
      const segs = segments(k);
      const d = Math.min(depth.get(k), Math.max(1, segs.length));
      labels.set(k, segs.slice(-d).join('/') || k);
    }
    // find collisions (case-insensitive for display uniqueness)
    const byLabel = new Map();
    for (const k of uniq) {
      const l = labels.get(k).toLowerCase();
      if (!byLabel.has(l)) byLabel.set(l, []);
      byLabel.get(l).push(k);
    }
    let changed = false;
    for (const group of byLabel.values()) {
      if (group.length < 2) continue;
      for (const k of group) {
        if (!depth.has(k)) continue;
        const segs = segments(k);
        if (depth.get(k) < segs.length) {
          depth.set(k, depth.get(k) + 1);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  const byKey = new Map();
  const list = [];
  for (const k of uniq) {
    const entry = {id: `p_${sha1Hex(k).slice(0, 10)}`, label: labels.get(k), pathKey: k};
    byKey.set(k, entry);
    list.push(entry);
  }
  return {byKey, list};
}

export function loadAliases(filePath, fsModule){
  try {
    const fs = fsModule;
    if (!fs.existsSync(filePath)) return {};
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (raw && typeof raw.projects === 'object' && raw.projects) return raw.projects;
    return {};
  } catch {
    return {};
  }
}