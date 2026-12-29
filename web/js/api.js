import {callTool, BridgeError} from './bridge.js';

export class ApiError extends Error {
  constructor(message, code){
    super(message);
    this.name = 'ApiError';
    this.code = code || 'API_ERROR';
  }
}

async function call(name, args, timeoutMs){
  try {
    return await callTool(name, args, {timeoutMs});
  } catch (e) {
    if (e instanceof ApiError) throw e;
    const code = (e && e.code) || 'API_ERROR';
    const msg = (e && e.message) || '请求失败';
    throw new ApiError(msg, code);
  }
}

export function fetchSummary(params){
  return call('get_usage_summary', params, 15000);
}

export function fetchStatus(){
  return call('get_usage_status', {}, 5000);
}

export function savePrefs(prefs){
  return call('set_usage_prefs', prefs, 5000);
}

export {BridgeError};