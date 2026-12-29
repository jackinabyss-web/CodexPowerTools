import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

export function hostPageHtml(){
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>PowerTools Host Sim</title>
<style>
body{font-family:system-ui;margin:0;background:#e9edf0}
#hostbar{padding:6px 10px;background:#1c2a2e;color:#cfe6e1;font:12px ui-monospace,monospace}
iframe{width:100%;height:980px;border:0;background:#fff}
#selftest{white-space:pre-wrap;padding:10px;font:12px ui-monospace,monospace;background:#fff;margin:0}
</style></head>
<body>
<div id="hostbar">HOST SIM · <span id="hoststate">starting</span></div>
<pre id="selftest" hidden></pre>
<iframe id="frame" src="/panel" title="PowerTools Panel"></iframe>
<script>
(function(){
  var frame = document.getElementById('frame');
  var hostState = {initialized:false, initReceived:false, calls:[], theme:null, selftest:null, errors:[], finished:false};
  window.__hostState = hostState;
  function log(){ try{ fetch('/log', {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(hostState)}).catch(function(){}); }catch(e){} }
  function reply(data){ frame.contentWindow.postMessage(data, '*'); }
  window.addEventListener('message', function(e){
    if (e.source !== frame.contentWindow) return;
    var d = e.data; if (!d || d.jsonrpc !== '2.0') return;
    if (d.method === 'ui/initialize') {
      hostState.initReceived = true; document.getElementById('hoststate').textContent = 'initializing';
      reply({jsonrpc:'2.0', id:d.id, result:{protocolVersion:'2026-01-26'}});
      var theme = new URLSearchParams(location.search).get('theme');
      if (theme) { setTimeout(function(){ try{ frame.contentWindow.postMessage({jsonrpc:'2.0', method:'ui/notifications/host-context-changed', params:{theme:theme}}, '*'); hostState.theme = theme; log(); }catch(err){} }, 60); }
      log(); return;
    }
    if (d.method === 'ui/notifications/initialized') { hostState.initialized = true; document.getElementById('hoststate').textContent = 'initialized'; log(); return; }
    if (d.method === 'ui/resource-teardown') { reply({jsonrpc:'2.0', id:d.id, result:{}}); return; }
    if (d.method === 'tools/call') {
      hostState.calls.push({name:d.params.name, args:d.params.arguments, at:Date.now()});
      document.getElementById('hoststate').textContent = 'calling ' + d.params.name + ' (' + hostState.calls.length + ')';
      fetch('/rpc', {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({jsonrpc:'2.0', id:d.id, method:'tools/call', params:d.params})})
        .then(function(r){ return r.json(); })
        .then(function(msg){
          if (msg.error) reply({jsonrpc:'2.0', id:d.id, error: msg.error});
          else reply({jsonrpc:'2.0', id:d.id, result: msg.result});
          setTimeout(log, 0);
        })
        .catch(function(err){ reply({jsonrpc:'2.0', id:d.id, error:{code:-32000, message:String(err)}}); log(); });
    }
  });
  frame.addEventListener('load', function(){
    if (new URLSearchParams(location.search).get('selftest') === '1') runSelfTest();
  });

  function sleep(ms){ return new Promise(function(r){ setTimeout(r, ms); }); }
  async function waitFor(fn, timeout, label){
    var t0 = Date.now(); var lastErr = null;
    while (Date.now() - t0 < timeout) {
      try { var v = fn(); if (v) return v; } catch (e) { lastErr = e; }
      await sleep(80);
    }
    throw new Error('waitFor timeout: ' + label + (lastErr ? ' (' + lastErr.message + ')' : ''));
  }
  async function runSelfTest(){
    var results = [];
    function check(name, cond, detail){ results.push({name:name, ok:!!cond, detail: detail || ''}); }
    try {
      var doc = frame.contentDocument;
      await waitFor(function(){ return hostState.initialized; }, 12000, 'initialized');
      check('MCP Apps 初始化握手完成', hostState.initialized === true);

      // wait until the first scan finished and the ready summary has rendered
      await waitFor(function(){
        var meta = doc.querySelector('.pt-header__meta');
        var status = doc.querySelector('.pt-status');
        var el = doc.querySelector('.pt-card__tokens');
        var txt = el ? el.textContent : '';
        return meta && /更新于/.test(meta.textContent) && !(status && /正在读取/.test(status.textContent)) && txt && txt !== '—';
      }, 40000, 'summary rendered');

      var title = doc.querySelector('.pt-header__title');
      check('顶栏标题「用量统计」', title && title.textContent === '用量统计');
      var cards = doc.querySelectorAll('.pt-card');
      check('三张摘要卡', cards.length === 3);
      var cardTokens = Array.from(cards).map(function(c){ return c.querySelector('.pt-card__tokens').textContent; });
      check('摘要卡显示 Token 数字', cardTokens.every(function(t){ return /[0-9]/.test(t); }), cardTokens.join(' | '));
      var cardsUsd = Array.from(cards).map(function(c){ return c.querySelector('.pt-card__usd').textContent; });
      check('摘要卡显示美元估值', cardsUsd.every(function(t){ return t.length > 0 && t !== '—'; }), cardsUsd.join(' | '));
      check('顶栏显示时区与更新时间', /本机时区/.test(doc.querySelector('.pt-header__meta').textContent) && /更新于/.test(doc.querySelector('.pt-header__meta').textContent));
      check('范围合计已显示', /范围合计/.test(doc.querySelector('.pt-summary-line').textContent));

      var bars = doc.querySelectorAll('.pt-bar');
      check('趋势图包含柱形', bars.length > 0, 'bars=' + bars.length);
      var projRows = doc.querySelectorAll('.pt-rankings section:nth-child(1) tbody tr');
      var modelRows = doc.querySelectorAll('.pt-rankings section:nth-child(2) tbody tr');
      check('项目排行有数据行', projRows.length > 0, 'rows=' + projRows.length);
      check('模型排行有数据行', modelRows.length > 0, 'rows=' + modelRows.length);

      // 1) metric toggle to USD (client-side, no extra call)
      var callsBefore = hostState.calls.length;
      var segs = doc.querySelectorAll('.pt-seg');
      var metricSeg = segs[1];
      metricSeg.querySelectorAll('button')[1].click();
      await sleep(60);
      check('指标切换为美元', metricSeg.querySelectorAll('button')[1].getAttribute('aria-pressed') === 'true');
      check('指标切换不触发新请求（前端即时）', hostState.calls.length === callsBefore);

      // 2) granularity -> week triggers request with granularity=week
      var granSeg = segs[0];
      granSeg.querySelectorAll('button')[1].click();
      await waitFor(function(){ var c = hostState.calls[hostState.calls.length - 1]; return c && c.name === 'get_usage_summary' && c.args && c.args.granularity === 'week'; }, 8000, 'granularity week call');
      check('粒度切换为周并请求服务', true);

      // 3) click first project row -> chip appears and models ranking filtered
      var firstProjBtn = doc.querySelector('.pt-rankings section:nth-child(1) button.pt-rowbtn');
      check('项目行可点击', !!firstProjBtn);
      var projName = firstProjBtn ? firstProjBtn.textContent : '';
      if (firstProjBtn) firstProjBtn.click();
      await waitFor(function(){ return doc.querySelectorAll('.pt-chip').length >= 1; }, 8000, 'project chip');
      var chipText = doc.querySelector('.pt-chip').textContent;
      check('点击项目行生成筛选标签', chipText.indexOf('项目：') === 0, chipText);
      await waitFor(function(){ var c = hostState.calls[hostState.calls.length - 1]; return c && c.name === 'get_usage_summary' && c.args && c.args.projectIds && c.args.projectIds.length === 1; }, 8000, 'projectIds request');
      await sleep(120);
      var selectedRow = doc.querySelector('.pt-rankings section:nth-child(1) tr.is-selected');
      check('项目行高亮选中', !!selectedRow, projName);

      // 4) remove chip via × -> filter cleared
      var removeBtn = doc.querySelector('.pt-chip__remove');
      if (removeBtn) removeBtn.click();
      await waitFor(function(){ var c = hostState.calls[hostState.calls.length - 1]; return c && c.name === 'get_usage_summary' && c.args && c.args.projectIds && c.args.projectIds.length === 0; }, 8000, 'filter cleared call');
      await sleep(150);
      check('移除标签后筛选清空', doc.querySelectorAll('.pt-chip').length === 0);

      // 5) summary card click -> range switches to this week
      cards[1].click();
      await waitFor(function(){ var c = hostState.calls[hostState.calls.length - 1]; return c && c.name === 'get_usage_summary' && c.args && c.args.from && c.args.to === c.args.from + '' ? false : c && c.name === 'get_usage_summary' && c.args && c.args.from !== undefined; }, 8000, 'card range call');
      await sleep(150);
      check('点击本周卡片切换到自然周', cards[1].classList.contains('is-active'));
      check('范围标题未误标为自定义', /本周/.test(doc.querySelector('.pt-summary-line').textContent));

      // 6) detail expand row
      var exp = doc.querySelector('.pt-expander');
      check('明细存在展开按钮', !!exp);
      if (exp) exp.click();
      await sleep(60);
      var detailRow = doc.querySelector('.pt-detail-row');
      check('展开后显示分量', !!detailRow && /普通输入/.test(detailRow.textContent) && /推理子集/.test(detailRow.textContent));

      // 7) dropdown search + multi-select
      var dd = doc.querySelector('.pt-dropdown');
      var ddBtn = dd.querySelector('.pt-dropdown__btn');
      ddBtn.click();
      await sleep(30);
      var panel = dd.querySelector('.pt-dropdown__panel');
      check('项目下拉打开', !panel.hidden);
      var search = dd.querySelector('input[type=search]');
      search.value = '__no_such_project__'; search.dispatchEvent(new Event('input', {bubbles:true}));
      await sleep(20);
      check('下拉搜索可过滤', /无匹配项/.test(dd.querySelector('.pt-dropdown__list').textContent));
      search.value = ''; search.dispatchEvent(new Event('input', {bubbles:true}));
      await sleep(20);
      var firstCb = dd.querySelector('.pt-dropdown__list input[type=checkbox]');
      check('下拉列表含选项', !!firstCb);
      doc.body.click();
      await sleep(20);
      check('点击外部关闭下拉', panel.hidden);

      // 8) reset button
      var resetBtn = Array.from(doc.querySelectorAll('.pt-filters button')).find(function(b){ return b.textContent === '重置'; });
      check('存在重置按钮', !!resetBtn);
      if (resetBtn) {
        resetBtn.click();
        await waitFor(function(){ return doc.querySelectorAll('.pt-chip').length === 0; }, 5000, 'reset clears');
        check('重置恢复默认筛选', true);
      }

      // 9) manual refresh triggers call
      var callsBeforeRefresh = hostState.calls.length;
      var refreshBtn = doc.querySelector('.pt-header__actions button');
      refreshBtn.click();
      await waitFor(function(){ return hostState.calls.length > callsBeforeRefresh; }, 8000, 'manual refresh call');
      check('手动刷新触发请求', true);

      // 10) theme from host
      var theme = new URLSearchParams(location.search).get('theme');
      if (theme === 'dark') {
        await waitFor(function(){ return frame.contentDocument.documentElement.dataset.theme === 'dark'; }, 5000, 'dark theme');
        check('宿主下发的深色主题生效', frame.contentDocument.documentElement.dataset.theme === 'dark');
      }

      // 11) coverage panel
      var covText = doc.querySelector('.pt-coverage-body').textContent;
      check('覆盖与计价说明可见', /按 API 公开价格估算/.test(covText) && /价目表版本/.test(covText));
      // 12) plain-text safety: injected label rendered via textContent (no HTML)
      check('无 innerHTML 注入', !doc.querySelector('.pt-app [onerror]'));
    } catch (e) {
      results.push({name:'selftest exception', ok:false, detail: String(e && e.stack ? e.stack : e)});
    }
    var failed = results.filter(function(r){ return !r.ok; });
    hostState.selftest = results;
    hostState.selftestPassed = failed.length === 0;
    hostState.finished = true;
    var pre = document.getElementById('selftest');
    pre.hidden = false;
    pre.textContent = 'SELFTEST ' + (failed.length === 0 ? 'PASS' : 'FAIL') + ' (' + results.length + ' checks)\\n' + results.map(function(r){ return (r.ok ? 'ok   ' : 'FAIL ') + r.name + (r.detail ? ' :: ' + r.detail : ''); }).join('\\n');
    document.getElementById('hoststate').textContent = failed.length === 0 ? 'SELFTEST PASS' : 'SELFTEST FAIL';
    log();
  }
})();
</script>
</body></html>`;
}

export async function startHostSim({codexHome, dataDir, serverEntry, port = 0} = {}){
  const entry = serverEntry || path.join(ROOT, 'dist', 'lib', 'server.mjs');
  const child = spawn(process.execPath, [entry], {
    env: {...process.env, CODEX_HOME: codexHome, POWERTOOLS_DATA_DIR: dataDir, POWERTOOLS_TZ: 'Asia/Shanghai'},
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  let childExit = null;
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  const pending = new Map();
  const rejectPending = (reason) => {
    for (const [id, cb] of [...pending.entries()]) {
      pending.delete(id);
      cb({jsonrpc: '2.0', id, error: {code: -32002, message: reason}});
    }
  };
  child.on('exit', (code, signal) => {
    childExit = {code, signal, stderr: stderr.slice(-1000)};
    rejectPending(`MCP server exited early (code=${code}${signal ? `, signal=${signal}` : ''}) ${childExit.stderr}`);
  });
  child.on('error', (err) => {
    const message = `MCP server spawn error: ${err && err.message ? err.message : String(err)}`;
    if (!childExit) childExit = {code: null, signal: null, error: message, stderr: stderr.slice(-1000)};
    rejectPending(message);
  });
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx); buf = buf.slice(idx + 1);
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id !== undefined && pending.has(msg.id)) {
          const p = pending.get(msg.id); pending.delete(msg.id); p(msg);
        }
      } catch {}
    }
  });

  let browserLog = null;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
      res.end(hostPageHtml());
      return;
    }
    if (req.method === 'GET' && url.pathname === '/panel') {
      let html = '<!doctype html><meta charset="utf-8"><p>dist/panel.html 未构建</p>';
      try { html = fs.readFileSync(path.join(ROOT, 'dist', 'panel.html'), 'utf8'); } catch {}
      res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
      res.end(html);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/log') {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => { try { browserLog = JSON.parse(body); } catch {} res.writeHead(200, {'content-type': 'application/json'}); res.end('{}'); });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/state') {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(JSON.stringify({browserLog, stderrTail: stderr.slice(-2000)}));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/rpc') {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        try {
          const reqMsg = JSON.parse(body);
          const id = reqMsg.id !== undefined ? reqMsg.id : Math.floor(Math.random() * 1e9);
          if (childExit) {
            const msg = `MCP server exited early (code=${childExit.code}) ${childExit.stderr || childExit.error || ''}`;
            res.writeHead(502, {'content-type': 'application/json'});
            res.end(JSON.stringify({jsonrpc: '2.0', id, error: {code: -32002, message: msg}}));
            return;
          }
          const timer = setTimeout(() => {
            if (pending.has(id)) { pending.delete(id); res.writeHead(504, {'content-type': 'application/json'}); res.end(JSON.stringify({jsonrpc: '2.0', id, error: {code: -32001, message: 'server timeout'}})); }
          }, 30000);
          pending.set(id, (msg) => { clearTimeout(timer); res.writeHead(200, {'content-type': 'application/json'}); res.end(JSON.stringify(msg)); });
          try {
            child.stdin.write(JSON.stringify({...reqMsg, id}) + '\n');
          } catch (writeErr) {
            pending.delete(id);
            clearTimeout(timer);
            const msg = `MCP server stdin closed: ${writeErr && writeErr.message ? writeErr.message : String(writeErr)}`;
            res.writeHead(502, {'content-type': 'application/json'});
            res.end(JSON.stringify({jsonrpc: '2.0', id, error: {code: -32002, message: msg}}));
          }
        } catch (e) {
          res.writeHead(400, {'content-type': 'application/json'}); res.end(JSON.stringify({jsonrpc: '2.0', id: null, error: {code: -32700, message: String(e)}}));
        }
      });
      return;
    }
    res.writeHead(404); res.end('not found');
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    url: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    child,
    getBrowserLog: () => browserLog,
    getStderr: () => stderr,
    getChildExit: () => childExit,
    close: async () => {
      try { child.stdin.end(); } catch {}
      try { child.kill(); } catch {}
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export async function waitChildExit(child, timeoutMs = 8000){
  if (!child || child.exitCode !== null) return true;
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once('exit', () => finish(true));
    child.once('close', () => finish(true));
  });
}

// Remove a directory this process owns, tolerating transient Windows locks
// (antivirus / browser shutdown still holding handles). Never throws.
export async function removeDirWithRetry(dir, {attempts = 15, delayMs = 250} = {}){
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    try {
      fs.rmSync(dir, {recursive: true, force: true});
      return {ok: true};
    } catch (e) {
      lastErr = e;
      const code = e && e.code;
      if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'ENOTEMPTY' && code !== 'EACCES') break;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  return {ok: false, error: lastErr};
}

// Distinct exit codes: 1 = selftest assertion/run failure, 2 = selftest passed
// but temporary profile cleanup failed, 0 = all good.
export function selftestExitCode(selftestPassed, cleanupOk){
  if (!selftestPassed) return 1;
  if (!cleanupOk) return 2;
  return 0;
}

function parseArgs(argv){
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    if (k === 'selftest' || k === 'keep') { out[k] = true; continue; }
    out[k] = argv[++i];
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const codexHome = args['codex-home'] || path.join(os.homedir(), '.codex');
  const dataDir = args['data-dir'] || fs.mkdtempSync(path.join(os.tmpdir(), 'powertools-hostsim-'));
  const sim = await startHostSim({codexHome, dataDir, serverEntry: args.entry, port: args.port ? Number(args.port) : 0});
  console.log(`HOST_SIM_URL=${sim.url}`);
  if (args.selftest) {
    const chrome = args.browser || findBrowser();
    if (!chrome) { console.error('no chrome/edge found for selftest'); await sim.close(); process.exit(2); }
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-chrome-'));
    const url = `${sim.url}/?selftest=1&theme=${args.theme || 'dark'}`;
    const p = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${profile}`, '--window-size=1200,1400', '--virtual-time-budget=45000', '--dump-dom', url], {stdio: ['ignore', 'ignore', 'ignore']});
    const t0 = Date.now();
    let done = false;
    while (Date.now() - t0 < 70000) {
      const log = sim.getBrowserLog();
      if (log && log.finished) { done = true; break; }
      const ce = sim.getChildExit ? sim.getChildExit() : null;
      if (ce || sim.child.exitCode !== null) {
        const code = ce ? ce.code : sim.child.exitCode;
        console.error(`selftest aborted: MCP server exited early (code=${code}) ${sim.getStderr().slice(-1000)}`);
        break;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    try { p.kill(); } catch {}
    await waitChildExit(p, 8000);
    const log = sim.getBrowserLog();
    if (!done || !log || !log.selftest) {
      console.error('selftest did not finish', JSON.stringify(log && {calls: log.calls && log.calls.length, stderr: sim.getStderr().slice(-800)}));
      await sim.close();
      const cleanup = await removeDirWithRetry(profile);
      if (!cleanup.ok) console.error(`CLEANUP_FAILED: 无法删除临时 Chrome 配置目录（${(cleanup.error && cleanup.error.code) || cleanup.error}）：${profile}`);
      process.exit(1);
    }
    for (const r of log.selftest) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? ' :: ' + r.detail : ''}`);
    console.log(`SELFTEST ${log.selftestPassed ? 'PASS' : 'FAIL'} (${log.selftest.filter((r) => r.ok).length}/${log.selftest.length})`);
    console.log(`tool calls: ${log.calls.length}`);
    await sim.close();
    const cleanup = await removeDirWithRetry(profile);
    if (!cleanup.ok) {
      // Cleanup failure is reported distinctly from assertion failures.
      console.error(`CLEANUP_FAILED: 临时 Chrome 配置目录未能删除（${(cleanup.error && cleanup.error.code) || cleanup.error}）：${profile}`);
    }
    if (!log.selftestPassed) process.exit(1);
    process.exit(selftestExitCode(log.selftestPassed, cleanup.ok));
  } else {
    console.log('press Ctrl+C to stop');
    await new Promise(() => {});
  }
}

function findBrowser(){
  const cands = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const c of cands) if (fs.existsSync(c)) return c;
  return null;
}