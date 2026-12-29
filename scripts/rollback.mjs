import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  ORIGINAL_POC_SHA256, LAUNCHER_MARKER, LAUNCHER_BYTES, LAUNCHER_SHA256,
  sha256Hex, isOriginalPoc, isExactLauncher,
} from './launcher.mjs';

export {ORIGINAL_POC_SHA256, LAUNCHER_MARKER, LAUNCHER_BYTES, LAUNCHER_SHA256};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT = path.resolve(ROOT, '..');

function parseArgs(argv){
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const k = argv[i].slice(2);
    out[k] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  return out;
}
const fail = (msg, code = 1) => { console.error(`[rollback] 已中止：${msg}`); process.exit(code); };

function writeFileAtomic(filePath, data){
  const dir = path.dirname(filePath);
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, data);
  try {
    fs.renameSync(tmp, filePath);
  } catch (e) {
    try { fs.unlinkSync(filePath); } catch {}
    fs.renameSync(tmp, filePath);
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
  }
}

const args = parseArgs(process.argv.slice(2));
const outputs = path.resolve(args.outputs || path.join(PROJECT, 'outputs'));
const entry = path.join(outputs, 'powertools-poc.mjs');
const backup = path.join(outputs, 'powertools-poc.orig.mjs');

// 1) Backup must exist and match the known original PoC hash (not just self-consistent).
if (!fs.existsSync(backup)) fail(`找不到原版备份：${backup}。无法回滚（若从未切换则无需回滚）。`);
const backupBuf = fs.readFileSync(backup);
if (!isOriginalPoc(backupBuf)) {
  fail(`原版备份校验失败（sha256=${sha256Hex(backupBuf)}，期望 ${ORIGINAL_POC_SHA256}），备份可能已损坏或被替换，拒绝回滚。`);
}

// 2) Refuse to overwrite an entry that is not the exact known launcher (or the
// exact original PoC, which is already rolled back). Marker text alone is not enough.
if (fs.existsSync(entry)) {
  const entryBuf = fs.readFileSync(entry);
  if (isOriginalPoc(entryBuf)) {
    console.log('[rollback] 入口已经是原版 PoC，无需回滚。');
    process.exit(0);
  }
  if (!isExactLauncher(entryBuf)) {
    const hasMarker = entryBuf.toString('utf8').includes(LAUNCHER_MARKER);
    fail(`目标入口不是原版 PoC 也不是已知的薄启动文件模板${hasMarker ? '（含标记但内容已被修改）' : ''}（当前 sha256=${sha256Hex(entryBuf)}，启动模板期望 ${LAUNCHER_SHA256}），拒绝覆盖用户内容。`);
  }
}

// 3) Restore atomically and verify against the known PoC hash and exact bytes.
writeFileAtomic(entry, backupBuf);
const restoredBuf = fs.readFileSync(entry);
if (!isOriginalPoc(restoredBuf)) {
  fail(`回滚后入口校验失败（sha256=${sha256Hex(restoredBuf)}），请手动检查入口文件。`);
}
console.log(`[rollback] 已恢复并校验原版 PoC 入口：${entry} (sha256=${ORIGINAL_POC_SHA256.slice(0, 16)}…)`);
console.log('[rollback] 未修改 config.toml，未重启 Codex。请手动重启/重载 Codex 客户端后验证。');