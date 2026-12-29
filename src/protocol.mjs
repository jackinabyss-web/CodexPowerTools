import {ToolError, createTools} from './tools.mjs';

export const TITLE = 'Codex PowerTools';
export const SERVER_NAME = 'powertools-poc';
export const SERVER_VERSION = '1.0.0';
export const URI = 'ui://powertools/panel.html';
export const MIME_TYPE = 'text/html;profile=mcp-app';

export const ICONS = [{
  mimeType: 'image/svg+xml',
  src: 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="1" y="1" width="22" height="22" rx="6" fill="#0d8072"/><path d="M6 17v-5m6 5V6m6 11V9" stroke="white" stroke-width="2.5"/></svg>').toString('base64'),
}];

const RESOURCE = {uri: URI, mimeType: MIME_TYPE, name: 'powertools-panel', title: TITLE};

// The pinned entry keeps its server and tool name across panel builds.
export const OPEN_TOOL = {
  name: 'open_powertools',
  title: TITLE,
  icons: ICONS,
  description: 'Open the local Token usage dashboard.',
  inputSchema: {type: 'object', properties: {}, additionalProperties: false},
  annotations: {title: TITLE, readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true},
  _meta: {ui: {resourceUri: URI, visibility: ['app']}, 'openai/ui': {entrypoints: [{type: 'global'}], preferredModelDisplayMode: 'fullscreen'}},
};

export const SUMMARY_TOOL = {
  name: 'get_usage_summary',
  title: '获取用量统计',
  description: '返回本机 Codex 用量聚合统计（摘要、趋势、排行、明细、覆盖率）。仅面板应用只读调用。',
  inputSchema: {
    type: 'object',
    properties: {
      from: {type: 'string', description: '开始日期 YYYY-MM-DD（本机时区，含当日）'},
      to: {type: 'string', description: '结束日期 YYYY-MM-DD（本机时区，含当日）'},
      granularity: {type: 'string', enum: ['day', 'week', 'month'], description: '趋势/明细分桶粒度'},
      projectIds: {type: 'array', items: {type: 'string'}, maxItems: 200, description: '项目 ID 列表（同维度并集）'},
      modelIds: {type: 'array', items: {type: 'string'}, maxItems: 200, description: '模型 ID 列表（同维度并集）'},
      checkUpdates: {type: 'boolean', description: '是否先做一次增量检查（默认 true）'},
    },
    additionalProperties: false,
  },
  annotations: {title: '获取用量统计', readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true},
  _meta: {ui: {visibility: ['app']}},
};

export const STATUS_TOOL = {
  name: 'get_usage_status',
  title: '获取读取状态',
  description: '返回本机用量索引的扫描进度与状态。仅面板应用只读调用。',
  inputSchema: {type: 'object', properties: {}, additionalProperties: false},
  annotations: {title: '获取读取状态', readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true},
  _meta: {ui: {visibility: ['app']}},
};

export const PREFS_TOOL = {
  name: 'set_usage_prefs',
  title: '保存界面偏好',
  description: '保存用量面板的筛选偏好（固定字段，无自由文本）。仅面板应用调用。',
  inputSchema: {
    type: 'object',
    properties: {
      rangeMode: {type: 'string', enum: ['30d', 'today', 'week', 'month', 'custom']},
      customFrom: {type: ['string', 'null']},
      customTo: {type: ['string', 'null']},
      granularity: {type: 'string', enum: ['day', 'week', 'month']},
      metric: {type: 'string', enum: ['tokens', 'usd']},
      sortBy: {type: 'string', enum: ['tokens', 'usd']},
      projectIds: {type: 'array', items: {type: 'string'}, maxItems: 200},
      modelIds: {type: 'array', items: {type: 'string'}, maxItems: 200},
    },
    additionalProperties: false,
  },
  annotations: {title: '保存界面偏好', readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true},
  _meta: {ui: {visibility: ['app']}},
};

export const TOOLS = [OPEN_TOOL, SUMMARY_TOOL, STATUS_TOOL, PREFS_TOOL];

function toolError(e){
  const message = e instanceof ToolError ? e.message : `内部错误：${e && e.message ? e.message : String(e)}`;
  const code = e instanceof ToolError ? e.code : 'INTERNAL_ERROR';
  return {
    isError: true,
    content: [{type: 'text', text: message}],
    structuredContent: {error: {code, message}},
  };
}

export function createMcpServer({service, getHtml, toolOptions = {}}){
  const tools = createTools(service, toolOptions);

  async function callTool(params){
    const name = params && params.name;
    const args = params && params.arguments !== undefined ? params.arguments : {};
    switch (name) {
      case 'open_powertools':
        return {content: [{type: 'text', text: 'Codex PowerTools'}]};
      case 'get_usage_summary': {
        try {
          const payload = await tools.getUsageSummary(args);
          return {content: [{type: 'text', text: JSON.stringify(payload)}], structuredContent: payload};
        } catch (e) { return toolError(e); }
      }
      case 'get_usage_status': {
        try {
          const payload = await tools.getUsageStatus(args);
          return {content: [{type: 'text', text: JSON.stringify(payload)}], structuredContent: payload};
        } catch (e) { return toolError(e); }
      }
      case 'set_usage_prefs': {
        try {
          const payload = await tools.setUsagePrefs(args);
          return {content: [{type: 'text', text: JSON.stringify(payload)}], structuredContent: payload};
        } catch (e) { return toolError(e); }
      }
      default:
        throw {code: -32602, message: 'Unknown tool'};
    }
  }

  async function handle(method, params){
    const p = params && typeof params === 'object' ? params : {};
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: p.protocolVersion,
          capabilities: {tools: {}, resources: {}},
          serverInfo: {name: SERVER_NAME, title: TITLE, version: SERVER_VERSION, icons: ICONS},
        };
      case 'ping':
        return {};
      // Discovery and reads may be served by different generations of the MCP process.
      // Only advertise the stable URI understood by all of them.
      case 'tools/list':
        return {tools: TOOLS};
      case 'resources/list':
        return {resources: [RESOURCE]};
      case 'resources/templates/list':
        return {resourceTemplates: []};
      case 'resources/read': {
        // Older pinned tabs can still refresh using their previous address.
        if (p.uri === URI || /^ui:\/\/powertools\/panel-[0-9a-f]{16}\.html$/.test(p.uri)) {
          const text = await getHtml();
          return {
            contents: [{
              uri: p.uri,
              mimeType: MIME_TYPE,
              text,
              _meta: {ui: {csp: {connectDomains: [], resourceDomains: []}, permissions: {clipboardWrite: {}}}},
            }],
          };
        }
        throw {code: -32602, message: 'Unknown resource'};
      }
      case 'tools/call':
        return callTool(p);
      default:
        throw {code: -32601, message: 'Method not found'};
    }
  }

  return {handle};
}
