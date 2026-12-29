import fs from 'node:fs';
import path from 'node:path';
import fsp from 'node:fs/promises';
import {listLogFiles} from '../logs/scanner.mjs';
import {forEachZstLine, readPlainTail, readHeadBytes} from '../logs/reader.mjs';
import {createParseState, extractLines, lineMayMatter} from '../parse/extractor.mjs';
import {reduceTimeline} from '../parse/timeline.mjs';
import {
  pickProjectRoot, buildProjectRegistry, loadAliases,
  UNLINKED_PROJECT_ID, UNLINKED_PROJECT_LABEL,
} from '../parse/projects.mjs';
import {sha1Hex} from '../util/hash.mjs';
import {acquireLock} from '../util/lock.mjs';
import {sleep} from '../util/paths.mjs';
import {
  loadIndex, saveIndex, createEmptyIndex, lockFilePath, indexFilePath,
  SCHEMA_VERSION, INDEXER_VERSION,
} from './store.mjs';
import {priceEvent} from '../pricing/calc.mjs';
import {localDateKeyOf, resolveTimezone} from '../query/time.mjs';
import {resolveCodexHome, resolveDataDir, ensureDir} from '../util/paths.mjs';

export const UNKNOWN_MODEL_ID = '__unknown__';
export const UNKNOWN_MODEL_LABEL = '未知模型';
const MAX_ERRORS_PER_FILE = 50;

function emptySnapshot(priceTable){
  return {
    events: [],
    anomalies: [],
    unattributed: {input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0, total: 0, count: 0},
    threadsCount: 0,
    projects: [],
    projectById: new Map(),
    eventsCount: 0,
    earliestMs: null,
    latestMs: null,
    earliestDate: null,
    latestDate: null,
    priceTableMeta: priceTable ? priceTable.meta() : null,
    builtAt: 0,
  };
}

// Identity of the index content a snapshot was built from. Revision + persisted
// updatedAt + file count change whenever a scan persists changes or another
// instance publishes a newer index. lastScan metadata is intentionally excluded
// so a no-change refresh does not force a snapshot rebuild.
function indexSourceOf(index){
  const fileCount = index && index.files ? Object.keys(index.files).length : 0;
  return `${(index && index.revision) || 0}|${(index && index.updatedAt) || 0}|${fileCount}`;
}

function statStamp(filePath){
  try {
    const st = fs.statSync(filePath);
    return `${st.size}:${st.mtimeMs}:${st.ino}`;
  } catch {
    return 'missing';
  }
}

export class IndexService {
  constructor({
    codexHome,
    dataDir,
    priceTable,
    aliasesPath = null,
    concurrency = 6,
    lockTimeoutMs = 15000,
    lockStaleMs = 120000,
    tz = null,
    now = () => Date.now(),
    logger = null,
  } = {}){
    this.codexHome = codexHome || resolveCodexHome();
    this.dataDir = dataDir || resolveDataDir();
    this.priceTable = priceTable;
    this.aliasesPath = aliasesPath || path.join(this.dataDir, 'aliases.json');
    this.concurrency = Math.max(1, concurrency);
    this.lockTimeoutMs = lockTimeoutMs;
    this.lockStaleMs = lockStaleMs;
    this.tz = resolveTimezone(tz);
    this.now = now;
    this.logger = logger;

    this.index = createEmptyIndex(this.codexHome);
    this.revision = 0;
    this.snapshot = emptySnapshot(this.priceTable);
    this.snapshotRevision = 0;
    this.snapshotSource = null;
    this.diskStamp = 'missing';
    this.status = 'idle';
    this.partial = false;
    this.lastSuccessAt = null;
    this.lastDurationMs = null;
    this.lastError = null;
    this.progress = {phase: 'idle', filesTotal: 0, filesDone: 0, bytesTotal: 0, bytesDone: 0, percent: 0};
    this.inflight = null;
    this.loaded = false;
    this.stats = {scans: 0, zstDecompressions: 0, plainFullReads: 0, plainTailReads: 0, snapshotBuilds: 0};
  }

