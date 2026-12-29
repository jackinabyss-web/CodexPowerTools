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
const REQUIRED_ARTIFACTS = ['lib/server.mjs', 'panel.html', 'pricing/pricing.json'];

function parseArgs(argv){
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const k = argv[i].slice(2);
    out[k] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  return out;
}
const fail = (msg, code = 1) => { console.error(`[switch] 已中止：${msg}`); process.exit(code); };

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
const distDir = path.resolve(args.dist || path.join(ROOT, 'dist'));
const entry = path.join(outputs, 'powertools-poc.mjs');
const backup = path.join(outputs, 'powertools-poc.orig.mjs');

// 1) Verify all three build artifacts exist and are non-empty.
for (const rel of REQUIRED_ARTIFACTS) {
  const p = path.join(distDir, rel);
  let st = null;
  try { st = fs.statSync(p); } catch {}
  if (!st || !st.isFile() || st.size <= 0) {
    fail(`构建产物缺失或为空：${p}（请先运行 node powertools/scripts/build.mjs）`);
  }
}

// The generated launcher imports ../powertools/dist/lib/server.mjs relative to
// the outputs directory; ensure the validated dist is exactly at that target.
const launcherTarget = path.resolve(path.dirname(entry), '..', 'powertools', 'dist', 'lib', 'server.mjs');
const validatedTarget = path.resolve(distDir, 'lib', 'server.mjs');
const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
if (norm(launcherTarget) !== norm(validatedTarget)) {
  fail(`隔离/自定义目录布局不匹配：薄启动文件固定导入 ${launcherTarget}，但校验的 dist 是 ${validatedTarget}。请将隔离副本布置为 <root>/outputs 与 <root>/powertools/dist。`);
}

// 2) Verify target entry: exact original PoC or exact known launcher only.
if (!fs.existsSync(entry)) fail(`找不到入口文件：${entry}`);
const entryBuf = fs.readFileSync(entry);
if (isExactLauncher(entryBuf)) {
  console.log('[switch] 入口已经是已知的 v1 薄启动文件，无需重复切换。');
  process.exit(0);
}
if (!isOriginalPoc(entryBuf)) {
  fail(`目标入口既不是原版 PoC 也不是已知的薄启动文件（当前 sha256=${sha256Hex(entryBuf)}，原版期望 ${ORIGINAL_POC_SHA256}，启动模板期望 ${LAUNCHER_SHA256}），可能已被修改，拒绝切换。`);
}

// 3) Verify / create the original backup. An existing backup must match the known hash.
if (fs.existsSync(backup)) {
  const backupBuf = fs.readFileSync(backup);
  if (!isOriginalPoc(backupBuf)) {
    fail(`已有备份校验失败（sha256=${sha256Hex(backupBuf)}，期望 ${ORIGINAL_POC_SHA256}），备份可能已损坏或被替换，拒绝切换。`);
  }
  console.log(`[switch] 已有原版备份校验通过，保留不覆盖：${backup}`);
} else {
  fs.writeFileSync(backup, entryBuf);
  if (!isOriginalPoc(fs.readFileSync(backup))) {
    try { fs.unlinkSync(backup); } catch {}
    fail('备份写入后校验失败，未执行切换。');
  }
  console.log(`[switch] 已保存并校验原版 PoC 备份：${backup} (sha256=${ORIGINAL_POC_SHA256.slice(0, 16)}…)`);
}

// 4) Write the exact thin launcher atomically and verify its bytes/hash.
writeFileAtomic(entry, LAUNCHER_BYTES);
const written = fs.readFileSync(entry);
if (!isExactLauncher(written)) {
  fail(`薄启动文件写入校验失败（sha256=${sha256Hex(written)}，期望 ${LAUNCHER_SHA256}），请检查入口文件与备份。`);
}
console.log(`[switch] 已切换入口为薄启动文件：${entry} (sha256=${LAUNCHER_SHA256.slice(0, 16)}…)`);
console.log('[switch] 未修改 config.toml，未重启 Codex。请手动重启/重载 Codex 客户端后验证侧栏入口。');