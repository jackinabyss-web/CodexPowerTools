/**
 * Thread timeline reducer.
 *
 * Observations from all files (sessions / archived / compressed copies /
 * continued rollout files) are merged per thread (session_meta.id), sorted by
 * time, deduplicated, and reduced with per-source-file cumulative counters,
 * then deduplicated again at thread / cross-thread request level.
 *
 * Key correctness rules:
 *  - Cumulative counters belong to each source file (each rollout can restart
 *    its own counter). A new file may either continue the previous file's
 *    counter exactly (cum_diff == last) or start a fresh counter (reset);
 *    counters from different files are never blindly subtracted/added.
 *  - Identical observations copied across archive/fork files are processed
 *    silently for that copy's own file state and never counted twice.
 *  - Request-level dedupe prefers a unique independent response_id.
 *  - last-only observations are credited once by key and recorded as pending;
 *    only when pending exists may a cumulative recovery partially overlap.
 *    Batched catch-up of a pending last-only amount subtracts the confirmed
 *    part and keeps the unconfirmed remainder pending.
 *  - Impossible component combinations (cached > input, reasoning > output)
 *    are never emitted as events; they are disclosed as componentConflict and
 *    kept out of totals as unattributed tokens.
 */

const MAX_EVIDENCE = 3;
const TUR_MATCH_WINDOW_MS = 120000;
const DIMS = 6;

const zeros6 = () => [0, 0, 0, 0, 0, 0];
const arr6 = (a) => (Array.isArray(a) && a.length === 6 ? a.map((x) => Number(x) || 0) : null);
const eq6 = (a, b) => {
  for (let i = 0; i < DIMS; i++) if ((a[i] || 0) !== (b[i] || 0)) return false;
  return true;
};
const sub6 = (a, b) => {
  const r = new Array(DIMS);
  for (let i = 0; i < DIMS; i++) r[i] = (a[i] || 0) - (b[i] || 0);
  return r;
};
const min6 = (a, b) => {
  const r = new Array(DIMS);
  for (let i = 0; i < DIMS; i++) r[i] = Math.min(a[i] || 0, b[i] || 0);
  return r;
};
const hasNeg = (a) => {
  for (let i = 0; i < DIMS; i++) if (a[i] < 0) return true;
  return false;
};
const allLE = (a, b) => {
  for (let i = 0; i < DIMS; i++) if (a[i] > (b[i] || 0)) return false;
  return true;
};
const allGE = (a, b) => {
  for (let i = 0; i < DIMS; i++) if (a[i] < (b[i] || 0)) return false;
  return true;
};
const isZero6 = (a) => !a.some((x) => x !== 0);

function kindRank(k){ return k === 'r' ? 0 : k === 'c' ? 1 : k === 'n' ? 2 : 3; }

