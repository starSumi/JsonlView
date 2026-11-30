// Explicit headless Chromium; synthetic App/Inspector integration, no VS Code installation.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { CdpClient } from '../../scripts/cdp-measurement-lifecycle.mjs';
import { assertOutsideTree } from '../../scripts/path-boundary.mjs';
import { createExecutionIdentity, createExecutionIdentityPlugin } from '../../scripts/execution-identity.mjs';

const product = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const browserPath = process.argv[2];
if (!browserPath || !process.argv[3]) throw new Error('Supply Chromium and an output directory outside the product.');
const output = resolve(process.argv[3]);
await assertOutsideTree(product, output, 'Studio Inspector evidence');
await mkdir(output, { recursive: true });
const identity = await createExecutionIdentity({ rootDirectory: product, buildMode: 'test' });
const path = relative => JSON.stringify(join(product, relative).replaceAll('\\', '/'));
const built = await build({ stdin: { resolveDir: product, loader: 'tsx', contents: `
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {App} from ${path('src/webview/App.tsx')};
  import {SessionsWorkbenchLayout} from ${path('src/webview/features/app-shell/SessionsWorkbenchLayout.tsx')};
  import {useStudioInspector} from ${path('src/webview/features/app-shell/use-studio-inspector.ts')};
  import ${path('src/webview/styles.css')};
  import ${path('src/webview/sessions-workbench.css')};
  window.receipt={requests:[],errors:[]};
  window.addEventListener('error',e=>window.receipt.errors.push(e.message));
  const source={uri:'file:///synthetic-a.jsonl',documentId:'doc',generation:'g1',pageSize:20};
  const attached={generation:'a'.repeat(32),attachmentId:'00000000-0000-4000-8000-000000000001',navigationRevision:1,source};
  const summary=source=>({snapshot:{...source,scheme:'file',sizeBytes:'9000',mtimeMs:1,prefixFingerprint:'synthetic',observedAt:'2026-11-19T00:00:00Z'},
    profileId:'generic',profileSuggestions:[],indexedBytes:'9000',indexedRecords:'80',indexingComplete:true,validRecords:'80',problemRecords:'0'});
  const ref=(source,ordinal)=>({generation:source.generation,ordinal:String(ordinal),byteStart:String(ordinal*100),byteEndExclusive:String(ordinal*100+99),contentByteLength:'99',delimiterByteLength:1,parseState:'valid'});
  const detail=request=>({ref:request.payload.ref,rawPreview:'{"synthetic":true}',rawComplete:true,
    value:{nested:{proof:'retained'},...Object.fromEntries(Array.from({length:80},(_,i)=>['field'+i,'synthetic value '+i]))},problems:[]});
  const reply=(request,type,payload)=>window.dispatchEvent(new MessageEvent('message',{data:{protocolVersion:1,direction:'host-to-webview',
    delivery:'reply',type,documentId:request.documentId,generation:request.generation,requestId:request.requestId,payload}}));
  const runtimeFor=source=>({session:{documentId:source.documentId,generation:source.generation},startupId:'',pageSize:20,
    api:{getState:()=>undefined,setState:()=>{},postMessage:request=>{
      window.receipt.requests.push(request);
      queueMicrotask(()=>{
        if(request.type==='READY')reply(request,'OPENED',summary(source));
        if(request.type==='GET_ROWS')reply(request,'ROWS',{columns:[],rows:Array.from({length:20},(_,i)=>({ref:ref(source,i),genericSummary:'row '+i,cells:[]})),
          anchorOrdinal:'0',hasBefore:false,hasAfter:true,indexedRecords:'80',totalRecords:'80'});
        if(request.type==='GET_DETAIL') {if(window.holdDetail)window.heldDetail=request;else reply(request,'DETAIL',detail(request));}
      });
    }},subscribe:listener=>{window.addEventListener('message',listener);return()=>window.removeEventListener('message',listener);}});
  function Fixture(){
    const [reader,setReader]=React.useState(attached), address=React.useRef(reader);address.current=reader;
    const [left,setLeft]=React.useState(true),[open,setOpen]=React.useState(false),[route,setRoute]=React.useState('sessions');
    const inspector=useStudioInspector(reader,address,open,setOpen,route==='sessions');
    const runtime=React.useMemo(()=>reader?runtimeFor(reader.source):undefined,[reader]);
    window.fixture={retire:()=>setReader(undefined),show:()=>{inspector.presentation.openRecord();},
      replace:()=>setReader({...attached,attachmentId:'00000000-0000-4000-8000-000000000002',navigationRevision:2,
        source:{...source,uri:'file:///synthetic-b.jsonl',documentId:'doc-b',generation:'g2'}}),
      release:()=>{if(window.heldDetail)reply(window.heldDetail,'DETAIL',detail(window.heldDetail));}};
    return <SessionsWorkbenchLayout leftOpen={left} rightOpen={open} onToggleLeft={()=>setLeft(v=>!v)} onToggleRight={inspector.toggle}
      inspector={inspector} hasReader={Boolean(reader)} readerSource={reader?.source.uri} workspaceRoute={route} onWorkspaceRoute={setRoute}
      workspaceTabState={{opened:['sessions','collections'],closed:[],pinned:[],active:route}} onWorkspaceTabAction={()=>setRoute(null)}
      sessions={<div data-synthetic-tree>{Array.from({length:80},(_,i)=><div key={i} style={{height:25}}>Synthetic catalog {i}</div>)}</div>}
      center={reader?<section className="studio-attached-reader" key={reader.attachmentId} data-attachment-id={reader.attachmentId}>
        <App readerRuntime={runtime} studioInspector={inspector.presentation}/></section>:<div>Reader unavailable</div>}
      detail={<div><p>Selected catalog B</p>{Array.from({length:80},(_,i)=><p key={i}>Session fact {i}</p>)}</div>} />;
  }
  createRoot(document.getElementById('root')).render(<Fixture/>);
` }, bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', metafile: true,
  tsconfig: join(product, 'tsconfig.json'), outfile: join(output, 'fixture.js'), plugins: [createExecutionIdentityPlugin({ identity })] });