  init(){
    ensureDir(this.dataDir);
    this._loadFromDisk();
    return this;
  }

  _loadFromDisk(){
    const res = loadIndex(this.dataDir, this.codexHome);
    this.index = res.index;
    this.revision = res.index.revision || 0;
    this.diskStamp = statStamp(indexFilePath(this.dataDir));
    this.loaded = true;
    const ls = res.index.lastScan;
    if (ls && ls.lastSuccessAt && Object.keys(res.index.files || {}).length >= 0 && res.exists && !res.corrupt && !res.incompatible) {
      this.lastSuccessAt = ls.lastSuccessAt;
      this.lastDurationMs = ls.durationMs ?? null;
      this.partial = (ls.filesFailed || 0) > 0;
      this.status = 'ready';
    } else {
      this.status = 'idle';
    }
    try {
      this.snapshot = this._buildSnapshot(this.index);
      this.snapshotRevision = this.revision;
      this.snapshotSource = indexSourceOf(this.index);
    } catch (e) {
      this.snapshot = emptySnapshot(this.priceTable);
      this.snapshotRevision = 0;
      this.snapshotSource = null;
      this.lastError = {code: 'SNAPSHOT_FAILED', message: `索引构建失败：${e && e.message ? e.message : e}`};
    }
    return res;
  }

  _buildSnapshot(index){
    const reduced = reduceTimeline(index.files || {});
    const aliases = loadAliases(this.aliasesPath, fs);
    const eventsRaw = reduced.events;
    const projectKeys = new Array(eventsRaw.length);
    for (let i = 0; i < eventsRaw.length; i++) {
      const ev = eventsRaw[i];
      const info = reduced.threadsInfo.get(ev.threadId);
      let roots = [];
      if (info) {
        roots = info.metaCwd ? [...info.roots, info.metaCwd] : [...info.roots];
      }
      projectKeys[i] = pickProjectRoot(ev.cwd, roots);
    }
    const registry = buildProjectRegistry(projectKeys.filter(Boolean), aliases);
    const events = new Array(eventsRaw.length);
    for (let i = 0; i < eventsRaw.length; i++) {
      const ev = eventsRaw[i];
      const pk = projectKeys[i];
      const proj = pk ? registry.byKey.get(pk) : null;
      const modelId = ev.model || UNKNOWN_MODEL_ID;
      const dateKey = localDateKeyOf(ev.ts, this.tz);
      const priced = priceEvent(ev, this.priceTable, dateKey);
      events[i] = {
        key: ev.key,
        ts: ev.ts,
        modelId,
        projectId: proj ? proj.id : UNLINKED_PROJECT_ID,
        dateKey,
        input: ev.input,
        cached: ev.cached,
        cacheWrite: ev.cacheWrite,
        output: ev.output,
        reasoning: ev.reasoning,
        total: ev.total,
        flags: ev.flags,
        priced: priced.priced,
        picoUsd: priced.priced ? priced.picoUsd : 0n,
        priceReason: priced.priced ? null : priced.reason,
      };
    }
    let earliestMs = null, latestMs = null;
    if (events.length) { earliestMs = events[0].ts; latestMs = events[events.length - 1].ts; }
    // Surface per-file errors (corrupt zstd, bad lines, read errors) in the anomaly ledger.
    const anomalies = (reduced.anomalies || []).map((a) => ({...a}));
    const fileErr = new Map();
    const errMap = {parse_error: 'parseError', zstd_error: 'zstdError', read_error: 'readError', bad_timestamp: 'badTimestamp'};
    for (const rec of Object.values(index.files || {})) {
      if (!rec || !rec.errorCount) continue;
      const errs = Array.isArray(rec.errors) ? rec.errors : [];
      const scale = errs.length > 0 ? Math.max(1, Math.round(rec.errorCount / errs.length)) : 1;
      for (const e of errs) {
        const t = errMap[e.type] || e.type || 'fileError';
        fileErr.set(t, (fileErr.get(t) || 0) + scale);
      }
    }
    for (const [type, count] of fileErr) anomalies.push({type, count, tokens: 0, evidence: []});
    anomalies.sort((a, b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : 0));
    return {
      events,
      anomalies,
      unattributed: reduced.unattributed,
      threadsCount: reduced.threadsCount,
      projects: registry.list,
      projectById: new Map(registry.list.map((p) => [p.id, p])),
      eventsCount: events.length,
      earliestMs,
      latestMs,
      earliestDate: earliestMs !== null ? localDateKeyOf(earliestMs, this.tz) : null,
      latestDate: latestMs !== null ? localDateKeyOf(latestMs, this.tz) : null,
      priceTableMeta: this.priceTable.meta(),
      builtAt: this.now(),
    };
  }

