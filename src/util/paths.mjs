import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export function resolveCodexHome(env = process.env){
  const h = env.CODEX_HOME;
  if (typeof h === 'string' && h.trim()) return path.resolve(h.trim());
  return path.join(os.homedir(), '.codex');
}

export function resolveDataDir(env = process.env){
  const d = env.POWERTOOLS_DATA_DIR;
  if (typeof d === 'string' && d.trim()) return path.resolve(d.trim());
  const base = env.LOCALAPPDATA || env.APPDATA;
  if (typeof base === 'string' && base.trim()) return path.join(base.trim(), 'CodexPowerTools');
  return path.join(os.homedir(), '.codex-powertools');
}

export function ensureDir(dir){
  fs.mkdirSync(dir, {recursive: true});
}

export function sleep(ms){
  return new Promise((resolve) => setTimeout(resolve, ms));
}