export function reduceTimeline(files){
  const threads = new Map(); // tid -> {tid, obs:[], roots:Set, metaCwd, threadSource}
  for (const [relPath, rec] of Object.entries(files || {})) {
    const tid = (rec.thread && rec.thread.id) || `file:${relPath}`;
    let t = threads.get(tid);
    if (!t) {
      t = {tid, obs: [], roots: new Set(), metaCwd: null, threadSource: null};
      threads.set(tid, t);
    }
    if (rec.thread) {
      if (rec.thread.threadSource && !t.threadSource) t.threadSource = rec.thread.threadSource;
      if (rec.thread.metaCwd && !t.metaCwd) t.metaCwd = rec.thread.metaCwd;
      for (const r of rec.thread.roots || []) t.roots.add(r);
    }
    const obs = Array.isArray(rec.obs) ? rec.obs : [];
    for (let i = 0; i < obs.length; i++) {
      const o = obs[i];
      if (Array.isArray(o) && typeof o[0] === 'string') t.obs.push({o, path: relPath, i});
    }
  }

  const anomalies = new Map();
  const unattributed = {input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0, total: 0, count: 0};
  const note = (type, tokens = 0, evidence = null) => {
    let a = anomalies.get(type);
    if (!a) { a = {type, count: 0, tokens: 0, evidence: []}; anomalies.set(type, a); }
    a.count++;
    const t = Number(tokens);
    if (Number.isFinite(t) && t > 0) a.tokens += t;
    if (evidence && a.evidence.length < MAX_EVIDENCE) a.evidence.push(evidence);
  };
  const addUnattributed = (amt, total) => {
    unattributed.input += Math.max(0, amt[0] || 0);
    unattributed.cached += Math.max(0, amt[1] || 0);
    unattributed.cacheWrite += Math.max(0, amt[2] || 0);
    unattributed.output += Math.max(0, amt[3] || 0);
    unattributed.reasoning += Math.max(0, amt[4] || 0);
    unattributed.total += Math.max(0, total || 0);
    unattributed.count++;
  };

  const allEvents = [];
  const threadsInfo = new Map();

  for (const t of threads.values()) {
    threadsInfo.set(t.tid, {roots: [...t.roots], metaCwd: t.metaCwd, threadSource: t.threadSource});

    t.obs.sort((a, b) => {
      const d = (a.o[1] || 0) - (b.o[1] || 0);
      if (d !== 0) return d;
      const k = kindRank(a.o[0]) - kindRank(b.o[0]);
      if (k !== 0) return k;
      if (a.path !== b.path) return a.path < b.path ? -1 : 1;
      return a.i - b.i;
    });

    // Mark observation-level duplicates across copies (identical timestamp + snapshot).
    // Kept in the list so a copied file's own per-file counter state can be
    // advanced silently to support a copied file with a new divergent tail.
    const seenObs = new Set();
    const list = [];
    for (const item of t.obs) {
      const o = item.o;
      let k;
      if (o[0] === 'c') k = `c|${o[1]}|${o[5] ? o[5].join(',') : ''}|${o[6] ? o[6].join(',') : ''}`;
      else if (o[0] === 'r') k = `r|${o[1]}|${o[2] || ''}|${o[5] ? o[5].join(',') : ''}`;
      else k = `${o[0]}|${o[1]}`;
      const isDup = seenObs.has(k);
      seenObs.add(k);
      list.push({...item, isDup});
    }

    // Register unique token_usage_record observations for response_id matching.
    const turBySig = new Map();
    const ridCounts = new Map();
    for (const item of list) {
      const o = item.o;
      if (o[0] !== 'r' || item.isDup) continue;
      const sig = (o[5] || []).join(',');
      let arr = turBySig.get(sig);
      if (!arr) { arr = []; turBySig.set(sig, arr); }
      const rec = {ts: o[1], responseId: o[2] || null, model: o[3] || null, cwd: o[4] || null, usage: arr6(o[5]), consumed: false};
      arr.push(rec);
      if (rec.responseId) ridCounts.set(rec.responseId, (ridCounts.get(rec.responseId) || 0) + 1);
    }
    const matchTur = (last, ts) => {
      if (!last) return null;
      const arr = turBySig.get(last.join(','));
      if (!arr) return null;
      let best = null;
      let bestDiff = Infinity;
      for (const cand of arr) {
        if (cand.consumed) continue;
        const d = Math.abs(cand.ts - ts);
        if (d <= TUR_MATCH_WINDOW_MS && d < bestDiff) { best = cand; bestDiff = d; }
      }
      if (best) best.consumed = true;
      return best;
    };

    // Per-file counter state. Files that continue a previous file's cumulative
    // counter share a lineage object; fresh/reset files get a new lineage.
    const fileStates = new Map();
    let threadActive = null; // {path, lineage, lastCum, lastTs}

    for (const item of list) {
      const o = item.o;
      const tag = o[0];
      if (tag === 'n') {
        if (!item.isDup) note('missingInfo', 0, {path: item.path, index: item.i, ts: o[1]});
        continue;
      }
      if (tag === 'm') {
        if (!item.isDup) note('missingUsage', 0, {path: item.path, index: item.i, ts: o[1]});
        continue;
      }
      if (tag !== 'c') continue;

      const silent = item.isDup;
      const ts = o[1];
      const ord = o[2];
      const ctxModel = o[3] || null;
      const ctxCwd = o[4] || null;
      const cum = arr6(o[5]);
      const last = arr6(o[6]);
      const tur = silent ? null : matchTur(last, ts);
      const hasUniqueRid = !!(tur && tur.responseId && ridCounts.get(tur.responseId) === 1);
      const model = (tur && tur.model) || ctxModel || null;
      const cwd = (tur && tur.cwd) || ctxCwd || null;
      const evidence = {path: item.path, index: item.i, ts, ord: ord ?? null};

      let fileState = fileStates.get(item.path);
      if (!fileState) {
        fileState = {path: item.path, seenC: false, lineage: {baseline: null, pending: zeros6(), pendingCount: 0}};
        fileStates.set(item.path, fileState);
      }

      let extraFlags = [];
      let unverifiedRestart = false;
      if (!fileState.seenC && !silent && cum) {
        if (threadActive && threadActive.path !== item.path) {
          const fromPrev = threadActive.lastCum ? sub6(cum, threadActive.lastCum) : null;
          const nonNeg = fromPrev && !hasNeg(fromPrev);
          if (nonNeg && last && last[5] > 0 && eq6(fromPrev, last)) {
            // New file continues the previous file's cumulative counter exactly.
            fileState.lineage = threadActive.lineage;
          } else if (nonNeg && isZero6(fromPrev) && !(last && eq6(cum, last) && hasUniqueRid)) {
            // New file replays the previous cumulative snapshot at its boundary
            // (same cum, not a fresh reset with eq(cum,last)+unique response_id):
            // share the lineage so the normal duplicate-snapshot branch skips it
            // without emitting last again.
            fileState.lineage = threadActive.lineage;
          } else if (last && last[5] > 0 && eq6(cum, last) && !hasUniqueRid) {
            // New file starts a fresh counter (reset) but lacks an independent
            // response_id proving this is a distinct request: count it per the
            // file-local counter, and disclose the missing evidence separately.
            unverifiedRestart = true;
          }
        }
      }

      const lineage = fileState.lineage;
      let baseline = lineage.baseline;
      let pending = lineage.pending;
      let pendingCount = lineage.pendingCount;
      const hadPending = pendingCount > 0 && !isZero6(pending);
      const recNote = silent ? () => {} : note;
      const recUnattr = silent ? () => {} : addUnattributed;

      const emit = (amountRaw, flags) => {
        if (silent) return false;
        const inC = amountRaw[0];
        const cached = amountRaw[1];
        const cw = amountRaw[2];
        const out = amountRaw[3];
        const reas = amountRaw[4];
        if (inC < 0 || cached < 0 || cw < 0 || out < 0 || reas < 0 || cached > inC || reas > out) {
          // Never emit an impossible component combination: disclose and keep
          // the sanitized tokens out of event totals as unattributed tokens.
          const safe = [
            Math.max(0, inC),
            Math.min(Math.max(0, cached), Math.max(0, inC)),
            Math.max(0, cw),
            Math.max(0, out),
            Math.min(Math.max(0, reas), Math.max(0, out)),
            Math.max(0, inC) + Math.max(0, out),
          ];
          const tTot = safe[0] + safe[3];
          recNote('componentConflict', tTot, evidence);
          recUnattr(safe, tTot);
          return false;
        }
        let total = amountRaw[5];
        let fallback = false;
        if (total !== inC + out) {
          total = inC + out;
          if (amountRaw[5] > 0 || total > 0) fallback = true;
        }
        if (total <= 0 && inC + out <= 0) return false;
        let dedupeKey;
        if (tur && tur.responseId) dedupeKey = `r:${tur.responseId}`;
        else dedupeKey = `s:${ts}|${cum ? cum[5] : ''}|${last ? last[5] : ''}|${inC}|${cached}|${out}`;
        allEvents.push({
          key: dedupeKey,
          dedupeKey,
          threadId: t.tid,
          ts,
          model,
          cwd,
          input: inC,
          cached,
          cacheWrite: cw,
          output: out,
          reasoning: reas,
          total,
          flags: [...(fallback ? [...flags, 'total_fallback'] : [...flags]), ...extraFlags],
        });
        return true;
      };

      try {
        if (cum) {
          if (unverifiedRestart) {
            recNote('unverifiedRestart', last[5], evidence);
            extraFlags.push('restart_unverified');
          }

          if (!baseline && !hadPending) {
            // First cumulative snapshot for this file/lineage.
            if (last) {
              if (eq6(cum, last)) {
                emit(last, []);
              } else if (cum[5] > last[5]) {
                emit(last, ['inherited_baseline']);
                recNote('inheritedBaseline', Math.max(0, cum[5] - last[5]), evidence);
              } else {
                emit(last, ['first_snapshot_anomaly']);
                recNote('firstSnapshotAnomaly', last[5], evidence);
              }
            } else if (cum[5] > 0) {
              recUnattr(cum, cum[5]);
              recNote('missingLastUsage', cum[5], evidence);
            }
            baseline = cum.slice();
            pending = zeros6();
            pendingCount = 0;
          } else {
            // File started with last-only records (no cumulative baseline yet):
            // the cumulative counter conceptually starts at zero, so pending
            // credits can be netted with the same component-wise catch-up logic
            // as a baseline recovery. Partial catch-up keeps the unconfirmed
            // pending remainder instead of clearing it on a negative difference.
            if (!baseline) baseline = zeros6();
            let effective = null;
            let remainingPending = zeros6();

            {
              const rawDiff = sub6(cum, baseline);
              if (hasNeg(rawDiff)) {
                // Counter rollback / reset within this file: rebuild baseline.
                if (last) {
                  if (last[5] > 0) emit(last, ['cumulative_rollback']);
                  recNote('cumulativeRollback', last[5], evidence);
                } else if (cum[5] > 0) {
                  recUnattr(cum, cum[5]);
                  recNote('cumulativeRollback', cum[5], evidence);
                } else {
                  recNote('cumulativeRollback', 0, evidence);
                }
                baseline = cum.slice();
                pending = zeros6();
                pendingCount = 0;
                effective = null;
              } else if (rawDiff[5] === 0 && isZero6(rawDiff)) {
                // Old snapshot duplicate (cum == baseline): keep pending intact.
                recNote('duplicateSnapshots', 0, evidence);
                effective = null;
              } else if (rawDiff[5] === 0) {
                // Same total but component values changed.
                recNote('snapshotConflict', 0, evidence);
                baseline = cum.slice();
                effective = null;
              } else {
                if (hadPending) {
                  // Batched catch-up: subtract only the part of rawDiff covered by
                  // pending credits; keep the unconfirmed pending remainder.
                  const covered = min6(rawDiff, pending);
                  effective = sub6(rawDiff, covered);
                  remainingPending = sub6(pending, covered);
                  if (isZero6(effective)) {
                    // Entire counter advance confirms already-credited pending amount.
                    if (last && !allLE(last, rawDiff)) {
                      const deficit = Math.abs((last[5] || 0) - rawDiff[5]);
                      recNote('catchupConflict', deficit || last[5], evidence);
                    }
                    baseline = cum.slice();
                    pending = remainingPending;
                    pendingCount = isZero6(remainingPending) ? 0 : Math.max(1, pendingCount);
                    effective = null;
                  }
                } else {
                  effective = rawDiff;
                  remainingPending = zeros6();
                }
              }
            }

            if (effective !== null) {
              if (hasNeg(effective)) {
                recNote('snapshotConflict', Math.max(0, sub6(cum, baseline)[5]), evidence);
                baseline = cum.slice();
                pending = zeros6();
                pendingCount = 0;
                effective = null;
              } else if (effective[5] === 0 && isZero6(effective)) {
                baseline = cum.slice();
                pending = remainingPending;
                pendingCount = isZero6(remainingPending) ? 0 : Math.max(1, pendingCount);
                effective = null;
              } else if (last) {
                if (eq6(effective, last)) {
                  emit(last, []);
                } else if (allLE(effective, last)) {
                  if (hadPending) {
                    // Only with pending credits may a partial overlap be recovered
                    // by counting the uncovered remainder.
                    if (effective[5] > 0 || effective[0] + effective[3] > 0) emit(effective, ['last_only_partial_recovery']);
                  } else {
                    // No pending credits: a smaller counter delta than last is an
                    // unexplained conflict, never a partial last-only recovery.
                    const deficit = Math.max(0, last[5] - effective[5]);
                    recNote('snapshotConflict', deficit || last[5], evidence);
                    if (hasUniqueRid) {
                      if (last[5] > 0) emit(last, ['delta_mismatch']);
                    } else {
                      if (last[5] > 0) emit(last, ['conflict_unverified']);
                    }
                  }
                } else if (allGE(effective, last)) {
                  if (last[5] > 0) emit(last, ['delta_mismatch']);
                  const res = zeros6();
                  for (let i = 0; i < DIMS; i++) res[i] = Math.max(0, effective[i] - last[i]);
                  if (isZero6(res)) {
                    recNote('snapshotConflict', last[5], evidence);
                  } else {
                    const resTotal = res[0] + res[3] > 0 ? res[0] + res[3] : res[5];
                    recUnattr(res, resTotal);
                    recNote('unattributedDelta', resTotal, evidence);
                  }
                } else {
                  if (effective[5] > 0 || effective[0] + effective[3] > 0) emit(effective, ['recovery_conflict']);
                  recNote('snapshotConflict', last[5], evidence);
                }
              } else {
                const gapTotal = effective[0] + effective[3] > 0 ? effective[0] + effective[3] : effective[5];
                if (gapTotal > 0) {
                  recUnattr(effective, gapTotal);
                  recNote('missingLastUsage', gapTotal, evidence);
                }
              }
            }

            if (effective !== null) {
              baseline = cum.slice();
              pending = remainingPending;
              pendingCount = isZero6(remainingPending) ? 0 : Math.max(1, pendingCount);
            }
          }
        } else if (last) {
          // Only last_token_usage available: credit once by stable key, remember
          // amount so a recovered cumulative counter subtracts what was credited.
          if (last[5] > 0) {
            emit(last, ['last_only']);
            for (let i = 0; i < DIMS; i++) pending[i] += last[i];
            pendingCount++;
            recNote('lastOnlyEvents', last[5], evidence);
          }
        }
      } finally {
        lineage.baseline = baseline;
        lineage.pending = pending;
        lineage.pendingCount = pendingCount;
        fileState.seenC = true;
        if (!silent && cum) {
          threadActive = {path: item.path, lineage, lastCum: cum.slice(), lastTs: ts};
        }
      }
    }
  }

  // Global cross-thread dedupe (e.g., forked/subagent files copying parent events
  // under a different thread id). Identical amounts -> count once; conflicting
  // amounts -> keep both but flag.
  const byKey = new Map();
  const events = [];
  for (const ev of allEvents) {
    const dk = ev.dedupeKey;
    const prev = byKey.get(dk);
    if (prev) {
      if (prev.total === ev.total && prev.input === ev.input && prev.cached === ev.cached && prev.output === ev.output) {
        note('duplicateAcrossThreads', ev.total, {path: null, ts: ev.ts});
        continue;
      }
      note('crossThreadConflict', ev.total, {path: null, ts: ev.ts});
    } else {
      byKey.set(dk, ev);
    }
    events.push(ev);
  }

  events.sort((a, b) => a.ts - b.ts);

  return {
    events,
    anomalies: [...anomalies.values()].sort((a, b) => a.type < b.type ? -1 : 1),
    unattributed,
    threadsCount: threads.size,
    threadsInfo,
  };
}