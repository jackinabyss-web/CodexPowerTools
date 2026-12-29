// MCP Apps bridge. Preserves the validated PoC handshake:
//   ui/initialize (id=1) -> on result send ui/notifications/initialized
//   reply {} to ui/resource-teardown
// Tool calls go through postMessage JSON-RPC tools/call (host forwards to the
// MCP server); falls back to window.openai.callTool when present.

export class BridgeError extends Error {
  constructor(message, code = 'BRIDGE_ERROR'){
    super(message);
    this.name = 'BridgeError';
    this.code = code;
  }
}

const bridge = {
  initialized: false,
  initPromise: null,
  initResolve: null,
  nextId: 2,
  pending: new Map(),
  channel: 'postmessage',
  hostTheme: null,
  messageHandler: null,
};

function send(message){
  try {
    parent.postMessage({jsonrpc: '2.0', ...message}, '*');
  } catch {}
}

function applyHostTheme(theme){
  if (theme !== 'light' && theme !== 'dark') return;
  bridge.hostTheme = theme;
  try { document.documentElement.dataset.theme = theme; } catch {}
}

function handleHostMessage(event){
  if (event.source !== window.parent) return;
  const data = event.data;
  if (!data || data.jsonrpc !== '2.0') return;

  if (data.id !== undefined && bridge.pending.has(data.id)) {
    const entry = bridge.pending.get(data.id);
    bridge.pending.delete(data.id);
    clearTimeout(entry.timer);
    if (data.id === 1 && data.result) {
      if (!bridge.initialized) {
        bridge.initialized = true;
        send({method: 'ui/notifications/initialized', params: {}});
      }
    }
    if (data.error) entry.reject(new BridgeError(data.error.message || '宿主返回错误', 'HOST_ERROR'));
    else entry.resolve(data.result);
    return;
  }

  if (data.method === 'ui/resource-teardown') {
    send({id: data.id, result: {}});
    return;
  }
  if (data.method === 'ui/notifications/host-context-changed') {
    const p = data.params || {};
    if (p.theme) applyHostTheme(p.theme);
    if (p.globals && p.globals.theme) applyHostTheme(p.globals.theme);
    return;
  }
  if (data.method === 'ui/notifications/tool-input' || data.method === 'ui/notifications/tool-result') {
    return;
  }
}

export function initBridge(){
  if (bridge.initPromise) return bridge.initPromise;
  bridge.messageHandler = handleHostMessage;
  window.addEventListener('message', bridge.messageHandler);

  try {
    const t = window.openai && window.openai.theme;
    if (t) applyHostTheme(t);
  } catch {}
  window.addEventListener('openai:set_globals', (e) => {
    const t = e && e.detail && e.detail.globals && e.detail.globals.theme;
    if (t) applyHostTheme(t);
  });

  bridge.initPromise = new Promise((resolve) => {
    let settled = false;
    bridge.initResolve = () => { if (!settled) { settled = true; resolve(); } };
    const timer = setTimeout(() => { bridge.initResolve(); }, 3000);
    bridge.pending.set(1, {
      timer,
      resolve: () => { clearTimeout(timer); bridge.initResolve(); },
      reject: () => { clearTimeout(timer); bridge.initResolve(); },
    });
    send({
      id: 1,
      method: 'ui/initialize',
      params: {protocolVersion: '2026-01-26', appInfo: {name: 'powertools-poc', version: '1.0.0'}, appCapabilities: {}},
    });
  });
  return bridge.initPromise;
}

function normalizeToolResult(raw){
  if (raw && raw.isError) {
    let msg = '工具调用失败';
    if (raw.structuredContent && raw.structuredContent.error && raw.structuredContent.error.message) msg = raw.structuredContent.error.message;
    else if (Array.isArray(raw.content) && raw.content[0] && typeof raw.content[0].text === 'string') msg = raw.content[0].text;
    throw new BridgeError(msg, 'TOOL_ERROR');
  }
  if (raw && raw.structuredContent && typeof raw.structuredContent === 'object') return raw.structuredContent;
  if (raw && Array.isArray(raw.content) && raw.content[0] && typeof raw.content[0].text === 'string') {
    try { return JSON.parse(raw.content[0].text); } catch { throw new BridgeError('无法解析工具返回数据', 'BAD_PAYLOAD'); }
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && !raw.content) return raw;
  throw new BridgeError('工具返回为空', 'EMPTY_RESULT');
}

function callViaPostMessage(name, args, timeoutMs){
  return new Promise((resolve, reject) => {
    const id = bridge.nextId++;
    const timer = setTimeout(() => {
      bridge.pending.delete(id);
      reject(new BridgeError('请求超时，请稍后重试', 'TIMEOUT'));
    }, timeoutMs);
    bridge.pending.set(id, {
      timer,
      resolve: (result) => { try { resolve(normalizeToolResult(result)); } catch (e) { reject(e); } },
      reject: (e) => reject(e),
    });
    send({id, method: 'tools/call', params: {name, arguments: args || {}}});
  });
}

async function callViaOpenAi(name, args){
  if (!window.openai || typeof window.openai.callTool !== 'function') throw new BridgeError('宿主不支持工具调用', 'NO_HOST_CHANNEL');
  try {
    const raw = await window.openai.callTool(name, args || {});
    return normalizeToolResult(raw);
  } catch (e) {
    if (e instanceof BridgeError) throw e;
    throw new BridgeError(e && e.message ? e.message : '工具调用失败', 'OPENAI_ERROR');
  }
}

export async function callTool(name, args, {timeoutMs = 15000} = {}){
  await initBridge();
  if (bridge.channel === 'openai' && window.openai && typeof window.openai.callTool === 'function') {
    return callViaOpenAi(name, args);
  }
  try {
    return await callViaPostMessage(name, args, timeoutMs);
  } catch (e) {
    if (e && e.code === 'TIMEOUT' && window.openai && typeof window.openai.callTool === 'function') {
      bridge.channel = 'openai';
      return callViaOpenAi(name, args);
    }
    throw e;
  }
}

export function getBridgeState(){
  return {initialized: bridge.initialized, channel: bridge.channel, hostTheme: bridge.hostTheme};
}