const manifest = await Promise.all(Object.keys(built.metafile.inputs).filter(name => name.startsWith('src/')).map(async name => ({ path: name,
  sha256: createHash('sha256').update(await readFile(resolve(product, name))).digest('hex') })));
await writeFile(join(output, 'source-manifest.json'), JSON.stringify(manifest, null, 2));
await writeFile(join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><style>html,body,#root{height:100%;margin:0}body{--vscode-editor-background:#181818;--vscode-editor-foreground:#ddd;--vscode-panel-border:#444;--vscode-sideBar-background:#202020;--vscode-button-background:#1675bb;--vscode-button-foreground:white}</style></head><body data-document-id="doc" data-generation="g1"><div id="root"></div><script src="fixture.js"></script></body></html>');
const profile = await mkdtemp(join(tmpdir(), 'jsonlview-studio-inspector-'));
const browser = spawn(browserPath, ['--headless=new','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',
  '--remote-debugging-address=127.0.0.1',`--user-data-dir=${profile}`,'about:blank'], { windowsHide: true, stdio: 'ignore' });
let client;
const checks = [];
const pause = () => new Promise(done => setTimeout(done, 25));
const until = async read => { const end=performance.now()+10_000; while(performance.now()<end){if(await read())return;await pause();}throw new Error('Browser state timeout'); };
const evaluate = async expression => { const result=await client.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description??result.exceptionDetails.text);return result.result.value; };
const paint = () => evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
const click = async selector => { const point=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Missing target');const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await client.send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
  await client.send('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});await paint(); };
const check = async (name, expression) => { assert.ok(await evaluate(`Boolean(${expression})`),name);checks.push(name); };
try {
  let port;
  await until(async()=>{try{port=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];return Boolean(port);}catch{return false;}});
  const targets=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  client=new CdpClient(targets.find(target=>target.type==='page').webSocketDebuggerUrl);await client.open();
  await client.send('Emulation.setDeviceMetricsOverride',{width:1600,height:800,deviceScaleFactor:1,mobile:false});
  await client.send('Page.navigate',{url:pathToFileURL(join(output,'index.html')).href});
  await until(()=>evaluate('document.querySelectorAll("[role=row][data-row-ordinal]").length>0'));
  await click('[role=row][data-row-ordinal="0"]');
  await until(()=>evaluate(`Boolean(document.querySelector('.tree-toggle[aria-label="Expand nested"]'))`));
  await click('.tree-toggle[aria-label="Expand nested"]');
  await check('single flat Inspector and no embedded layout toggles', 'document.querySelectorAll("#sessions-workbench-detail").length===1&&document.querySelectorAll(".detail-tabs").length===1&&document.querySelectorAll(".detail-tabs [role=tab]").length===6&&document.querySelectorAll(".workspace-header .layout-glyph").length===0');
  const point=await evaluate('(()=>{const r=document.querySelector(".detail-content").getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()');
  await client.send('Input.dispatchMouseEvent',{type:'mouseWheel',...point,deltaY:450,deltaX:0});await paint();
  await until(()=>evaluate('document.querySelector(".detail-content").scrollTop>0'));
  await evaluate('window.retainedTree=document.querySelector(".json-tree");window.retainedContent=document.querySelector(".detail-content");window.retainedScroll=window.retainedContent.scrollTop;window.originalRows=window.receipt.requests.filter(r=>r.type==="GET_ROWS").length');
  await click('#record-detail-views-tab-session');
  await click('#record-detail-views-tab-tree');
  await check('mode switch retains actual tree, expanded nested field and nonzero scroll', `window.retainedTree===document.querySelector('.json-tree')&&document.querySelector('.tree-toggle[aria-label="Collapse nested"]')&&document.querySelector('.detail-content').scrollTop===window.retainedScroll&&window.retainedScroll>0`);
  await click('.sessions-workbench-inspector-heading [aria-label="Close Inspector"]');
  await click('[data-studio-inspector-toggle]');
  await check('close and reopen retain same tree DOM and nonzero detail viewport', `window.retainedContent===document.querySelector('.detail-content')&&window.retainedTree===document.querySelector('.json-tree')&&document.querySelector('.detail-content').scrollTop===window.retainedScroll&&document.querySelector('.tree-toggle[aria-label="Collapse nested"]')`);
  await click('#record-detail-views-tab-session');
  await click('.sessions-workbench-inspector-heading [aria-label="Close Inspector"]');
  await click('[data-studio-inspector-toggle]');
  await click('#record-detail-views-tab-raw');
  await check('record reactivation after Session info close restores navigation', `!document.querySelector('[aria-label="Next row detail"]').disabled&&document.querySelector('#record-detail-views-tab-raw').getAttribute('aria-selected')==='true'`);
  await check('presentation does not replay source or query', 'window.receipt.requests.filter(r=>r.type==="GET_ROWS").length===window.originalRows');
  await evaluate('window.recordPointerEvents=[];window.recordPointerListener=e=>{window.recordPointerEvents.push({type:e.type,trusted:e.isTrusted,ordinal:e.target.closest?.("[data-row-ordinal]")?.dataset.rowOrdinal??null});};["pointerdown","pointerup","click"].forEach(type=>document.addEventListener(type,window.recordPointerListener,{capture:true,passive:true}));window.rowActivationStart=window.receipt.requests.length');
  await click('.studio-attached-reader [data-row-ordinal="1"] [role="gridcell"] .cell-text');
  await until(()=>evaluate('document.querySelector("#record-detail .detail-title")?.textContent==="Record #1"'));
  await check('one trusted cell descendant click replaces A detail exactly once while Inspector stays open', '(()=>{const sent=window.receipt.requests.slice(window.rowActivationStart),details=sent.filter(r=>r.type==="GET_DETAIL");return !document.querySelector("#sessions-workbench-detail").hidden&&details.length===1&&details[0].documentId==="doc"&&details[0].generation==="g1"&&details[0].payload.ref.generation==="g1"&&details[0].payload.ref.ordinal==="1"&&!sent.some(r=>r.type==="GET_ROWS")&&window.recordPointerEvents.length===3&&window.recordPointerEvents.every(e=>e.trusted&&e.ordinal==="1");})()');
  await evaluate('window.fixture.replace()');await paint();
  await until(()=>evaluate('document.querySelector(".studio-attached-reader [data-row-generation=g2]")&&document.querySelector(".studio-attached-reader [role=grid]")?.getAttribute("aria-busy")==="false"'));
  await evaluate('window.rowActivationStart=window.receipt.requests.length;window.recordPointerEvents=[]');
  await click('.studio-attached-reader [data-row-ordinal="0"] [role="gridcell"]');
  await until(()=>evaluate('document.querySelector("#record-detail .detail-title")?.textContent==="Record #0"'));
  await check('one trusted B click survives open Inspector replacement and reads only its exact current record', '(()=>{const sent=window.receipt.requests.slice(window.rowActivationStart),details=sent.filter(r=>r.type==="GET_DETAIL");return !document.querySelector("#sessions-workbench-detail").hidden&&details.length===1&&details[0].documentId==="doc-b"&&details[0].generation==="g2"&&details[0].payload.ref.generation==="g2"&&details[0].payload.ref.ordinal==="0"&&!sent.some(r=>r.type==="GET_ROWS")&&window.recordPointerEvents.length===3&&window.recordPointerEvents.every(e=>e.trusted&&e.ordinal==="0");})()');
  await evaluate('["pointerdown","pointerup","click"].forEach(type=>document.removeEventListener(type,window.recordPointerListener,true))');
  await evaluate('window.fixture.retire()');await paint();
  await check('retirement shows Session info with disabled record views and no stale rows', 'document.querySelectorAll(".detail-tabs button:disabled").length===5&&!document.querySelector("#record-detail")&&!document.querySelector("#record-detail-views-panel-session").hidden');
  await check('synthetic integration has no script errors', 'window.receipt.errors.length===0');
  const revision=execFileSync('git',['rev-parse','HEAD'],{cwd:product,encoding:'utf8',windowsHide:true}).trim();
  const dirty=execFileSync('git',['status','--porcelain=v1'],{cwd:product,encoding:'utf8',windowsHide:true}).trim().length>0;
  await writeFile(join(output,'result.json'),JSON.stringify({revision,dirty,evidence:'headless synthetic DOM; not installed Host',checks},null,2));
  console.log(JSON.stringify({ok:true,checks:checks.length,output},null,2));
} catch(error) {
  if(client)await writeFile(join(output,'failure.json'),JSON.stringify(await evaluate('({errors:window.receipt?.errors,body:document.body.innerHTML.slice(0,16000)})').catch(()=>({})),null,2));
  throw error;
} finally {
  if(client){await client.send('Browser.close').catch(()=>{});client.close();}
  if(browser.exitCode===null)await Promise.race([new Promise(done=>browser.once('exit',done)),new Promise(done=>setTimeout(done,3000))]);
  if(browser.exitCode===null)browser.kill();
  if(!resolve(profile).startsWith(`${resolve(tmpdir())}${sep}jsonlview-studio-inspector-`))throw Error('Unexpected owned browser path');
  await rm(profile,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
}
