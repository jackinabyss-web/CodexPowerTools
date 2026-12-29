import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {tmpDir, rmrf} from '../fixtures/helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const SWITCH = path.join(ROOT, 'scripts', 'switch.mjs');
const ROLLBACK = path.join(ROOT, 'scripts', 'rollback.mjs');
const ORIGINAL_POC = path.join(ROOT, 'fixtures', 'sidebar-v0.mjs');
const ORIGINAL_SHA = '036e72ca8e6ba53f5991c8e4114024f25a4e20e2e64e6c61fb662f073bace618';
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function run(script, args){
  const r = spawnSync(process.execPath, [script, ...args], {encoding: 'utf8'});
  return {status: r.status, stdout: r.stdout || '', stderr: r.stderr || ''};
}

function makeFixture(root){
  const outputs = path.join(root, 'outputs');
  const dist = path.join(root, 'powertools', 'dist');
  fs.mkdirSync(outputs, {recursive: true});
  const orig = fs.readFileSync(ORIGINAL_POC);
  assert.equal(sha256(orig), ORIGINAL_SHA, 'test fixture source PoC must match known original hash');
  fs.writeFileSync(path.join(outputs, 'powertools-poc.mjs'), orig);
  for (const [rel, body] of [['lib/server.mjs', '// built server\n'], ['panel.html', '<!doctype html>\n'], ['pricing/pricing.json', '{"version":"test"}\n']]) {
    fs.mkdirSync(path.dirname(path.join(dist, rel)), {recursive: true});
    fs.writeFileSync(path.join(dist, rel), body);
  }
  return {outputs, dist, entry: path.join(outputs, 'powertools-poc.mjs'), backup: path.join(outputs, 'powertools-poc.orig.mjs')};
}

test('switch then rollback on isolated copy preserves exact original bytes and validates backup', () => {
  const root = tmpDir('pt-sw-');
  try {
    const f = makeFixture(root);
    const original = fs.readFileSync(f.entry);
    const sw = run(SWITCH, ['--outputs', f.outputs, '--dist', f.dist]);
    assert.equal(sw.status, 0, sw.stderr + sw.stdout);
    assert.equal(fs.existsSync(f.backup), true);
    assert.equal(sha256(fs.readFileSync(f.backup)), ORIGINAL_SHA);
    const entryText = fs.readFileSync(f.entry, 'utf8');
    assert.ok(entryText.includes('Codex PowerTools v1 thin launcher'));
    assert.ok(entryText.includes("import {runStdioServer} from '../powertools/dist/lib/server.mjs';"));
    assert.ok(entryText.includes('await runStdioServer();'));
    // idempotent switch
    const sw2 = run(SWITCH, ['--outputs', f.outputs, '--dist', f.dist]);
    assert.equal(sw2.status, 0, sw2.stderr);
    // rollback
    const rb = run(ROLLBACK, ['--outputs', f.outputs]);
    assert.equal(rb.status, 0, rb.stderr + rb.stdout);
    assert.equal(sha256(fs.readFileSync(f.entry)), ORIGINAL_SHA);
    assert.deepEqual(fs.readFileSync(f.entry), original);
    // idempotent rollback
    const rb2 = run(ROLLBACK, ['--outputs', f.outputs]);
    assert.equal(rb2.status, 0, rb2.stderr);
    assert.equal(sha256(fs.readFileSync(f.entry)), ORIGINAL_SHA);
  } finally { rmrf(root); }
});

test('switch aborts on corrupted existing backup and never overwrites entry or backup', () => {
  const root = tmpDir('pt-sw-badbak-');
  try {
    const f = makeFixture(root);
    const original = fs.readFileSync(f.entry);
    fs.writeFileSync(f.backup, '// corrupted backup\n');
    const sw = run(SWITCH, ['--outputs', f.outputs, '--dist', f.dist]);
    assert.notEqual(sw.status, 0);
    assert.equal(sha256(fs.readFileSync(f.entry)), ORIGINAL_SHA);
    assert.deepEqual(fs.readFileSync(f.entry), original);
    assert.equal(fs.readFileSync(f.backup, 'utf8'), '// corrupted backup\n');
    // rollback must also refuse a corrupted backup rather than comparing it only to itself
    const rb = run(ROLLBACK, ['--outputs', f.outputs]);
    assert.notEqual(rb.status, 0);
    assert.deepEqual(fs.readFileSync(f.entry), original);
  } finally { rmrf(root); }
});

