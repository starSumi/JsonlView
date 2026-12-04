// Real App + SessionsWorkbenchApp; bounded synthetic Host, no native VS Code GUI.
// node test/webview/studio-workspace-tabs.dom-smoke.mjs <chromium-executable> <fresh-outside-product-directory>
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { CdpClient } from '../../scripts/cdp-measurement-lifecycle.mjs';
import { domSmokeClickPoint } from './dom-smoke-click-point.mjs';
import { createExecutionIdentity, createExecutionIdentityPlugin } from '../../scripts/execution-identity.mjs';
import { assertOutsideTree } from '../../scripts/path-boundary.mjs';

const product = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const browserPath = process.argv[2];
const importOnly = process.argv[4] === '--import-only';
if (!browserPath || !process.argv[3]) throw new Error('Supply Chromium and a fresh output directory outside the product.');
const output = resolve(process.argv[3]);
await assertOutsideTree(product, output, 'Workspace tabs DOM evidence');
await mkdir(dirname(output), { recursive: true });
await mkdir(output); // Refuse to overwrite an earlier evidence run.
const ownPath = 'test/webview/studio-workspace-tabs.dom-smoke.mjs';
await writeFile(join(output, 'driver.mjs'), await readFile(join(product, ownPath)));
const source = path => JSON.stringify(join(product, path).replaceAll('\\', '/'));
const identity = await createExecutionIdentity({ rootDirectory: product, buildMode: 'test' });
const bundled = await build({
  stdin: { resolveDir: product, loader: 'tsx', contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { App } from ${source('src/webview/App.tsx')};
    import { SessionsWorkbenchApp } from ${source('src/webview/sessions-workbench.tsx')};
    import { PROTOCOL_VERSION, keyPath } from ${source('src/shared/types.ts')};
    import { recordColumnForPath } from ${source('src/webview/format.ts')};
    import { isSessionsWorkbenchReplyMessage, isSessionsWorkbenchRequestMessage } from ${source('src/shared/contracts/sessions-workbench.ts')};
    import ${source('src/webview/styles.css')};
    const columns = ['status'].map(name => recordColumnForPath(keyPath(name)));
    const rows = Array.from({length:20}, (_, i) => ({ref:{generation:'g1',ordinal:String(i),byteStart:String(i*100),
      byteEndExclusive:String(i*100+100),contentByteLength:'99',delimiterByteLength:1,parseState:'valid'},
      genericSummary:'Synthetic record '+i,cells:columns.map(c=>({columnId:c.id,kind:'string',value:'synthetic'}))}));
    const summary={snapshot:{documentId:'tabs-dom',generation:'g1',uri:'file:///synthetic-tabs.jsonl',scheme:'file',
      sizeBytes:'2000',mtimeMs:1,prefixFingerprint:'synthetic',observedAt:'2026-11-18T00:00:00Z'},
      profileId:'generic',profileSuggestions:[],indexedBytes:'2000',indexedRecords:'20',indexingComplete:true,validRecords:'20',problemRecords:'0'};
    const catalogPage=request=>{
      const start=request.payload.cursor==='page-two'?200:0;
      return {type:'page',enabled:true,sort:request.payload.scope?.sort??'activity',
        sources:[{sourceId:'source-1',provider:'codex',label:'Bounded source',generation:'catalog-g1',count:280,status:'cached',hasMore:false,
          reference:{providerId:'codex',sourceId:'source-1',nativeId:'@source',referenceKind:'source'}}],
        rows:Array.from({length:80},(_,i)=>({sourceId:'source-1',providerId:'codex',generation:'catalog-g1',nativeId:'session-'+(start+i),
          label:'Bounded session '+(start+i),kind:'session',hasChildren:false})),...(start===0?{nextCursor:'page-two'}:{})};
    };
    const collectionPage=()=>({type:'collections',metadataRevision:window.collectionName?'2':'1',
      collections:[{collectionId:'collection-1',displayName:window.collectionName??'Bounded collection',entryCount:0}],entries:[]});
    window.rowsReply = request => window.dispatchEvent(new MessageEvent('message',{data:{protocolVersion:PROTOCOL_VERSION,
      direction:'host-to-webview',delivery:'reply',type:'ROWS',documentId:'tabs-dom',generation:'g1',requestId:request.requestId,
      payload:{columns,rows:window.queryResultRows??rows,...(request.payload.projection?{projection:request.payload.projection}:{}),
        anchorOrdinal:'19',hasBefore:false,hasAfter:false,indexedRecords:'20',totalRecords:'20'}}}));
    window.hostReply = request => {
      if(['SESSIONS_WORKBENCH_REQUEST','SESSIONS_REQUEST'].includes(request.type)&&request.payload.type===window.holdResourceType) {
        window.heldResource=request;return;
      }
      if(request.type==='SESSIONS_WORKBENCH_REQUEST') {
        if(!isSessionsWorkbenchRequestMessage(request)) throw new Error('Invalid synthetic Workbench request');
        const payload={version:1,revision:request.payload.revision};
        if(request.payload.type==='list') Object.assign(payload,catalogPage(request));
        else if(request.payload.type==='collections-list') Object.assign(payload,collectionPage());
        else if(request.payload.type==='previews-list') Object.assign(payload,{type:'previews',previews:[]});
        else if(request.payload.action==='create-inline-preview') Object.assign(payload,{type:'inline-preview-created',operationId:request.payload.operationId,previewId:window.importPreviewId});
        else Object.assign(payload,{type:'done',outcome:request.payload.type==='preview-open'?(window.importOpenOutcome??'accepted'):'accepted'});
        const message={type:'SESSIONS_WORKBENCH_REPLY',protocolVersion:1,generation:request.generation,requestId:request.requestId,payload};
        if(!isSessionsWorkbenchReplyMessage(message)) throw new Error('Invalid synthetic Workbench reply');
        window.dispatchEvent(new MessageEvent('message',{data:message})); return;
      }
      const reply=(type,payload)=>window.dispatchEvent(new MessageEvent('message',{data:{protocolVersion:PROTOCOL_VERSION,
        direction:'host-to-webview',delivery:'reply',type,documentId:'tabs-dom',generation:'g1',requestId:request.requestId,payload}}));
      if(request.type==='READY') reply('OPENED',summary);
      else if(request.type==='GET_ROWS') {if(window.holdRows) window.heldRows.push(request);else window.rowsReply(request);}
      else if(request.type==='GET_SCHEMA') reply('SCHEMA',{fields:[],totalFields:0,complete:true});
      else if(request.type==='SESSIONS_REQUEST') {
        const common={version:1,revision:request.payload.revision};
        if(request.payload.type==='list') reply('SESSIONS_RESULT',{...common,...catalogPage(request)});
        else if(request.payload.type==='collections-list') reply('SESSIONS_RESULT',{...common,...collectionPage()});
        else if(request.payload.type==='previews-list') reply('SESSIONS_RESULT',{...common,type:'previews',previews:[]});
        else reply('SESSIONS_RESULT',{...common,type:'done',outcome:'accepted'});
      }
    };
    window.heldRows=[];
    window.importPreviewId='12345678-1234-4234-8234-123456789abc';
    let root=createRoot(document.getElementById('fixture-root'));
    const render=()=>root.render(new URL(location.href).searchParams.get('mode')==='workbench' ? <SessionsWorkbenchApp/> : <App/>);
    window.reconstruct=()=>{root.unmount();root=createRoot(document.getElementById('fixture-root'));render();};
    render();
  ` },
  bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', metafile: true,
  define: { 'process.env.NODE_ENV': '"production"' }, tsconfig: join(product, 'tsconfig.json'),
  outfile: join(output, 'fixture.js'), plugins: [createExecutionIdentityPlugin({ identity })],
});
const git = (...args) => execFileSync('git', args, { cwd: product, encoding: 'utf8', windowsHide: true }).trim();
const paths = [...new Set([...Object.keys(bundled.metafile.inputs)
  .filter(path => !path.startsWith('<') && !path.includes('node_modules') && !path.startsWith('jsonlview-execution-identity:'))
  .map(path => relative(product, resolve(product, path)).replaceAll('\\', '/')),
  ownPath, 'package.json', 'pnpm-lock.yaml', 'tsconfig.json', 'scripts/cdp-measurement-lifecycle.mjs',
  'scripts/execution-identity.mjs', 'scripts/path-boundary.mjs'])].sort();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceManifest = await Promise.all(paths.map(async path => ({path,sha256:sha256(await readFile(join(product,path)))})));
const manifestText = `${JSON.stringify({productRevision:git('rev-parse','HEAD'),sourceState:git('status','--short'),
  executionIdentity:identity,sourceManifest},null,2)}\n`;
await writeFile(join(output,'source-manifest.json'),manifestText);
await writeFile(join(output,'index.html'),`<!doctype html><html><head><meta charset="utf-8"><style>
  :root{--vscode-editor-foreground:#20242c;--vscode-editor-background:#fff;--vscode-sideBar-background:#f5f6f8;
    --vscode-sideBar-foreground:#20242c;--vscode-panel-border:#d6d9de;--vscode-focusBorder:#005fb8;
    --vscode-button-foreground:#fff;--vscode-button-background:#005fb8;--vscode-toolbar-hoverBackground:#e5e7eb;}
  body{font:13px system-ui}#fixture-root{width:100%;height:100%;overflow:hidden}
  </style><link rel="stylesheet" href="fixture.css"></head>
  <body data-document-id="tabs-dom" data-generation="bootstrap" data-page-size="20" data-active="true" data-visible="true">
  <div id="fixture-root"></div><script>
  if(new URL(location.href).searchParams.get('mode')==='workbench') document.body.dataset.generation='0123456789abcdef0123456789abcdef';
  if(sessionStorage.getItem('driver-next-state')!==null){sessionStorage.setItem('tab-state',sessionStorage.getItem('driver-next-state'));sessionStorage.removeItem('driver-next-state');}
  window.trace={sent:[],errors:[]};window.onerror=message=>window.trace.errors.push(String(message));
  window.onunhandledrejection=event=>window.trace.errors.push(String(event.reason));
  window.__jsonlViewVscodeApi={getState:()=>JSON.parse(sessionStorage.getItem('tab-state')||'null')??undefined,
    setState:value=>{sessionStorage.setItem('tab-state',JSON.stringify(value));return value;},
    postMessage:message=>{window.trace.sent.push(message);setTimeout(()=>window.hostReply(message),0);}};
  window.acquireVsCodeApi=()=>window.__jsonlViewVscodeApi;
  </script><script src="fixture.js"></script></body></html>`);

const profile = await mkdtemp(join(tmpdir(),'jsonlview-workspace-tabs-'));
const browser = spawn(browserPath,['--headless=new','--no-first-run','--no-default-browser-check',
  '--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--user-data-dir='+profile,'about:blank'],
{ windowsHide:true,stdio:'ignore' });
let client;
const checks=[];
const leftEvidence=[];
const until = async (read,label='DOM state') => {
  const deadline=performance.now()+10_000;
  let lastError;
  while(performance.now()<deadline) {
    try {const result=await read();if(result) return result;} catch(error) {lastError=error;}
    await new Promise(done=>setTimeout(done,25));
  }
  throw new Error('Timed out: '+label,{cause:lastError});
};
const evaluate = async expression => {
  const result=await client.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  if(result.exceptionDetails) throw new Error(result.result?.description??result.exceptionDetails.text);
  return result.result.value;
};
const paint = () => evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))');
const callInPage = async (operation,...values) => {
  const {result:global}=await client.send('Runtime.evaluate',{expression:'globalThis'});
  try {
    const reply=await client.send('Runtime.callFunctionOn',{
      objectId:global.objectId,functionDeclaration:operation.toString(),
      arguments:values.map(value=>value===undefined?{}:{value}),returnByValue:true,awaitPromise:true,
    });
    if(reply.exceptionDetails) throw new Error(reply.result?.description??reply.exceptionDetails.text);
    return reply.result.value;
  } finally {
    await client.send('Runtime.releaseObject',{objectId:global.objectId});
  }
};
const act = async (operation,...values) => {await callInPage(operation,...values);await paint();};
const record = (name,pass) => {checks.push({name,pass:Boolean(pass)});assert.ok(pass,name);};
const tab = route => '#studio-workspace-tab-'+route;
const active = () => evaluate(`document.querySelector('.studio-workspace-tab[aria-selected="true"]')?.id.replace('studio-workspace-tab-','')??null`);
const opened = () => evaluate(`Array.from(document.querySelectorAll('.studio-workspace-tab')).map(e=>e.id.replace('studio-workspace-tab-',''))`);
const point = (selector,options) => domSmokeClickPoint(client, selector, {
  scroll: { block: 'nearest', inline: 'nearest' }, requireHit: true, ...options,
});
const click = async (selector,button='left',options) => {
  const location=await point(selector, options);
  await client.send('Input.dispatchMouseEvent',{type:'mousePressed',...location,button,clickCount:1});
  await client.send('Input.dispatchMouseEvent',{type:'mouseReleased',...location,button,clickCount:1});
  await paint();
};
const key = async (value,code=value,modifiers=0) => {
  await client.send('Input.dispatchKeyEvent',{type:'keyDown',key:value,code,modifiers});
  await client.send('Input.dispatchKeyEvent',{type:'keyUp',key:value,code,modifiers});await paint();
};
const clickByLabel = (selector,label,trimMenuPrefix=false) => click(selector,'left',{label,trimMenuPrefix});
const menu = label => clickByLabel('[role="menuitem"]',label,true);
const context = route => click(tab(route),'right');
const toolsMenu = async label => {await click('[aria-label="Workspace tab actions"]');await menu(label);};
const rail = label => click(`.studio-rail-action[aria-label="${label}"]`);
const state = () => evaluate('window.__jsonlViewVscodeApi.getState().studioWorkspaceTabState');
const visibleFocus = () => evaluate(`(()=>{const e=document.activeElement;return Boolean(e&&!e.closest('[hidden],[inert]')&&e.getBoundingClientRect().width>0);})()`);
const survivorFocus = async route => await visibleFocus() && await callInPage(function (tabId) { return (document.activeElement.id===tabId); }, 'studio-workspace-tab-'+route);
const input = async (selector,value) => act(function (targetSelector, inputValue) { const e=document.querySelector(targetSelector);
  Object.getOwnPropertyDescriptor(e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(e,inputValue);
  e.dispatchEvent(new Event('input',{bubbles:true})); }, selector, value);
const boot = async (mode,saved) => {
  await act(function (savedState) { sessionStorage.setItem('driver-next-state',savedState);window.oldBoot=true; }, JSON.stringify(saved??null));
  await client.send('Page.navigate',{url:pathToFileURL(join(output,'index.html')).href+'?mode='+mode});
  await until(()=>evaluate(`!window.oldBoot&&Boolean(document.querySelector('.studio-workspace-tabs'))`),'boot '+mode);
  if(mode==='native') await until(()=>evaluate(`document.querySelectorAll('[data-row-ordinal]').length===20
    ||Boolean(document.querySelector('#query-studio [aria-label="Run query"]:not([disabled])'))
    ||Boolean(document.querySelector('.studio-session-tree [title="Open session in JsonlView"]'))`),'real reader, Query, or Sessions projection');
  await paint();
};
const reload = async () => {
  await act(function () { window.oldBoot=true; });await client.send('Page.reload');
  await until(()=>evaluate(`!window.oldBoot&&Boolean(document.querySelector('.studio-workspace-tabs'))`),'persisted reload');await paint();
};
const close = label => click(`[aria-label="Close ${label} workspace"]`);
const tabsSeed = (opened,active,pinned=[]) => ({studioWorkspaceTabState:{version:1,opened,pinned,active}});
const leftSnapshot = () => evaluate(`(()=>{
  const tree=document.querySelector('.studio-session-tree'),viewport=document.querySelector('[data-session-tree-viewport]');
  const pane=document.querySelector('#sessions-workbench-left')??document.querySelector('#studio-drawer');
  const saved=window.__jsonlViewVscodeApi.getState();
  return {sameTree:tree===window.leftBaseline?.tree,sameViewport:viewport===window.leftBaseline?.viewport,
    visible:Boolean(tree&&!tree.closest('[hidden],[inert]')&&tree.getBoundingClientRect().height>0),
    scroll:viewport?.scrollTop,width:pane?.getBoundingClientRect().width,preferred:saved.studioLeftPaneWidth,leftPreference:saved.studioActiveDrawer,
    page:tree?.querySelector('[title="Open session in JsonlView"]')?.textContent,
    previousEnabled:!tree?.querySelector('.studio-tree-paging button')?.disabled,
    disclosure:tree?.querySelector('[data-session-tree-item="provider:claude"]')?.getAttribute('aria-expanded')};})()`);
const preserveLeft = async (mode,action) => {
  const now=await leftSnapshot();leftEvidence.push({mode,action,...now});
  record(mode+' '+action+' preserves exact left tree, page, scroll, disclosure and width',
    now.sameTree&&now.sameViewport&&now.visible&&now.previousEnabled&&now.page==='Bounded session 200'
      &&now.disclosure==='false'&&now.preferred===340&&now.leftPreference==='sessions'
      &&await evaluate(`Math.abs(document.querySelector('[data-session-tree-viewport]').scrollTop-window.leftBaseline.scroll)<2
        &&Math.abs((document.querySelector('#sessions-workbench-left')??document.querySelector('#studio-drawer')).getBoundingClientRect().width-window.leftBaseline.width)<2`));
};
const resourceGeometry = async (mode, action, overlay = false) => {
  const geometry = await evaluate(`(() => {
    const left=document.querySelector('#sessions-workbench-left')??document.querySelector('#studio-drawer');
    const page=document.querySelector('.sessions-workbench-resource-page:not([hidden])')??document.querySelector('.studio-workspace-page:not([hidden])');
    if(!left||!page)return null;
    const rect=element=>{const r=element.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};};
    const pane=rect(left),resource=rect(page),viewport=document.querySelector('[data-session-tree-viewport]');
    const treeTarget=Array.from(left.querySelectorAll('.studio-resource-open')).find(element=>{
      if(!viewport)return false;const r=rect(element),v=rect(viewport);return r.width>0&&r.height>0&&r.top>=v.top&&r.bottom<=v.bottom;
    });
    const hit=(element,scope)=>{if(!element)return false;const r=rect(element);if(r.width<=0||r.height<=0)return false;
      const x=Math.min(innerWidth-1,r.left+r.width/2),y=Math.min(innerHeight-1,r.top+r.height/2);return scope.contains(document.elementFromPoint(x,y));};
    const form=page.querySelector('input:not([disabled])'),heading=page.querySelector('h1')??page;
    const leftVisible=!left.hidden&&!left.inert&&pane.width>0;
    return {pane,resource,leftVisible,formPresent:Boolean(form),treeHit:!leftVisible||hit(treeTarget,treeTarget),
      resourceHit:hit(form??heading,form??heading),resourceContainsHit:hit(form??heading,page),
      gridColumns:getComputedStyle(page.parentElement).gridTemplateColumns};
  })()`);
  leftEvidence.push({mode,action,geometry});
  record(mode+' '+action+' resource geometry and hit testing respect the retained Navigator',Boolean(geometry)
    &&(overlay ? geometry.leftVisible&&geometry.treeHit
      : geometry.resourceHit&&geometry.resourceContainsHit&&(!geometry.leftVisible
        || geometry.resource.left>=geometry.pane.right-1&&geometry.treeHit)));
};

try {
  browser.on('error',error=>{checks.push({name:'browser process',pass:false,error:String(error)});});
  const port=await until(async()=> (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0],'Chromium startup');
  const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  client=new CdpClient(targets.find(t=>t.type==='page').webSocketDebuggerUrl);await client.open();
  await client.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await client.send('Page.navigate',{url:pathToFileURL(join(output,'index.html')).href});
  await until(()=>evaluate(`typeof window.hostReply==='function'&&document.querySelectorAll('[data-row-ordinal]').length===20`),'initial real App');
  assert.deepEqual(await evaluate('__JSONLVIEW_EXECUTION_IDENTITY_V1__'),identity);
  record('runtime execution binding equals the source build identity',true);
  await rail('Query Studio');
  record('Query docks to the left of the visible document',await evaluate(`(() => {
    const query=document.querySelector('#studio-workspace-panel-query').getBoundingClientRect();
    const reader=document.querySelector('#studio-workspace-panel-document');
    return !reader.hidden&&query.width>200&&query.right<=reader.getBoundingClientRect().left+1;
  })()`));
  await input('#query-studio [aria-label="Search current records"]','synthetic retained query');
  await act(function () { window.queryNode=document.querySelector('#query-studio [aria-label="Search current records"]');window.readerNode=document.querySelector('#studio-workspace-panel-document');window.holdRows=true; });
  await click('#query-studio [aria-label="Run query"]');
  await until(()=>evaluate('window.heldRows.length===1'),'held query request');
  record('real Query is pending before close',await evaluate(`Boolean(document.querySelector('#query-studio [aria-label="Cancel running query"]'))`));
  record('pending Query keeps the previous rows and mounted reader visible',await evaluate(`!window.readerNode.hidden&&document.querySelectorAll('[data-row-ordinal]').length===20`));
  await act(function () { window.closeStart=window.trace.sent.length; });await close('Query Studio');
  record('closing active Query focuses its visible Document survivor',await active()==='document'&&await survivorFocus('document'));
  record('closing Query dispatches no CANCEL or second row request',await evaluate(`!window.trace.sent.slice(window.closeStart).some(r=>['CANCEL','GET_ROWS'].includes(r.type))`));
  await act(function () { window.holdRows=false;window.rowsReply(window.heldRows[0]); });
  record('late query reply cannot reopen or activate Query',await active()==='document'&&!(await opened()).includes('query'));
  await rail('Query Studio');
  record('Query reopens the same mounted editor and draft',await evaluate(`document.querySelector('#query-studio [aria-label="Search current records"]')===window.queryNode&&window.queryNode.value==='synthetic retained query'`));
  await until(()=>evaluate(`Boolean(document.querySelector('#query-studio [aria-label="Run query"]:not([disabled])'))`),'settled query');
  await act(function () { window.rerunStart=window.trace.sent.length;window.holdRows=true; });await click('#query-studio [aria-label="Run query"]');
  await until(()=>evaluate(`window.trace.sent.slice(window.rerunStart).some(r=>r.type==='GET_ROWS')`),'resubmitted query');await paint();
  record('query submits again after hidden completion without cancellation',await evaluate(`window.trace.sent.slice(window.rerunStart).filter(r=>r.type==='GET_ROWS').length===1&&!window.trace.sent.slice(window.rerunStart).some(r=>r.type==='CANCEL')`));
  await act(function () {
    window.holdRows=false;
    window.queryResultRows=[];
    window.rowsReply(window.heldRows.at(-1));
    delete window.queryResultRows;
  });
  await until(()=>evaluate(`document.querySelectorAll('[data-row-ordinal]').length===0`),'filtered reader after accepted query');
  record('accepted query displays the filtered empty page beside the retained draft',
    await active()==='query'&&await evaluate(`document.querySelector('#studio-workspace-panel-document')===window.readerNode
      &&!window.readerNode.hidden&&window.queryNode.isConnected&&window.queryNode.value==='synthetic retained query'`));
  const queryClear = '#query-studio .query-studio-clear';
  record('Query owns Clear query and both toolbars expose Refresh', await evaluate(`Boolean(
    document.querySelector('#query-studio [aria-label="Refresh"]')?.getClientRects().length
    && document.querySelector(${JSON.stringify(queryClear)})?.getClientRects().length
    && document.querySelector('.workspace-header [aria-label="Refresh"]')?.getClientRects().length
    && !document.querySelector('.workspace-header [aria-label="Clear query"]'))`));
  await click(queryClear);
  await until(()=>evaluate(`document.querySelectorAll('[data-row-ordinal]').length===20&&window.queryNode.value===''`),'cleared query and restored rows');
  await input('#query-studio [aria-label="Search current records"]','unsubmitted draft');
  await click(queryClear);
  await until(()=>evaluate(`window.queryNode.value===''`),'clear also resets an unsubmitted draft');
  record('query lifetime scenarios have no script errors',await evaluate('window.trace.errors.length===0'));

  for(const mode of ['native','workbench']) {
    await boot(mode);
    await rail('Import & Paste');
    const importEditor = mode === 'native' ? '#studio-paste-jsonl' : '.studio-import textarea';
    if (mode === 'workbench') await click('.studio-import [aria-controls][aria-expanded="false"]');
    const draft=JSON.stringify({text:'汉🙂'.repeat(12_000)})+'\n';
    assert.ok(draft.length<64*1024&&Buffer.byteLength(draft)>64*1024&&Buffer.byteLength(draft)<1024*1024);
    // Same-node memory retention is separate from the existing 64 KiB UTF-8 reload-draft limit.
    await input(importEditor,draft);
    await act(function (editorSelector, expectedDraft) { window.importNode=document.querySelector(editorSelector);window.expectedImportDraft=expectedDraft; }, importEditor, draft);
    if (mode === 'workbench') {
      await act(function () { window.importReader=document.querySelector('.sessions-workbench-center');window.importPanel=document.querySelector('#studio-workspace-panel-import'); });
      record('default import sidebar retains the visible session reader', await evaluate(`window.importPanel.dataset.sidebar==='true'&&!window.importReader.hidden`));
      await click('[aria-label="Expand import workspace"]');
      record('expanded import keeps the exact draft, panel and reader mounted', await evaluate(`window.importPanel.dataset.sidebar==='false'&&window.importReader.hidden&&window.importReader.isConnected&&window.importNode===document.querySelector('.studio-import textarea')&&window.importNode.value===window.expectedImportDraft&&document.activeElement.getAttribute('aria-label')==='Collapse to import sidebar'`));
      await click('[aria-label="Collapse to import sidebar"]');
      record('collapse restores the reader and keeps the input and focus', await evaluate(`window.importPanel.dataset.sidebar==='true'&&!window.importReader.hidden&&window.importNode===document.querySelector('.studio-import textarea')&&!window.importNode.closest('[hidden]')&&document.activeElement.getAttribute('aria-label')==='Expand import workspace'`));
    }
    await close('Import & Paste');
    record(mode+' Import close keeps the complete multibyte draft connected and hidden',await evaluate(`window.importNode.isConnected&&window.importNode.value===window.expectedImportDraft&&Boolean(window.importNode.closest('[hidden],[inert]'))`));
    await rail('Import & Paste');
    record(mode+' Import reopen retains the same textarea and exact multibyte text',await callInPage(function (editorSelector) { return (document.querySelector(editorSelector)===window.importNode&&window.importNode.value===window.expectedImportDraft); }, importEditor));
    record(mode+' draft presentation sends no intake or source-open command',await evaluate(`!window.trace.sent.some(r=>['STUDIO_INTAKE','STUDIO_CONNECT'].includes(r.type)||r.payload?.type==='intake'||r.payload?.type==='open')`));
    if (mode==='workbench') {
      const action = label => clickByLabel('.studio-import button',label);
      const noPreviewWrites = () => evaluate(`!window.trace.sent.some(message=>message.payload?.action==='create-inline-preview'||message.payload?.type==='preview-open')`);
      await click('[aria-label="Expand import workspace"]');
      await action('Check draft');
      await key('Escape');
      record('expanded check followed by Escape keeps the result in the sidebar without preview writes',await noPreviewWrites()&&await evaluate(`document.querySelector('.studio-import').dataset.mode==='sidebar'&&Boolean(document.querySelector('.studio-import-review'))`));
      await action('Open temporary preview');
      await until(()=>evaluate(`window.trace.sent.some(message=>message.payload?.type==='preview-open')`),'exact inline receipt opens preview');
      record('expanded candidate opens once by its exact receipt after explicit submit',await evaluate(`window.trace.sent.filter(message=>message.payload?.type==='preview-open').length===1&&window.trace.sent.find(message=>message.payload?.type==='preview-open').payload.previewId===window.importPreviewId`));
      await input(importEditor,'{"sidebar":true}\n');
      await act(function () { window.holdResourceType='add-source';window.heldResource=undefined; });
      await action('Preview draft');
      await until(()=>evaluate('Boolean(window.heldResource)'),'held sidebar create');
      await click('[aria-label="Expand import workspace"]');
      await act(function () { window.holdResourceType=undefined;window.hostReply(window.heldResource); });
      await until(()=>evaluate(`window.trace.sent.filter(message=>message.payload?.type==='preview-open').length===2`),'sidebar intent opens while expanded');
      record('sidebar submission still opens exactly once after expanding ahead of its receipt',await evaluate(`window.trace.sent.filter(message=>message.payload?.type==='preview-open').length===2&&window.trace.sent.filter(message=>message.payload?.type==='preview-open').every(message=>message.payload.previewId===window.importPreviewId)`));
      await click('[aria-label="Collapse to import sidebar"]');
      await input(importEditor,'{"obsolete":true}\n');
      await act(function () { window.holdResourceType='add-source';window.heldResource=undefined; });
      await action('Preview draft');
      await until(()=>evaluate('Boolean(window.heldResource)'),'held stale create');
      await input(importEditor,'{"replacement":true}\n');
      await act(function () { window.holdResourceType=undefined;window.hostReply(window.heldResource); });
      record('late create receipt cannot clear the replacement or open a preview',await evaluate(`window.importNode.value==='{"replacement":true}\\n'&&window.trace.sent.filter(message=>message.payload?.type==='preview-open').length===2`));
      await act(function () { window.dropStart=window.trace.sent.length;
        const transfer=new DataTransfer();transfer.items.add(new File(['{"drop":true}\n'],'synthetic.jsonl'));
        const target=document.querySelector('.studio-import-drop strong');
        target.dispatchEvent(new DragEvent('dragenter',{bubbles:true,cancelable:true,dataTransfer:transfer})); });
      record('file hover highlights the plus drop target',await evaluate(`document.querySelector('.studio-import-drop').dataset.dragging==='true'`));
      await act(function () { const transfer=new DataTransfer();transfer.items.add(new File(['{"drop":true}\n'],'synthetic.jsonl'));
        document.querySelector('.studio-import-drop strong').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer})); });
      await until(()=>evaluate(`window.trace.sent.slice(window.dropStart).some(message=>message.payload?.type==='preview-open')`),'nested file drop opens byte preview');
      record('nested file drop submits once, clears highlight and preserves the pasted draft',await evaluate(`window.trace.sent.slice(window.dropStart).filter(message=>message.payload?.action==='create-inline-preview').length===1&&window.trace.sent.slice(window.dropStart).filter(message=>message.payload?.type==='preview-open').length===1&&document.querySelector('.studio-import-drop').dataset.dragging==='false'&&window.importNode.value==='{"replacement":true}\\n'`));
    }
    await toolsMenu('Close all workspaces');
    record(mode+' close all is empty with visible rail focus',await active()===null&&(await opened()).length===0&&await evaluate(`document.activeElement.matches('.studio-rail-action')&&Boolean(document.querySelector('[aria-label="No open workspaces"]'))`) && await visibleFocus());
    assert.deepEqual(await state(),{version:1,opened:[],pinned:[],active:null});
    record(mode+' v1 persists only opened, pinned and active',Object.keys(await state()).sort().join(',')==='active,opened,pinned,version');
    await reload();
    record(mode+' valid empty v1 survives full reload without forced defaults',(await opened()).length===0&&await active()===null);
    await rail('Collections');
    record(mode+' empty rail reopens one workspace in one click',JSON.stringify(await opened())==='["collections"]'&&await active()==='collections');
    record(mode+' has no script errors',await evaluate('window.trace.errors.length===0'));
  }

  const importAction = label => clickByLabel('.studio-import button',label);
  const importCounts = () => evaluate(`({creates:window.trace.sent.filter(r=>r.payload?.action==='create-inline-preview').length,
    opens:window.trace.sent.filter(r=>r.payload?.type==='preview-open').length})`);
  const showImport = async () => {
    await rail('Import & Paste');
    if(await evaluate(`Boolean(document.querySelector('.studio-import [aria-controls][aria-expanded="false"]'))`))
      await click('.studio-import [aria-controls][aria-expanded="false"]');
  };
  for(const cause of ['inactive-late-done','navigation-late-done','failed-open']) for(const edit of [false,true]) {
    const scenario=cause+(edit?' with edit roundtrip to same text':' without edit');
    await boot('workbench');await showImport();
    const draft='{"retained":"'+scenario+'"}\n';
    await input('.studio-import textarea',draft);
    await act(function () { window.importPreviewId=crypto.randomUUID();window.holdResourceType='preview-open';window.heldResource=undefined; });
    await importAction('Preview draft');
    await until(()=>evaluate(`window.heldResource?.payload.type==='preview-open'`),scenario+' held open');
    await act(function () { window.originalOpen=window.heldResource;window.originalCreate=window.trace.sent.find(r=>r.payload?.action==='create-inline-preview'); });
    if(cause==='inactive-late-done') await act(function () { window.dispatchEvent(new MessageEvent('message',{data:{type:'SESSIONS_WORKBENCH_STATE',protocolVersion:1,generation:document.body.dataset.generation,active:false,visible:false}})); });
    else if(cause==='navigation-late-done') await rail('Previews');
    await act(function (openOutcome) { window.holdResourceType=undefined;window.importOpenOutcome=openOutcome;window.hostReply(window.originalOpen); }, cause==='failed-open'?'unavailable':'shown');
    if(cause==='inactive-late-done') await act(function () { window.dispatchEvent(new MessageEvent('message',{data:{type:'SESSIONS_WORKBENCH_STATE',protocolVersion:1,generation:document.body.dataset.generation,active:true,visible:true}})); });
    else if(cause==='navigation-late-done') await showImport();
    record(scenario+' retains the exact draft after late or failed open',await callInPage(function (expectedDraft) { return (document.querySelector('.studio-import textarea').value===expectedDraft); }, draft));
    await click('[aria-label="Expand import workspace"]');
    if(edit) {
      await input('.studio-import textarea',draft+' ');
      await input('.studio-import textarea',draft);
      record(scenario+' changed-value input roundtrip retires the old review',await callInPage(function (expectedDraft) { return (document.querySelector('.studio-import textarea').value===expectedDraft&&!document.querySelector('.studio-import-review')); }, draft));
    }
    const before=await importCounts();await importAction('Check draft');
    assert.deepEqual(await importCounts(),before);
    record(scenario+' B Check is idle, ready and produces no create or open',await evaluate(`document.querySelector('.studio-import-review h3')?.textContent==='Ready to preview'
      &&!Array.from(document.querySelectorAll('.studio-import button')).find(e=>e.textContent==='Check draft').disabled
      &&!document.querySelector('.studio-import-error')&&!document.querySelector('.studio-import [role="status"]').textContent`));
    await act(function () { window.importOpenOutcome='shown'; });await importAction('Open temporary preview');
    await until(async()=> (await importCounts()).opens===before.opens+1,scenario+' explicit Open');
    const after=await importCounts();
    record(scenario+' explicit Open has exact retained preview and expected create ownership',after.creates===before.creates+(edit?1:0)
      &&await callInPage(function (hasEdit) { return (window.trace.sent.filter(r=>r.payload?.type==='preview-open').at(-1).payload.previewId===window.originalOpen.payload.previewId
        &&window.trace.sent.filter(r=>r.payload?.type==='preview-open').at(-1).requestId!==window.originalOpen.requestId
        &&(hasEdit ? window.trace.sent.filter(r=>r.payload?.action==='create-inline-preview').at(-1).payload.operationId!==window.originalCreate.payload.operationId : window.trace.sent.filter(r=>r.payload?.action==='create-inline-preview').length===1)); }, edit));
    await until(()=>evaluate(`document.querySelector('.studio-import textarea').value===''`),scenario+' successful settlement');
  }

  await boot('workbench');await showImport();await click('[aria-label="Expand import workspace"]');
  const sample512=JSON.stringify('界'.repeat(510)),sample513=JSON.stringify('é'.repeat(511));
  const sampleText=[sample512,sample513,'{"third":3}','{"fourth":4}'].join('\n')+'\n';
  const validationCases=[
    {name:'four records and 512/513 code-unit samples',text:sampleText,records:4,samples:[sample512,sample513.slice(0,511)+'…','{"third":3}']},
    {name:'exactly 1 MiB valid JSONL',text:JSON.stringify('界'.repeat(349_524))+'  ',records:1},
    {name:'exactly 1 MiB plus one valid byte',text:JSON.stringify('界'.repeat(349_524))+'   ',error:'1 MiB'},
    {name:'exactly 10,000 records',text:Array(10_000).fill('{}').join('\n'),records:10_000},
    {name:'10,001 records',text:Array(10_001).fill('{}').join('\n'),error:'10,000 records'},
    {name:'physical blank line two',text:'{}\n \n{}\n',error:'Line 2 is blank'},
    {name:'BOM at physical line one',text:'\uFEFF{}\n',error:'Line 1 is not valid JSON'},
    {name:'invalid Unicode string',text:'{"text":"\uD800"}\n',error:'valid Unicode'},
    {name:'physical malformed line two',text:'{}\n{"broken":}\n',error:'Line 2 is not valid JSON'},
  ];
  for(const fixture of validationCases) {
    const before=await importCounts();await input('.studio-import textarea',fixture.text);await importAction('Check draft');
    if(fixture.error) record('V06 '+fixture.name+' presents an alert and no stale ready review',await callInPage(function (expectedError) { return (document.querySelector('.studio-import [role="alert"]')?.textContent.includes(expectedError)&&!document.querySelector('.studio-import-review')); }, fixture.error));
    else {
      const expectedCount=fixture.records+' records · '+Buffer.byteLength(fixture.text).toLocaleString()+' bytes';
      record('V06 '+fixture.name+' presents ready, exact counts and unchanged original text',await callInPage(function (countLabel, expectedText) { return (document.querySelector('.studio-import-review h3')?.textContent==='Ready to preview'
        &&Array.from(document.querySelectorAll('.studio-import-review p')).some(p=>p.textContent===countLabel)
        &&document.querySelector('.studio-import textarea').value===expectedText&&!document.querySelector('.studio-import [role="alert"]')); }, expectedCount, fixture.text));
      if(fixture.samples) record('V06 browser samples are first three physical lines with code-unit truncation',await callInPage(function (expectedSamples) { return (document.querySelector('.studio-import-review pre').textContent===expectedSamples); }, fixture.samples.join('\n')));
    }
    assert.deepEqual(await importCounts(),before);
    record('V06 '+fixture.name+' Check has no preview write/open',true);
  }
  // Malformed bytes belong to File decoding, independently of the lone-surrogate string above.
  await act(function () { const transfer=new DataTransfer();transfer.items.add(new File([new Uint8Array([0x7b,0xff,0x7d])],'invalid.jsonl'));
    document.querySelector('.studio-import-drop').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer})); });
  await until(()=>evaluate(`document.querySelector('.studio-import [role="alert"]')?.textContent.includes('not valid UTF-8')`),'malformed UTF-8 drop alert');
  record('V06 actual drop decoding rejects malformed UTF-8 without create/open',(await importCounts()).creates===0&&(await importCounts()).opens===0);

  for(const bytes of [65_536,65_537]) {
    await boot('workbench');await showImport();
    const draft=JSON.stringify('界'.repeat(21_843))+' '.repeat(bytes-65_531);
    assert.equal(Buffer.byteLength(draft),bytes);assert.ok(draft.length<65_536);
    await input('.studio-import textarea',draft);
    const expected=bytes===65_536?draft:'';
    record('V08 '+bytes+' bytes has exact persisted cache boundary',await callInPage(function (expectedDraft) { return (window.__jsonlViewVscodeApi.getState().studioImportDraft===expectedDraft); }, expected));
    await act(function () { window.preReconstructNode=document.querySelector('.studio-import textarea');window.reconstruct(); });
    await until(()=>evaluate(`Boolean(document.querySelector('.studio-import textarea'))`),'component reconstruction');
    record('V08 '+bytes+' bytes reconstructs the actual component from persisted state',await callInPage(function (expectedDraft) { return (!window.preReconstructNode.isConnected&&document.querySelector('.studio-import textarea')!==window.preReconstructNode
      &&document.querySelector('.studio-import textarea').value===expectedDraft); }, expected));
    await reload();
    record('V08 '+bytes+' bytes survives full browser Webview reconstruction at the same cache boundary',await callInPage(function (expectedDraft) { return (document.querySelector('.studio-import textarea').value===expectedDraft); }, expected));
  }
  await boot('workbench');await showImport();await input('.studio-import textarea','{"obsoleteBeforeUnmount":true}\n');
  await act(function () { window.holdResourceType='add-source';window.heldResource=undefined; });await importAction('Preview draft');
  await until(()=>evaluate(`Boolean(window.heldResource)`),'held create before actual unmount');
  await input('.studio-import textarea','{"replacementAfterUnmount":true}\n');
  await act(function () { window.preReconstructNode=document.querySelector('.studio-import textarea');window.reconstruct(); });
  await until(()=>evaluate(`Boolean(document.querySelector('.studio-import textarea'))`),'replacement component reconstruction');
  const reconstructedCounts=await importCounts();
  await act(function () { window.holdResourceType=undefined;window.hostReply(window.heldResource); });
  record('V08 late old create after actual unmount cannot clear or open the reconstructed replacement',await evaluate(`!window.preReconstructNode.isConnected
    &&document.querySelector('.studio-import textarea').value==='{"replacementAfterUnmount":true}\\n'
    &&window.__jsonlViewVscodeApi.getState().studioImportDraft==='{"replacementAfterUnmount":true}\\n'`)
    &&JSON.stringify(await importCounts())===JSON.stringify(reconstructedCounts)&&await active()==='import');
  record('V03 V06 V08 added real-component browser scenarios have no script errors',await evaluate('window.trace.errors.length===0'));

  for (const width of [1280, 640]) for (const savedLeft of [false, true]) for (const entrance of ['expanded', 'sidebar']) {
    const scenario = `${width}px, saved left ${savedLeft}, ${entrance} entry`;
    const preference = savedLeft ? 'sessions' : 'none';
    await client.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await boot('workbench', { ...tabsSeed(['sessions', 'collections', 'import'], 'collections'), studioActiveDrawer: preference, studioWorkbenchDetailOpen: true });
    await rail('Import & Paste');
    if (entrance === 'sidebar') await click('.studio-import [aria-controls][aria-expanded="false"]');
    else await click('[aria-label="Expand import workspace"]');
    const draft = '{"genericPaneRestore":true}\n';
    await input('.studio-import textarea', draft);
    await act(function () { window.holdResourceType='add-source';window.heldResource=undefined; });
    const action = label => clickByLabel('.studio-import button',label);
    if (entrance === 'sidebar') await action('Preview draft');
    else { await action('Check draft'); await action('Open temporary preview'); }
    await until(() => evaluate('Boolean(window.heldResource)'), 'held Import generic-pane operation');
    if (entrance === 'sidebar') await click('[aria-label="Expand import workspace"]');
    await act(function () { window.paneRestore={panel:document.querySelector('#studio-workspace-panel-import'),input:document.querySelector('.studio-import textarea'),reader:document.querySelector('.sessions-workbench-center'),button:document.querySelector('.sessions-workbench-pane-toggle.navigator-action'),request:window.heldResource,sent:JSON.stringify(window.trace.sent)}; });
    record(`expanded Import generic button identifies its sidebar (${scenario})`, await callInPage(function (expectedWidth) { return (innerWidth===expectedWidth&&window.paneRestore.button.getAttribute('aria-label')==='Open Import Source sidebar'&&window.paneRestore.button.getAttribute('aria-controls')==='studio-workspace-panel-import'&&window.paneRestore.button.getAttribute('aria-expanded')==='false'); }, width));
    await click('.sessions-workbench-pane-toggle.navigator-action');
    record(`generic B-to-A restore preserves panel, visible draft, reader and button focus (${scenario})`, await active() === 'import' && await callInPage(function (expectedDraft) { return (window.paneRestore.panel===document.querySelector('#studio-workspace-panel-import')&&window.paneRestore.panel.dataset.sidebar==='true'&&window.paneRestore.input===document.querySelector('.studio-import textarea')&&window.paneRestore.input.value===expectedDraft&&!window.paneRestore.input.closest('[hidden],[inert]')&&window.paneRestore.reader===document.querySelector('.sessions-workbench-center')&&!window.paneRestore.reader.hidden&&document.activeElement===window.paneRestore.button&&window.paneRestore.button.getAttribute('aria-label')==='Close Import Source sidebar'&&window.paneRestore.button.getAttribute('aria-expanded')==='true'); }, draft));
    record(`generic B-to-A restore retains the pending operation and both pane preferences (${scenario})`, await callInPage(function (drawerPreference) { return (window.heldResource===window.paneRestore.request&&JSON.stringify(window.trace.sent)===window.paneRestore.sent&&window.__jsonlViewVscodeApi.getState().studioActiveDrawer===drawerPreference&&window.__jsonlViewVscodeApi.getState().studioWorkbenchDetailOpen===true); }, preference));
    await act(function () { window.holdResourceType=undefined;window.hostReply(window.heldResource); });
    await until(() => evaluate(`window.trace.sent.some(message=>message.payload?.type==='preview-open')`), 'restored Import operation opens its preview');
    record(`restored pending operation opens once using its exact preview receipt (${scenario})`, await evaluate(`window.trace.sent.filter(message=>message.payload?.action==='create-inline-preview').length===1&&window.trace.sent.filter(message=>message.payload?.type==='preview-open').length===1&&window.trace.sent.find(message=>message.payload?.type==='preview-open').payload.previewId===window.importPreviewId`));
    await click('.sessions-workbench-pane-toggle.navigator-action');
    record(`generic A close restores the prior workspace, visible tab focus and both pane preferences (${scenario})`, await active() === 'collections' && await survivorFocus('collections') && await callInPage(function (drawerPreference, leftOpen) { return (window.__jsonlViewVscodeApi.getState().studioActiveDrawer===drawerPreference&&window.__jsonlViewVscodeApi.getState().studioWorkbenchDetailOpen===true&&document.querySelector('.sessions-workbench').dataset.leftOpen===leftOpen&&window.paneRestore.panel.isConnected&&window.paneRestore.panel.hidden&&window.trace.errors.length===0&&(()=>{const e=document.activeElement,r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&e.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));})()); }, preference, String(savedLeft)));
  }

  if (!importOnly) {
  await boot('native',{...tabsSeed(['sessions','query','document'],'document'),query:'restored query draft'});
  record('restored inactive Query does not steal active Document',await active()==='document');
  await rail('Query Studio');
  record('restored inactive Query renders its retained editor on activation',await evaluate(`document.querySelector('#query-studio [aria-label="Search current records"]')?.value==='restored query draft'`));
  await boot('native',tabsSeed(['sessions','collections','previews','document'],'document'));
  await context('collections');await menu('Pin workspace');
  record('context action pins the inactive target and partitions the strip',(await opened())[0]==='collections'&&await active()==='document'&&JSON.stringify((await state()).pinned)==='["collections"]');
  record('pinned workspace has no close button',await evaluate(`!document.querySelector('[aria-label="Close Collections workspace"]')`));
  await reload();
  record('nonempty v1 restores pinned order and active workspace',JSON.stringify(await opened())==='["collections","sessions","previews","document"]'&&await active()==='document'&&JSON.stringify((await state()).pinned)==='["collections"]');
  await context('previews');await menu('Close other workspaces');
  record('close others uses its inactive context target and preserves pins',JSON.stringify(await opened())==='["collections","previews"]'&&await active()==='previews'&&await survivorFocus('previews'));
  await toolsMenu('Reopen closed workspace');
  record('reopen recovers removed active Document first and appends unpinned',JSON.stringify(await opened())==='["collections","previews","document"]'&&await active()==='document');
  await toolsMenu('Close all workspaces');
  record('close all preserves pinned workspace',JSON.stringify(await opened())==='["collections"]'&&await active()==='collections');
  await context('collections');await menu('Unpin workspace');await toolsMenu('Close all workspaces');
  record('unpin makes the final workspace closable into empty',(await opened()).length===0&&await active()===null&&await visibleFocus());

  await boot('native',tabsSeed(['sessions','collections','previews','document'],'document'));
  await click(tab('document'));await key('ArrowRight');
  record('arrow keys move focus without activating a workspace',await active()==='document'&&await evaluate(`document.activeElement.id==='studio-workspace-tab-sessions'`));
  await key('Enter');record('Enter activates the focused workspace',await active()==='sessions');
  await key('Delete');record('Delete closes current and focuses the visible right survivor',await active()==='collections'&&!(await opened()).includes('sessions')&&await survivorFocus('collections'));
  await key('F10','F10',8);record('Shift+F10 opens the real context menu',await evaluate(`Boolean(document.querySelector('[role="menu"]'))`));
  await key('Escape');record('Escape dismisses menu and restores tab focus',await evaluate(`!document.querySelector('[role="menu"]')&&document.activeElement.id==='studio-workspace-tab-collections'`));
  await context('collections');await menu('Move workspace right');
  record('menu reorders within unpinned partition',JSON.stringify(await opened())==='["previews","collections","document"]');
  await act(function () { const source=document.querySelector('#studio-workspace-tab-document');
    const target=document.querySelector('#studio-workspace-tab-previews'),rect=target.getBoundingClientRect();
    const transfer=new DataTransfer();source.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:transfer}));
    const over=new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:transfer});target.dispatchEvent(over);
    target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer,clientX:rect.left+1}));
    source.dispatchEvent(new DragEvent('dragend',{bubbles:true,dataTransfer:transfer}));window.internalDragAccepted=over.defaultPrevented; });
  record('internal typed DOM drag reorders the real tab strip',await evaluate('window.internalDragAccepted')&&JSON.stringify(await opened())==='["document","previews","collections"]');
  for(const kind of ['files','text']) {
    await act(function (hasFiles) { window.externalBefore=Array.from(document.querySelectorAll('.studio-workspace-tab')).map(e=>e.id).join(',');
      window.externalBubble={dragover:0,drop:0};window.externalListener=e=>window.externalBubble[e.type]++;
      window.addEventListener('dragover',window.externalListener);window.addEventListener('drop',window.externalListener);
      const transfer=new DataTransfer();if (hasFiles) { transfer.items.add(new File(['{"synthetic":1}\n'],'synthetic.jsonl',{type:'application/json'})); } else { transfer.setData('text/plain','{"synthetic":1}\n'); }
      const target=document.querySelector('.studio-workspace-tab');
      target.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:transfer}));
      target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
      window.removeEventListener('dragover',window.externalListener);window.removeEventListener('drop',window.externalListener); }, kind==='files');
    record('external '+kind+' drag/drop bubbles beyond tabs and never reorders existing tabs',await evaluate(`window.externalBubble.dragover===1&&window.externalBubble.drop===1&&window.externalBefore===Array.from(document.querySelectorAll('.studio-workspace-tab')).map(e=>e.id).filter(id=>window.externalBefore.split(',').includes(id)).join(',')`));
  }
  record('final real component scenarios have no script errors',await evaluate('window.trace.errors.length===0'));
  for(const mechanism of ['tab','header','escape']) for(const empty of [false,true]) {
    await boot('native',tabsSeed(empty?['query']:['collections','query','previews'],'query'));
    await until(()=>evaluate(`Boolean(document.querySelector('#query-studio [aria-label="Run query"]:not([disabled])'))`),'idle Query close '+mechanism);
    await click('#query-studio [aria-label="Search current records"]');
    if(mechanism!=='escape') {
      await input('#query-studio [aria-label="Search current records"]','bounded pending close');
      await act(function () { window.holdRows=true; });await click('#query-studio [aria-label="Run query"]');
      await until(()=>evaluate('window.heldRows.length===1'),'pending close '+mechanism);
    }
    await act(function () { window.queryCloseStart=window.trace.sent.length; });
    if(mechanism==='tab') await close('Query Studio');
    else if(mechanism==='header') await click('#query-studio [aria-label="Close Query Studio"]');
    else await key('Escape');
    record(mechanism+' Query close with Document absent positively focuses '+(empty?'visible rail or empty CTA':'visible Previews successor'),
      !(await opened()).includes('document')&&!(await opened()).includes('query')
        &&(empty?await active()===null&&await visibleFocus()&&await evaluate(`document.activeElement.matches('.studio-rail-action')||Boolean(document.activeElement.closest('[aria-label="No open workspaces"]'))`)
          :await active()==='previews'&&await survivorFocus('previews')));
    record(mechanism+' presentation close emits no CANCEL',await evaluate(`!window.trace.sent.slice(window.queryCloseStart).some(r=>r.type==='CANCEL')`));
    if(mechanism!=='escape') {
      await act(function () { window.holdRows=false;window.rowsReply(window.heldRows[0]); });
      record(mechanism+' late completion preserves closed Query and successor focus',!(await opened()).includes('query')
        &&(empty?await active()===null&&await visibleFocus():await active()==='previews'&&await survivorFocus('previews')));
    }
    record(mechanism+' Query close scenario has no script errors',await evaluate('window.trace.errors.length===0'));
  }
  for(const mode of ['native','workbench']) {
    await client.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
    const routes=mode==='native'?['sessions','collections','previews','document']:['sessions','collections','previews','import'];
    await boot(mode,{...tabsSeed(routes,mode==='native'?'document':'sessions'),studioActiveDrawer:'sessions',studioLeftPaneWidth:340,studioWorkbenchDetailOpen:false});
    await until(()=>evaluate(`document.querySelector('.studio-session-tree [title="Open session in JsonlView"]')?.textContent==='Bounded session 0'`),mode+' initial catalog');
    await clickByLabel('.studio-tree-paging button','Next page');
    await until(()=>evaluate(`document.querySelector('.studio-session-tree [title="Open session in JsonlView"]')?.textContent==='Bounded session 200'`),mode+' second catalog page');
    await click('[data-session-tree-item="provider:claude"] .studio-tree-provider-heading');
    await act(function () { const viewport=document.querySelector('[data-session-tree-viewport]');viewport.scrollTop=350; });
    record(mode+' left continuity fixture has a real second page and nonzero scroll',await evaluate(`document.querySelector('[data-session-tree-viewport]').scrollTop>100`));
    await act(function () { const pane=document.querySelector('#sessions-workbench-left')??document.querySelector('#studio-drawer');
      window.leftBaseline={tree:document.querySelector('.studio-session-tree'),viewport:document.querySelector('[data-session-tree-viewport]'),
        scroll:document.querySelector('[data-session-tree-viewport]').scrollTop,width:pane.getBoundingClientRect().width}; });
    await preserveLeft(mode,'baseline');
    await rail('Collections');await preserveLeft(mode,'right workspace activation');
    await resourceGeometry(mode,'wide Collections beside left tree');
    await close('Collections');await preserveLeft(mode,'active workspace close and fallback');
    await rail('Collections');await context('previews');await menu('Close other workspaces');await preserveLeft(mode,'close others with inactive context target');
    await rail('Collections');await toolsMenu('Close all workspaces');await preserveLeft(mode,'close all into empty');
    await reload();
    await until(()=>evaluate(`Boolean(document.querySelector('.studio-session-tree'))`),mode+' restored left tree');
    const restored=await leftSnapshot();
    record(mode+' reload restores the explicit open left preference and width independently of empty tabs',
      restored.visible&&restored.leftPreference==='sessions'&&restored.preferred===340&&await active()===null);
    await click(mode==='native'?'[aria-label="Close studio drawer"]':'[aria-label="Close Agent Sessions pane"]');
    record(mode+' explicit left close persists its own preference',await evaluate(`window.__jsonlViewVscodeApi.getState().studioActiveDrawer==='none'`));
    await reload();
    record(mode+' reload restores the explicit closed left preference',!(await leftSnapshot()).visible&&await evaluate(`window.__jsonlViewVscodeApi.getState().studioActiveDrawer==='none'`));
    await rail('Collections');
    record(mode+' right activation preserves an explicitly closed left pane',!(await leftSnapshot()).visible&&await evaluate(`window.__jsonlViewVscodeApi.getState().studioActiveDrawer==='none'`));
    await resourceGeometry(mode,'wide Collections with left explicitly closed');
    record(mode+' left continuity scenarios have no script errors',await evaluate('window.trace.errors.length===0'));
  }
  for(const mode of ['native','workbench']) {
    const routes=mode==='native'?['sessions','collections','previews','history','import','query','mcp','diagnostics','document']:['sessions','collections','previews','import'];
    await boot(mode,{...tabsSeed(routes,'sessions'),studioActiveDrawer:'sessions'});
    await client.send('Emulation.setDeviceMetricsOverride',{width:360,height:900,deviceScaleFactor:1,mobile:false});await paint();
    const position=await point('.studio-workspace-tab-list');
    await client.send('Input.dispatchMouseEvent',{type:'mouseWheel',...position,deltaX:2500,deltaY:0});
    await until(()=>evaluate(`(()=>{const list=document.querySelector('.studio-workspace-tab-list'),tab=document.querySelector('#studio-workspace-tab-sessions');
      return list.scrollLeft>0&&tab.getBoundingClientRect().right<=list.getBoundingClientRect().left;})()`),mode+' active tab offscreen after wheel');
    const before=await state();
    await click('[aria-label="List open workspaces"]');
    record(mode+' overflow identifies its actual current item',await evaluate(`document.querySelector('[role="menuitem"][aria-current="page"]')?.textContent.endsWith('Agent Sessions')`));
    await menu('Agent Sessions');
    record(mode+' overflow selection reveals the same active tab after real horizontal wheel',await evaluate(`(()=>{
      const list=document.querySelector('.studio-workspace-tab-list').getBoundingClientRect(),tab=document.querySelector('#studio-workspace-tab-sessions').getBoundingClientRect();
      return tab.left>=list.left-1&&tab.right<=list.right+1&&document.activeElement.id==='studio-workspace-tab-sessions';})()`));
    assert.deepEqual(await state(),before);
    record(mode+' same-active overflow reveal changes no persisted tab state',await active()==='sessions');
  }
  for(const route of ['collections','previews',null]) {
    await client.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
    await boot('workbench',{...tabsSeed(['sessions','collections','previews','import'],'sessions'),studioActiveDrawer:'sessions',studioLeftPaneWidth:340,studioWorkbenchDetailOpen:false});
    await click('.sessions-workbench > .studio-workspace-tabs .detail-layout-action');
    record('narrow '+route+' fixture explicitly opens Detail last with both wide panes visible',await evaluate(`!document.querySelector('#sessions-workbench-left').hidden&&!document.querySelector('#sessions-workbench-detail').hidden`));
    await act(function () { window.narrowTree=document.querySelector('.studio-session-tree'); });
    if(route===null) await toolsMenu('Close all workspaces');else await rail(route==='collections'?'Collections':'Previews');
    await client.send('Emulation.setDeviceMetricsOverride',{width:640,height:900,deviceScaleFactor:1,mobile:false});await paint();
    record('hidden Detail does not close LEFT when '+route+' shrinks below 760',await evaluate(`(()=>{
      const left=document.querySelector('#sessions-workbench-left'),right=document.querySelector('#sessions-workbench-detail');
      const saved=window.__jsonlViewVscodeApi.getState();return !left.hidden&&!left.inert&&left.getBoundingClientRect().width>0
        &&right.hidden&&right.inert&&document.querySelector('.studio-session-tree')===window.narrowTree
        &&saved.studioActiveDrawer==='sessions'&&saved.studioLeftPaneWidth===340&&saved.studioWorkbenchDetailOpen===true;})()`));
    await resourceGeometry('workbench','narrow '+route+' keeps the intentional left overlay on top',true);
    await click('[aria-label="Close Agent Sessions pane"]');
    await resourceGeometry('workbench','narrow '+route+' after explicit left close');
    record('narrow hidden Detail scenario has no script errors for '+route,await evaluate('window.trace.errors.length===0'));
  }
  for(const mode of ['native','workbench']) for(const action of ['collections-list','collection-mutate']) {
    await client.send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
    await boot(mode,{...tabsSeed(mode==='native'?['sessions','collections','document']:['sessions','collections'],'sessions'),studioActiveDrawer:'sessions',studioWorkbenchDetailOpen:false});
    await until(()=>evaluate(`document.querySelector('.studio-session-tree [title="Open session in JsonlView"]')?.textContent==='Bounded session 0'`),mode+' resource catalog');
    await rail('Collections');
    await until(()=>evaluate(`Boolean(document.querySelector('#studio-workspace-panel-collections .studio-resource-open:not([disabled])'))`),mode+' initial collection');
    if(action==='collection-mutate') {
      await click('#studio-workspace-panel-collections .studio-resource-open');
      await until(()=>evaluate(`Boolean(document.querySelector('#studio-workspace-panel-collections [aria-label="Rename collection"]:not([disabled])'))`),mode+' selected collection');
      await input('#studio-workspace-panel-collections [aria-label="Rename collection"]','Renamed bounded collection');
    }
    await act(function (actionType) { window.holdResourceType=actionType;window.heldResource=undefined;window.resourceStart=window.trace.sent.length; }, action);
    if(action==='collections-list') await click('#studio-workspace-panel-collections .studio-resource-open');
    else await clickByLabel('#studio-workspace-panel-collections button','Rename');
    await until(()=>callInPage(function (actionType) { return (window.heldResource?.payload.type===actionType); }, action),mode+' held '+action);
    await click(mode==='native'?'[aria-label="Close studio drawer"]':'.sessions-workbench > .studio-workspace-tabs .navigator-action');
    if(mode==='native') {await rail('Agent Sessions');await rail('Collections');}
    else await click('.sessions-workbench > .studio-workspace-tabs .navigator-action');
    record(mode+' LEFT toggles preserve the original held '+action+' without cancel or reissue',await evaluate(`window.trace.sent.slice(window.resourceStart).filter(r=>r.payload?.type===window.holdResourceType).length===1
      &&!window.trace.sent.slice(window.resourceStart).some(r=>r.type==='CANCEL'&&r.payload?.targetRequestId===window.heldResource.requestId)`));
    await act(function (isMutation) { window.holdResourceType=undefined;if (isMutation) window.collectionName='Renamed bounded collection';window.hostReply(window.heldResource); }, action==='collection-mutate');
    await until(()=>evaluate(`Boolean(document.querySelector('#studio-workspace-panel-collections [aria-label="Rename collection"]:not([disabled])'))`),mode+' original resource reply accepted');
    record(mode+' original '+action+' reply clears busy and shows current collection',await callInPage(function (expectedName) { return (document.querySelector('#studio-workspace-panel-collections h3')?.textContent===expectedName); }, action==='collection-mutate'?'Renamed bounded collection':'Bounded collection'));
    if(action==='collection-mutate') record(mode+' mutation is not replayed by completion refresh',await evaluate(`window.trace.sent.slice(window.resourceStart).filter(r=>r.payload?.type==='collection-mutate').length===1`));
    record(mode+' resource LEFT toggle scenario has no script errors for '+action,await evaluate('window.trace.errors.length===0'));
  }
  }
  record('all compiled product and driver inputs remain byte-identical',(await Promise.all(sourceManifest.map(async input=>sha256(await readFile(join(product,input.path)))===input.sha256))).every(Boolean));
  const receipt={productRevision:git('rev-parse','HEAD'),sourceManifest:'source-manifest.json',sourceManifestSha256:sha256(manifestText),
    driverSha256:sha256(await readFile(join(product,ownPath))),executionIdentity:identity,browser:await client.send('Browser.getVersion'),
    checks,leftEvidence,selection:importOnly?'import':'all',pass:checks.every(check=>check.pass),scope:'Real App + SessionsWorkbenchApp in headless Chromium with bounded synthetic Host. Pointer/key/wheel interactions use CDP; drag events and input values are injected DOM events. No component mocks, native GUI, installed Host or final integration acceptance.'};
  await writeFile(join(output,'receipt.json'),JSON.stringify(receipt,null,2)+'\n');
  console.log(JSON.stringify({pass:receipt.pass,checks:checks.length,sourceManifestSha256:receipt.sourceManifestSha256,output}));
} catch(error) {
  let dom;
  try {dom=await evaluate(`({tabs:Array.from(document.querySelectorAll('.studio-workspace-tab')).map(e=>({id:e.id,selected:e.getAttribute('aria-selected')})),focus:document.activeElement?.outerHTML?.slice(0,500),state:window.__jsonlViewVscodeApi?.getState(),errors:window.trace?.errors,sent:window.trace?.sent.map(r=>({type:r.type,requestId:r.requestId,payloadType:r.payload?.type})),held:window.heldRows?.length})`);} catch {}
  await writeFile(join(output,'failure.json'),JSON.stringify({error:String(error),stack:error.stack,checks,dom},null,2)+'\n');
  throw error;
} finally {
  client?.close();
  if(browser.exitCode===null) {const closed=new Promise(done=>browser.once('close',done));browser.kill();await Promise.race([closed,new Promise(done=>setTimeout(done,3000))]);}
  if(dirname(resolve(profile))!==resolve(tmpdir())||!relative(tmpdir(),profile).startsWith('jsonlview-workspace-tabs-')) throw new Error('Refusing unexpected profile cleanup target');
  await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