  getSnapshot(){ return this.snapshot; }

  getStatus(){
    return {
      status: this.status,
      partial: this.partial,
      progress: {...this.progress},
      lastSuccessAt: this.lastSuccessAt,
      durationMs: this.lastDurationMs,
      lastError: this.lastError,
      revision: this.revision,
      snapshotRevision: this.snapshotRevision,
      snapshotSource: this.snapshotSource,
      snapshotEvents: this.snapshot ? this.snapshot.eventsCount : 0,
      schemaVersion: SCHEMA_VERSION,
      indexerVersion: INDEXER_VERSION,
      timezone: this.tz,
    };
  }

  /**
   * Ensure an incremental scan has been performed. Joins an in-flight scan if one
   * exists. When maxWaitMs > 0 the caller waits at most that long; the scan keeps
   * running in the background and status is observable via getStatus().
   */
  async ensureFresh({checkUpdates = true, maxWaitMs = 0, reason = 'query'} = {}){
    if (!this.loaded) this._loadFromDisk();
    if (!checkUpdates) return {started: false, joined: false};
    let joined = false;
    if (this.inflight) {
      joined = true;
    } else {
      const p = this._runScan(reason).catch((e) => {
        this.lastError = {code: 'SCAN_FAILED', message: e && e.message ? e.message : String(e)};
        if (!this.snapshot.eventsCount) this.status = 'error';
      }).finally(() => {
        if (this.inflight === p) this.inflight = null;
      });
      this.inflight = p;
    }
    if (maxWaitMs > 0) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, maxWaitMs);
        this.inflight.then(() => { clearTimeout(timer); resolve(); }, () => { clearTimeout(timer); resolve(); });
      });
    }
    return {started: !joined, joined};
  }

  async _runScan(reason){
    this.stats.scans++;
    const start = this.now();
    this.status = 'scanning';
    this.partial = true;
    this.lastError = null;
    this.progress = {phase: 'lock', filesTotal: 0, filesDone: 0, bytesTotal: 0, bytesDone: 0, percent: 0};
    let lock = null;
    try {
      lock = await acquireLock(lockFilePath(this.dataDir), {
        timeoutMs: this.lockTimeoutMs,
        staleMs: this.lockStaleMs,
        onWait: () => { this.progress.phase = 'waiting-lock'; },
      });
      if (!lock) {
        this.lastError = {code: 'LOCK_TIMEOUT', message: '另一个 PowerTools 实例正在更新索引，请稍后重试'};
        this.status = this.snapshot.eventsCount ? 'ready' : 'error';
        this.partial = this.snapshot.eventsCount ? this.partial : true;
        return;
      }
      // Under the lock, adopt the persisted index so concurrent instances never
      // overwrite newer state with older in-memory data. When the index file has
      // not changed since we last loaded/saved it, reuse the in-memory object and
      // skip re-reading the (multi-megabyte) JSON file.
      const idxPath = indexFilePath(this.dataDir);
      const stamp = statStamp(idxPath);
      let disk;
      if (stamp === this.diskStamp && this.loaded) {
        disk = {index: this.index, exists: stamp !== 'missing', corrupt: false, incompatible: false, fromCache: true};
      } else {
        disk = loadIndex(this.dataDir, this.codexHome);
      }
      const diskUsable = disk.exists && !disk.corrupt && !disk.incompatible;
      const base = diskUsable ? {...disk.index} : createEmptyIndex(this.codexHome);
      if (!disk.fromCache) this.diskStamp = stamp;

      const scan = await this._scanFiles(base);

      base.files = scan.files;
      const finishedAt = this.now();
      const lastScan = {
        lastSuccessAt: new Date(finishedAt).toISOString(),
        durationMs: finishedAt - start,
        filesTotal: scan.filesTotal,
        filesOk: scan.filesOk,
        filesFailed: scan.filesFailed,
        unchanged: scan.unchanged,
        changed: scan.changed,
        removed: scan.removed,
        errors: scan.errors.slice(0, 50),
      };
      base.lastScan = lastScan;
      base.codexHome = this.codexHome;

      const needSave = scan.changed > 0 || scan.removed > 0 || !disk.exists || disk.corrupt || disk.incompatible;
      // Compute the target source identity before building the snapshot so the
      // persisted revision/updatedAt and the in-memory snapshot are published together.
      base.revision = needSave ? ((base.revision || 0) + 1) : (base.revision || 0);
      base.updatedAt = needSave ? finishedAt : (base.updatedAt || 0);
      const targetSource = indexSourceOf(base);

      // Rebuild when we changed something, have no usable snapshot yet, or another
      // instance published an index whose content differs from what the in-memory
      // snapshot was built from (revision/source mismatch).
      const snapshotStale = !this.snapshot || !this.snapshot.builtAt
        || this.snapshotSource !== targetSource
        || this.snapshotRevision !== (base.revision || 0);
      let nextSnapshot = this.snapshot;
      if (needSave || snapshotStale) {
        nextSnapshot = this._buildSnapshot(base);
        this.stats.snapshotBuilds++;
      }

      // Build succeeded: persist (if needed), then publish index + snapshot + status together.
      if (needSave) {
        saveIndex(this.dataDir, base);
        this.diskStamp = statStamp(idxPath);
      }
      this.index = base;
      this.revision = base.revision || 0;
      this.snapshot = nextSnapshot;
      this.snapshotRevision = this.revision;
      this.snapshotSource = targetSource;
      this.lastSuccessAt = lastScan.lastSuccessAt;
      this.lastDurationMs = lastScan.durationMs;
      this.partial = scan.filesFailed > 0;
      this.status = 'ready';
      this.progress = {phase: 'done', filesTotal: scan.filesTotal, filesDone: scan.filesTotal, bytesTotal: scan.bytesTotal, bytesDone: scan.bytesTotal, percent: 100};
    } catch (e) {
      this.lastError = {code: 'SCAN_FAILED', message: e && e.message ? e.message : String(e)};
      this.status = this.snapshot.eventsCount ? 'ready' : 'error';
      if (this.logger) this.logger(`scan failed: ${e && e.stack ? e.stack : e}`);
    } finally {
      if (lock) lock.release();
    }
    void reason;
  }

  _tick(bytes){
    this.progress.filesDone++;
    this.progress.bytesDone += bytes || 0;
    const total = this.progress.filesTotal || 0;
    const pct = this.progress.bytesTotal > 0
      ? Math.round((this.progress.bytesDone / this.progress.bytesTotal) * 100)
      : (total > 0 ? Math.round((this.progress.filesDone / total) * 100) : 100);
    this.progress.percent = Math.max(0, Math.min(100, pct));
  }

  async _scanFiles(base){
    const discovered = listLogFiles(this.codexHome);
    const metas = [];
    for (const d of discovered) {
      if (d.size !== undefined) {
        metas.push({...d, ino: d.ino || 0});
        continue;
      }
      try {
        const st = fs.statSync(d.absPath);
        metas.push({...d, size: st.size, mtimeMs: st.mtimeMs, ino: Number(st.ino) || 0});
      } catch { /* disappeared between listing and stat */ }
    }
    const bytesTotal = metas.reduce((a, m) => a + m.size, 0);
    this.progress.phase = 'scan';
    this.progress.filesTotal = metas.length;
    this.progress.filesDone = 0;
    this.progress.bytesTotal = bytesTotal;
    this.progress.bytesDone = 0;
    this.progress.percent = 0;

    const oldFiles = base.files || {};
    const present = new Set(metas.map((m) => m.relPath));
    const removed = new Set(Object.keys(oldFiles));
    const oldByFp = new Map();
    for (const [rel, rec] of Object.entries(oldFiles)) {
      if (rec && rec.fp) oldByFp.set(`${rec.kind}|${rec.fp.size}|${Math.round(rec.fp.mtimeMs)}|${rec.fp.ino || 0}`, rel);
    }

    const nextFiles = {};
    const queue = [];
    let unchanged = 0;
    let changed = 0;
    let failed = 0;

    for (const fm of metas) {
      removed.delete(fm.relPath);
      const prev = oldFiles[fm.relPath];
      let headHash = null;
      let headLen = 0;
      if (fm.kind === 'jsonl') {
        headLen = Math.min(4096, fm.size);
        try { headHash = sha1Hex(readHeadBytes(fm.absPath, headLen)); } catch { headHash = null; }
      }
      const fp = {size: fm.size, mtimeMs: fm.mtimeMs, ino: fm.ino, headHash, headLen};

      if (prev && prev.fp && prev.kind === fm.kind) {
        const prevErrored = Array.isArray(prev.errors) && prev.errors.length > 0;
        if (fm.kind === 'zst') {
          if (prev.fp.size === fm.size && prev.fp.mtimeMs === fm.mtimeMs && (prev.fp.ino || 0) === fm.ino && !prevErrored) {
            prev.fp = fp;
            nextFiles[fm.relPath] = prev;
            unchanged++;
            this._tick(fm.size);
            continue;
          }
        } else {
          const prevHeadLen = prev.fp.headLen !== undefined ? prev.fp.headLen : Math.min(4096, prev.fp.size || 0);
          let sameHead = false;
          if (prev.fp.headHash && fm.size >= prevHeadLen) {
            try { sameHead = sha1Hex(readHeadBytes(fm.absPath, prevHeadLen)) === prev.fp.headHash; } catch { sameHead = false; }
          }
          const sameIno = (prev.fp.ino || 0) === fm.ino || fm.ino === 0;
          const offset = (prev.cursor && prev.cursor.offset) || 0;
          if (sameHead && sameIno && fm.size >= offset) {
            if (fm.size === prev.fp.size && fm.mtimeMs === prev.fp.mtimeMs && !prevErrored) {
              prev.fp = fp;
              nextFiles[fm.relPath] = prev;
              unchanged++;
              this._tick(fm.size);
              continue;
            }
            if (fm.size >= prev.fp.size) {
              queue.push({fm, fp, prev, action: 'append'});
              continue;
            }
          }
        }
      }

      if (!prev) {
        const fpKey = `${fm.kind}|${fm.size}|${Math.round(fm.mtimeMs)}|${fm.ino || 0}`;
        const cand = oldByFp.get(fpKey);
        if (cand && cand !== fm.relPath && removed.has(cand) && !present.has(cand)) {
          removed.delete(cand);
          const rec = oldFiles[cand];
          rec.fp = fp;
          nextFiles[fm.relPath] = rec;
          changed++;
          this._tick(fm.size);
          continue;
        }
      }
      queue.push({fm, fp, prev, action: 'parse'});
    }

    let qIndex = 0;
    const workerCount = Math.min(this.concurrency, Math.max(1, queue.length));
    const errorsSummary = [];

    const runOne = async (item) => {
      const {fm, fp, prev, action} = item;
      try {
        let rec;
        if (action === 'append' && prev) {
          rec = await this._appendPlainFile(prev, fm, fp);
        } else if (fm.kind === 'jsonl') {
          rec = await this._parsePlainFile(fm, fp);
        } else {
          rec = await this._parseZstFile(fm, fp);
        }
        rec.thread = rec.thread || (prev && prev.thread) || null;
        nextFiles[fm.relPath] = rec;
        if (rec.errorCount > 0) {
          failed++;
          for (const e of rec.errors.slice(0, 3)) errorsSummary.push({path: fm.relPath, type: e.type});
        }
        changed++;
      } catch (e) {
        failed++;
        nextFiles[fm.relPath] = {
          fp, kind: fm.kind,
          thread: null, cursor: fm.kind === 'jsonl' ? {offset: 0} : undefined,
          state: {model: null, cwd: null, lineNo: 0},
          obs: [],
          errors: [{type: fm.kind === 'zst' ? 'zstd_error' : 'read_error'}],
          errorCount: 1,
        };
        errorsSummary.push({path: fm.relPath, type: fm.kind === 'zst' ? 'zstd_error' : 'read_error'});
      } finally {
        this._tick(fm.size);
      }
    };

    const workers = [];
    for (let w = 0; w < workerCount; w++) {
      workers.push((async () => {
        for (;;) {
          const my = qIndex++;
          if (my >= queue.length) break;
          await runOne(queue[my]);
        }
      })());
    }
    await Promise.all(workers);

    // Files that disappeared from disk (including adopted "moved" sources) are dropped.
    const filesTotal = metas.length;
    let removedCount = 0;
    for (const rel of Object.keys(oldFiles)) if (!(rel in nextFiles)) removedCount++;
    return {
      files: nextFiles,
      filesTotal,
      filesOk: Math.max(0, filesTotal - failed),
      filesFailed: failed,
      unchanged,
      changed,
      removed: removedCount,
      bytesTotal,
      errors: errorsSummary,
    };
  }

  async _parsePlainFile(fm, fp){
    this.stats.plainFullReads++;
    const state = createParseState();
    const obs = [];
    const errors = [];
    const {lines, newOffset} = await readPlainTail(fm.absPath, 0, fm.size);
    extractLines(lines, state, obs, errors);
    return {
      fp, kind: 'jsonl',
      thread: state.thread,
      cursor: {offset: newOffset},
      state: {model: state.model, cwd: state.cwd, lineNo: state.lineNo},
      obs,
      errors: errors.slice(0, MAX_ERRORS_PER_FILE),
      errorCount: errors.length,
    };
  }

  async _appendPlainFile(prev, fm, fp){
    this.stats.plainTailReads++;
    const state = {
      thread: prev.thread || null,
      model: prev.state ? prev.state.model : null,
      cwd: prev.state ? prev.state.cwd : null,
      lineNo: prev.state ? (prev.state.lineNo || 0) : 0,
    };
    const obs = Array.isArray(prev.obs) ? prev.obs.slice() : [];
    const errors = Array.isArray(prev.errors) ? prev.errors.slice() : [];
    const oldOffset = (prev.cursor && prev.cursor.offset) || 0;
    let newOffset = oldOffset;
    if (fm.size > oldOffset) {
      const res = await readPlainTail(fm.absPath, oldOffset, fm.size);
      newOffset = res.newOffset;
      if (res.lines.length) extractLines(res.lines, state, obs, errors);
    }
    return {
      fp, kind: 'jsonl',
      thread: state.thread,
      cursor: {offset: newOffset},
      state: {model: state.model, cwd: state.cwd, lineNo: state.lineNo},
      obs,
      errors: errors.slice(0, MAX_ERRORS_PER_FILE),
      errorCount: errors.length,
    };
  }

  async _parseZstFile(fm, fp){
    this.stats.zstDecompressions++;
    const state = createParseState();
    const obs = [];
    const errors = [];
    let streamError = null;
    try {
      await forEachZstLine(fm.absPath, (line) => {
        if (!lineMayMatter(line)) return;
        extractLines([line], state, obs, errors);
      });
    } catch (e) {
      streamError = e;
      errors.push({type: 'zstd_error'});
    }
    const rec = {
      fp, kind: 'zst',
      thread: state.thread,
      state: {model: state.model, cwd: state.cwd, lineNo: state.lineNo},
      obs,
      errors: errors.slice(0, MAX_ERRORS_PER_FILE),
      errorCount: errors.length,
    };
    if (streamError) rec.streamError = true;
    return rec;
  }
}