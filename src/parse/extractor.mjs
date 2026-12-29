/**
 * Per-file incremental extractor.
 *
 * For every line that may carry usage metadata we keep only compact
 * "observation" arrays — never message text, prompts or tool output:
 *   ['c', ts, ord|null, model|null, cwd|null, cum[6]|null, last[6]|null]  token_count
 *   ['r', ts, responseId|null, model|null, cwd|null, usage[6]]            token_usage_record
 *   ['n', ts]   token_count with info == null
 *   ['m', ts]   token_count with info present but no usable usage
 * usage arrays are [input, cached, cacheWrite, output, reasoning, total].
 */

const NEEDLES_RE = /"(token_count|turn_context|session_meta|token_usage_record)"/;

export function lineMayMatter(line){
  if (typeof line !== 'string' || line.length < 16) return false;
  return NEEDLES_RE.test(line);
}

export function createParseState(){
  return {thread: null, model: null, cwd: null};
}

function sourceKind(source){
  if (typeof source === 'string') return source;
  if (source && typeof source === 'object') {
    if (source.subagent) return 'subagent';
    return 'object';
  }
  return null;
}

function toMs(ts){
  if (typeof ts !== 'string') return null;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : null;
}

const USAGE_KEYS = [
  ['input_tokens', 'input'],
  ['cached_input_tokens', 'cached'],
  ['cache_write_input_tokens', 'cacheWrite'],
  ['output_tokens', 'output'],
  ['reasoning_output_tokens', 'reasoning'],
  ['total_tokens', 'total'],
];

export function pickUsage(u){
  if (!u || typeof u !== 'object') return null;
  const out = [0, 0, 0, 0, 0, 0];
  let anyPresent = false;
  for (let i = 0; i < USAGE_KEYS.length; i++) {
    const raw = u[USAGE_KEYS[i][0]];
    if (raw === undefined || raw === null) continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return null;
    out[i] = n;
    anyPresent = true;
  }
  if (!anyPresent) return null;
  if (u.total_tokens === undefined || u.total_tokens === null) out[5] = out[0] + out[3];
  return out;
}

/**
 * Feed complete lines into the file parse state.
 * Mutates state, appends to obs and errors arrays.
 */
export function extractLines(lines, state, obs, errors){
  let lineNo = state.lineNo || 0;
  for (const line of lines) {
    lineNo++;
    if (!lineMayMatter(line)) continue;
    let o;
    try { o = JSON.parse(line); } catch { errors.push({type: 'parse_error', line: lineNo}); continue; }
    if (!o || typeof o !== 'object') continue;

    if (o.type === 'session_meta') {
      if (!state.thread) {
        const p = o.payload && typeof o.payload === 'object' ? o.payload : {};
        const id = p.id || p.session_id;
        if (id) {
          state.thread = {
            id: String(id),
            sessionId: String(p.session_id || p.id),
            threadSource: p.thread_source ?? null,
            sourceKind: sourceKind(p.source),
            metaCwd: typeof p.cwd === 'string' && p.cwd ? p.cwd : null,
            roots: Array.isArray(p.runtime_workspace_roots)
              ? p.runtime_workspace_roots.filter((x) => typeof x === 'string' && x)
              : [],
            createdAt: p.timestamp || null,
          };
          if (!state.cwd && state.thread.metaCwd) state.cwd = state.thread.metaCwd;
        }
      }
      continue;
    }

    if (o.type === 'turn_context') {
      const p = o.payload && typeof o.payload === 'object' ? o.payload : {};
      if (typeof p.model === 'string' && p.model.trim()) state.model = p.model.trim();
      if (typeof p.cwd === 'string' && p.cwd.trim()) state.cwd = p.cwd.trim();
      continue;
    }

    if (o.type === 'token_usage_record') {
      const p = o.payload && typeof o.payload === 'object' ? o.payload : {};
      const ts = toMs(o.timestamp);
      const usage = pickUsage(p.usage);
      if (ts === null || !usage) continue;
      const cwd = (typeof p.cwd === 'string' && p.cwd) || state.cwd || (state.thread && state.thread.metaCwd) || null;
      obs.push(['r', ts, p.response_id || null, (typeof p.model === 'string' && p.model) || state.model || null, cwd, usage]);
      continue;
    }

    if (o.type === 'event_msg' && o.payload && o.payload.type === 'token_count') {
      const ts = toMs(o.timestamp);
      if (ts === null) { errors.push({type: 'bad_timestamp', line: lineNo}); continue; }
      const info = o.payload.info;
      if (!info || typeof info !== 'object') { obs.push(['n', ts]); continue; }
      const cum = pickUsage(info.total_token_usage);
      const last = pickUsage(info.last_token_usage);
      if (!cum && !last) { obs.push(['m', ts]); continue; }
      const cwd = state.cwd || (state.thread && state.thread.metaCwd) || null;
      const ord = Number.isFinite(o.ordinal) ? o.ordinal : null;
      obs.push(['c', ts, ord, state.model || null, cwd, cum, last]);
    }
  }
  state.lineNo = lineNo;
}