test('switch aborts when target entry was already modified by user', () => {
  const root = tmpDir('pt-sw-mod-');
  try {
    const f = makeFixture(root);
    const modified = fs.readFileSync(f.entry, 'utf8') + '\n// user custom change\n';
    fs.writeFileSync(f.entry, modified);
    const sw = run(SWITCH, ['--outputs', f.outputs, '--dist', f.dist]);
    assert.notEqual(sw.status, 0);
    assert.equal(fs.readFileSync(f.entry, 'utf8'), modified);
    assert.equal(fs.existsSync(f.backup), false);
  } finally { rmrf(root); }
});

test('rollback refuses to overwrite an entry modified by user after switch', () => {
  const root = tmpDir('pt-rb-mod-');
  try {
    const f = makeFixture(root);
    const sw = run(SWITCH, ['--outputs', f.outputs, '--dist', f.dist]);
    assert.equal(sw.status, 0, sw.stderr);
    const userEntry = '// user replaced launcher\nconsole.log("custom");\n';
    fs.writeFileSync(f.entry, userEntry);
    const rb = run(ROLLBACK, ['--outputs', f.outputs]);
    assert.notEqual(rb.status, 0);
    assert.equal(fs.readFileSync(f.entry, 'utf8'), userEntry);
    // backup remains valid and intact
    assert.equal(sha256(fs.readFileSync(f.backup)), ORIGINAL_SHA);
  } finally { rmrf(root); }
});

test('switch aborts when any of the three build artifacts is missing or empty', () => {
  for (const rel of ['lib/server.mjs', 'panel.html', 'pricing/pricing.json']) {
    const root = tmpDir('pt-sw-art-');
    try {
      const f = makeFixture(root);
      const p = path.join(f.dist, rel);
      fs.rmSync(p);
      const sw = run(SWITCH, ['--outputs', f.outputs, '--dist', f.dist]);
      assert.notEqual(sw.status, 0, `missing ${rel}`);
      assert.equal(sha256(fs.readFileSync(f.entry)), ORIGINAL_SHA);
      assert.equal(fs.existsSync(f.backup), false);
      // empty file also rejected
      fs.writeFileSync(p, '');
      const sw2 = run(SWITCH, ['--outputs', f.outputs, '--dist', f.dist]);
      assert.notEqual(sw2.status, 0, `empty ${rel}`);
      assert.equal(sha256(fs.readFileSync(f.entry)), ORIGINAL_SHA);
    } finally { rmrf(root); }
  }
});

test('rollback and switch reject a launcher that keeps the marker but has been modified', () => {
  const root = tmpDir('pt-rb-markermod-');
  try {
    const f = makeFixture(root);
    const sw = run(SWITCH, ['--outputs', f.outputs, '--dist', f.dist]);
    assert.equal(sw.status, 0, sw.stderr);
    const modified = fs.readFileSync(f.entry, 'utf8') + '// user appended line\n';
    fs.writeFileSync(f.entry, modified);
    // rollback must not overwrite modified launcher even though marker exists
    const rb = run(ROLLBACK, ['--outputs', f.outputs]);
    assert.notEqual(rb.status, 0);
    assert.match(rb.stderr + rb.stdout, /已修改|拒绝|期望/);
    assert.equal(fs.readFileSync(f.entry, 'utf8'), modified);
    // switch must treat it as unknown content too (not idempotent by marker)
    const sw2 = run(SWITCH, ['--outputs', f.outputs, '--dist', f.dist]);
    assert.notEqual(sw2.status, 0);
    assert.equal(fs.readFileSync(f.entry, 'utf8'), modified);
    assert.equal(sha256(fs.readFileSync(f.backup)), ORIGINAL_SHA);
    // exact launcher rollback still works from a fresh switch
    fs.writeFileSync(f.entry, fs.readFileSync(f.backup));
    const sw3 = run(SWITCH, ['--outputs', f.outputs, '--dist', f.dist]);
    assert.equal(sw3.status, 0, sw3.stderr);
    const rb2 = run(ROLLBACK, ['--outputs', f.outputs]);
    assert.equal(rb2.status, 0, rb2.stderr);
    assert.equal(sha256(fs.readFileSync(f.entry)), ORIGINAL_SHA);
  } finally { rmrf(root); }
});

test('rollback aborts when backup is missing', () => {
  const root = tmpDir('pt-rb-nobak-');
  try {
    const f = makeFixture(root);
    const rb = run(ROLLBACK, ['--outputs', f.outputs]);
    assert.notEqual(rb.status, 0);
    assert.equal(sha256(fs.readFileSync(f.entry)), ORIGINAL_SHA);
  } finally { rmrf(root); }
});

test('real dist artifacts required by switch exist after build', () => {
  const dist = path.join(ROOT, 'dist');
  for (const rel of ['lib/server.mjs', 'panel.html', 'pricing/pricing.json']) {
    const st = fs.statSync(path.join(dist, rel));
    assert.ok(st.isFile() && st.size > 0, rel);
  }
});