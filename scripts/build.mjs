import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DIST = path.join(ROOT, 'dist');

const CSS_FILES = [
  'web/styles/tokens.css',
  'web/styles/base.css',
  'web/styles/layout.css',
  'web/styles/components.css',
];

// Explicit order: pure helpers first, DOM helpers/components, then bridge/api/app.
const JS_FILES = [
  'web/js/format.js',
  'web/js/state.js',
  'web/js/chart.js',
  'web/js/components/dom.js',
  'web/js/components/statusBanner.js',
  'web/js/components/header.js',
  'web/js/components/summaryCards.js',
  'web/js/components/filterBar.js',
  'web/js/components/activeChips.js',
  'web/js/components/rangeSummary.js',
  'web/js/components/trendSection.js',
  'web/js/components/rankingTable.js',
  'web/js/components/detailSection.js',
  'web/js/components/coveragePanel.js',
  'web/js/bridge.js',
  'web/js/api.js',
  'web/js/app.js',
];

function read(rel){ return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

function stripModuleSyntax(source, rel){
  const lines = source.split(/\r?\n/);
  const out = [];
  let skippingImport = false;
  for (const line of lines) {
    if (skippingImport) {
      if (/from\s+['"][^'"]+['"];?\s*$/.test(line) || /;\s*$/.test(line)) skippingImport = false;
      continue;
    }
    if (/^\s*import\s/.test(line)) {
      // single-line import, or multi-line import ending with 'from ...;'
      if (!/from\s+['"][^'"]+['"];?\s*$/.test(line) && !/^\s*import\s+['"][^'"]+['"];?\s*$/.test(line)) skippingImport = true;
      continue;
    }
    if (/^\s*export\s*\{[^}]*\}\s*;?\s*$/.test(line)) continue;
    let l = line
      .replace(/^(\s*)export\s+default\s+(function|class)\s+/, '$1$2 ')
      .replace(/^(\s*)export\s+(?=(async\s+)?function\b|const\b|let\b|var\b|class\b)/, '$1');
    out.push(l);
  }
  const cleaned = out.join('\n');
  if (/^\s*(import|export)\s/m.test(cleaned)) {
    throw new Error(`Unstripped module syntax remains in ${rel}`);
  }
  return cleaned;
}

function copyDir(fromRel, toDir){
  const from = path.join(ROOT, fromRel);
  for (const ent of fs.readdirSync(from, {withFileTypes: true})) {
    const src = path.join(from, ent.name);
    const dst = path.join(toDir, ent.name);
    if (ent.isDirectory()) { fs.mkdirSync(dst, {recursive: true}); copyDir(path.join(fromRel, ent.name), dst); }
    else if (ent.isFile()) fs.copyFileSync(src, dst);
  }
}

export function build(){
  fs.rmSync(DIST, {recursive: true, force: true});
  fs.mkdirSync(DIST, {recursive: true});

  // 1) panel.html (inline CSS + JS)
  const css = CSS_FILES.map((f) => `/* ${f} */\n${read(f)}`).join('\n\n');
  const jsParts = [];
  const seenTop = new Map();
  for (const f of JS_FILES) {
    const stripped = stripModuleSyntax(read(f), f);
    for (const line of stripped.split(/\r?\n/)) {
      const m = /^(?:const|let|var|function|async function|class)\s+([A-Za-z_$][\w$]*)/.exec(line);
      if (m) {
        if (seenTop.has(m[1])) throw new Error(`Duplicate top-level identifier ${m[1]} in ${f} (already in ${seenTop.get(m[1])})`);
        seenTop.set(m[1], f);
      }
    }
    jsParts.push(`/* ===== ${f} ===== */\n${stripped}`);
  }
  const js = `(function () {\n'use strict';\n${jsParts.join('\n\n')}\n})();`;
  const html = read('web/index.html').replace('/*__PT_CSS__*/', () => css).replace('/*__PT_JS__*/', () => js);
  fs.writeFileSync(path.join(DIST, 'panel.html'), html, 'utf8');

  // 2) server dist: dist/lib/** (copy of src), dist/pricing/pricing.json
  const libDir = path.join(DIST, 'lib');
  fs.mkdirSync(libDir, {recursive: true});
  copyDir('src', libDir);
  fs.mkdirSync(path.join(DIST, 'pricing'), {recursive: true});
  fs.copyFileSync(path.join(ROOT, 'pricing', 'pricing.json'), path.join(DIST, 'pricing', 'pricing.json'));

  const size = fs.statSync(path.join(DIST, 'panel.html')).size;
  console.log(`built dist/panel.html (${size} bytes), dist/lib/**, dist/pricing/pricing.json`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  build();
}