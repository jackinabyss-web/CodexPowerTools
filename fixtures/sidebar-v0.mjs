import {createInterface} from 'node:readline';

const title = 'Codex PowerTools';
const uri = 'ui://powertools/panel.html';
const mimeType = 'text/html;profile=mcp-app';
const resource = {uri, mimeType, name:'powertools-panel', title};
const icons = [{mimeType:'image/svg+xml',src:'data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="1" y="1" width="22" height="22" rx="6" fill="#0d8072"/><path d="M6 17v-5m6 5V6m6 11V9" stroke="white" stroke-width="2.5"/></svg>').toString('base64')}];
const tool = {
  name:'open_powertools', title, icons, description:'Open the local sidebar test panel.',
  inputSchema:{type:'object', properties:{},additionalProperties:false},
  annotations:{title,readOnlyHint:true,destructiveHint:false,openWorldHint:false,idempotentHint:true},
  _meta:{ui:{resourceUri:uri,visibility:['app']},'openai/ui':{entrypoints:[{type:'global'}],preferredModelDisplayMode:'fullscreen'}}
};
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{color-scheme:light dark;font:16px/1.6 system-ui;margin:0;color:CanvasText;background:Canvas}
main{max-width:600px;margin:9vh auto;padding:32px}small{color:light-dark(#097367,#72d8c8);font-weight:600;letter-spacing:.08em}h1{font-size:32px;margin:12px 0}
button{background:#087165;color:white;border:0;border-radius:10px;padding:12px 20px;font:inherit;cursor:pointer}p{margin-bottom:28px}</style>
<main><small>● &nbsp; CODEX POWERTOOLS &nbsp; / &nbsp; 本地测试</small>
<h1>侧栏面板已打开</h1><p>点一下按钮，然后切换到项目对话。再次打开 PowerTools，查看计数是否保留。计数只在当前面板内存中保存。</p>
<button type="button">测试点击 · 0</button></main>
<script>
let count=0;
document.querySelector('button').onclick=e=>e.currentTarget.textContent='测试点击 · '+(++count);
function send(data){parent.postMessage({jsonrpc:'2.0',...data},'*')}
addEventListener('message',e=>{
 if(e.source!==parent||e.data?.jsonrpc!=='2.0')return;
 if(e.data.id===1&&e.data.result)send({method:'ui/notifications/initialized',params:{}});
 if(e.data.method==='ui/resource-teardown')send({id:e.data.id,result:{}});
});
send({id:1,method:'ui/initialize',params:{protocolVersion:'2026-01-26',appInfo:{name:'powertools-poc',version:'0.1.0'},appCapabilities:{}}});
</script></html>`;

function handle(method,p){
  switch(method){
    case 'initialize': return {protocolVersion:p.protocolVersion,capabilities:{tools:{},resources:{}},serverInfo:{name:'powertools-poc',title,version:'0.1.0',icons}};
    case 'ping':return {};
    case 'tools/list':return {tools:[tool]};
    case 'resources/list':return {resources:[resource]};
    case 'resources/templates/list':return {resourceTemplates:[]};
    case 'resources/read':
      if(p.uri===uri)return {contents:[{uri,mimeType,text:html,_meta:{ui:{csp:{connectDomains:[],resourceDomains:[]}}}}]};
      break;
    case 'tools/call':
      if(p.name===tool.name)return {content:[{type:'text',text:'Codex PowerTools'}]};
      break;
    default:throw {code:-32601,message:'Method not found'};
  }
  throw {code:-32602,message:'Unknown tool or resource'};
}
const input=createInterface({input:process.stdin,crlfDelay:Infinity});
for await(const line of input){
  let id=null;
  try{
    const req=JSON.parse(line);
    if(req.id===undefined||!req.method)continue;
    id=req.id;
    console.log(JSON.stringify({jsonrpc:'2.0',id,result:handle(req.method,req.params??{})}));
  }catch(e){
    console.log(JSON.stringify({jsonrpc:'2.0',id,error:e.code===-32601||e.code===-32602?e:{code:-32700,message:'Invalid request'}}));
  }
}
