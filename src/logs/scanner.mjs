import fs from 'node:fs';
import path from 'node:path';

const ROOT_NAMES = ['sessions', 'archived_sessions'];
const MAX_DEPTH = 32;

/**
 * Discover *.jsonl and *.jsonl.zst under <codexHome>/sessions and
 * <codexHome>/archived_sessions (if present). Symlinks/junctions are never
 * followed (entries are checked with dirent + lstat and skipped).
 * Also returns the stat fingerprints gathered from lstat so the scanner does
 * not need a second stat pass for every log file.
 */
export function listLogFiles(codexHome){
  const out = [];
  for (const rootName of ROOT_NAMES) {
    const rootAbs = path.join(codexHome, rootName);
    try {
      const st = fs.lstatSync(rootAbs);
      if (st.isSymbolicLink() || !st.isDirectory()) continue;
    } catch { continue; }
    walk(rootAbs, rootAbs, rootName, 0, out);
  }
  out.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return out;
}

function walk(dirAbs, rootAbs, rootName, depth, out){
  if (depth > MAX_DEPTH) return;
  let entries;
  try { entries = fs.readdirSync(dirAbs, {withFileTypes: true}); } catch { return; }
  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue;
    const abs = path.join(dirAbs, ent.name);
    if (ent.isDirectory()) {
      walk(abs, rootAbs, rootName, depth + 1, out);
      continue;
    }
    if (!ent.isFile()) continue;
    const name = ent.name;
    const isZst = name.endsWith('.jsonl.zst');
    const isPlain = !isZst && name.endsWith('.jsonl');
    if (!isZst && !isPlain) continue;
    let st;
    try { st = fs.lstatSync(abs); } catch { continue; }
    if (st.isSymbolicLink() || !st.isFile()) continue;
    const rel = path.relative(rootAbs, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    out.push({
      relPath: `${rootName}/${rel.split(path.sep).join('/')}`,
      absPath: abs,
      kind: isZst ? 'zst' : 'jsonl',
      size: st.size,
      mtimeMs: st.mtimeMs,
      ino: Number(st.ino) || 0,
    });
  }
}