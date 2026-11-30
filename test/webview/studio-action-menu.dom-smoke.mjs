// Real DOM regression, synthetic events/Host callbacks; no native VS Code GUI.
// node test/webview/studio-action-menu.dom-smoke.mjs <chromium> <fresh-external-output>
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {CdpClient} from '../../scripts/cdp-measurement-lifecycle.mjs';
import {assertOutsideTree} from '../../scripts/path-boundary.mjs';

const product=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const [browserPath,outputArg]=process.argv.slice(2);
if(!browserPath||!outputArg)throw new Error('Supply Chromium and a fresh output outside the product.');
const output=resolve(outputArg);await assertOutsideTree(product,output,'Action menu DOM evidence');
await mkdir(dirname(output),{recursive:true});await mkdir(output);
const sha=b=>createHash('sha256').update(b).digest('hex');
const git=(...args)=>execFileSync('git',args,{cwd:product,encoding:'utf8',windowsHide:true}).trim();
const sourceBefore={revision:git('rev-parse','HEAD'),status:git('status','--porcelain=v1')};
const component=JSON.stringify(join(product,'src/webview/features/app-shell/StudioSessionsDrawer.tsx').replaceAll('\\','/'));
const compiled=await build({absWorkingDir:product,tsconfig:join(product,'tsconfig.json'),stdin:{resolveDir:product,loader:'tsx',contents:`
import React from 'react';import {createRoot} from 'react-dom/client';
import {StudioSessionsDrawer} from ${component};
window.menuCalls=[];window.menuListeners=new Map();
const add=document.addEventListener.bind(document),remove=document.removeEventListener.bind(document);
const tracked=(type,capture)=>['pointerdown','focusin','keydown'].includes(type)&&(capture===true||capture?.capture===true);
document.addEventListener=(type,listener,options)=>{if(tracked(type,options)){const set=window.menuListeners.get(type)??new Set();set.add(listener);window.menuListeners.set(type,set);}return add(type,listener,options);};
document.removeEventListener=(type,listener,options)=>{if(tracked(type,options))window.menuListeners.get(type)?.delete(listener);return remove(type,listener,options);};
const source={sourceId:'menu-source',provider:'codex',label:'Synthetic source',generation:'g1',reference:{providerId:'codex',sourceId:'menu-source',nativeId:'@source',referenceKind:'source'},status:'cached',count:1,hasMore:false};
const row={sourceId:'menu-source',providerId:'codex',nativeId:'menu-session',generation:'g1',label:'Synthetic session',kind:'session',hasChildren:false};
const root=createRoot(document.querySelector('#root'));window.menuRoot=root;
root.render(<StudioSessionsDrawer scope={{provider:'all',sort:'activity'}} sources={[source]} rows={[row]} enabled busy={false} hasNext={false} hasPrevious={false} nested={false} onScope={()=>{}} onAction={action=>window.menuCalls.push(action)} onNext={()=>{}} onPrevious={()=>{}} onChildren={()=>{}} onRoot={()=>{}}/>);
`},bundle:true,platform:'browser',format:'iife',write:false,metafile:true,define:{'process.env.NODE_ENV':'"test"'}});
await writeFile(join(output,'fixture.js'),compiled.outputFiles[0].contents);
await writeFile(join(output,'index.html'),'<!doctype html><meta charset="utf-8"><div id="root"></div><main id="blank" tabindex="0">Blank reader <button id="outside">Outside target</button></main><script src="fixture.js"></script>');
const inputs=[];for(const name of Object.keys(compiled.metafile.inputs).sort()){const bytes=await readFile(resolve(product,name));inputs.push({path:name,bytes:bytes.length,sha256:sha(bytes)});}
await writeFile(join(output,'input-manifest.json'),JSON.stringify({source:sourceBefore,inputs},null,2)+'\n');
const profile=join(output,'owned-profile');await mkdir(profile);
const delay=ms=>new Promise(done=>setTimeout(done,ms));
let browser,browserClient,client,fatal,result;
const bounded=async promise=>{let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('CDP timeout')),12000);})]);}finally{clearTimeout(timer);}};
const evaluate=async expression=>{const r=await bounded(client.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true}));assert.ok(!r.exceptionDetails,r.result?.description);return r.result.value;};
async function until(read){const end=Date.now()+10000;do{const r=await read();if(r)return r;await delay(30);}while(Date.now()<end);throw new Error('Timed out fixture readiness');}
try{
  browser=spawn(browserPath,['--headless=new','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-extensions','about:blank'],{windowsHide:true,stdio:'ignore'});
  const endpoint=await until(async()=>{try{return(await readFile(join(profile,'DevToolsActivePort'),'utf8')).trim().split(/\r?\n/u);}catch(e){if(e.code==='ENOENT')return null;throw e;}});
  const origin='http://127.0.0.1:'+endpoint[0],version=await(await fetch(origin+'/json/version')).json();
  browserClient=new CdpClient(version.webSocketDebuggerUrl);await bounded(browserClient.open());
  const target=await bounded(browserClient.send('Target.createTarget',{url:'about:blank'}));
  const targets=await(await fetch(origin+'/json/list')).json();client=new CdpClient(targets.find(t=>t.id===target.targetId).webSocketDebuggerUrl);await bounded(client.open());
  await bounded(client.send('Page.enable'));await bounded(client.send('Runtime.enable'));
  await bounded(client.send('Page.navigate',{url:pathToFileURL(join(output,'index.html')).href}));
  await until(()=>evaluate('Boolean(document.querySelector(".studio-tree-session"))'));
  result=await evaluate(`(async()=>{
    const checks=[];window.menuChecks=checks;const record=(name,pass)=>{checks.push({name,pass});if(!pass)throw new Error(name);};
    const settle=()=>new Promise(done=>setTimeout(done,30));await settle();
    const outside=document.querySelector('#outside'),blank=document.querySelector('#blank');let parentEscapes=0;
    const parentKey=event=>{if(event.key==='Escape'&&!event.defaultPrevented)parentEscapes++;};window.addEventListener('keydown',parentKey);
    const key=(target,value,flags={})=>{const e=new KeyboardEvent('keydown',{key:value,bubbles:true,cancelable:true,...flags});target.dispatchEvent(e);return e;};
    const pointer=target=>target.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true}));
    const context=async item=>{item.querySelector('button').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2}));await settle();return item.querySelector('.studio-action-menu');};
    for(const kind of ['source','session']){
      const item=document.querySelector('.studio-tree-'+kind);const menu=await context(item);
      record(kind+' right-click routes to its real inline menu',menu.open&&menu.contains(document.activeElement));
      const stop=event=>event.stopPropagation();outside.addEventListener('pointerdown',stop);
      pointer(outside);outside.focus();await settle();
      record(kind+' capture dismisses outside pointer despite stopped bubbling and preserves outside focus',!menu.open&&document.activeElement===outside);
      outside.removeEventListener('pointerdown',stop);
      await context(item);blank.focus();await settle();record(kind+' outside focus closes without stealing reader focus',!menu.open&&document.activeElement===blank);
      await context(item);const before=parentEscapes;const escape=key(document.activeElement,'Escape');await settle();
      record(kind+' Escape closes before parent pane and returns original tree row',!menu.open&&document.activeElement===item&&escape.defaultPrevented&&parentEscapes===before);
      item.focus();key(item,'F10',{shiftKey:true});await settle();record(kind+' Shift+F10 opens the same native menu',menu.open&&menu.contains(document.activeElement));
      const action=[...menu.querySelectorAll('button')].find(b=>b.textContent==='Copy path'||b.textContent==='Copy source path');
      const count=window.menuCalls.length;pointer(action);record(kind+' inside pointer does not dismiss before action',menu.open);action.click();await settle();
      const payload=window.menuCalls[count];record(kind+' inside action dispatches the original copy-path payload exactly once',window.menuCalls.length===count+1&&payload.type===kind+'-action'&&payload.action==='copy-path'&&payload.selected.sourceId==='menu-source'&&payload.selected.generation==='g1'&&(kind==='source'||payload.selected.nativeId==='menu-session'));
      action.addEventListener('keydown',stop);const stopped=key(action,'Escape');await settle();action.removeEventListener('keydown',stop);
      record(kind+' capture Escape survives child stopPropagation',!menu.open&&document.activeElement===item&&stopped.defaultPrevented);
      await context(item);key(document.activeElement,'Escape',{isComposing:true});record(kind+' composing Escape leaves menu open',menu.open);key(document.activeElement,'Escape');await settle();
    }
    const source=document.querySelector('.studio-tree-source'),session=document.querySelector('.studio-tree-session');
    await context(source);await context(session);record('opening another row menu closes the prior sibling',document.querySelectorAll('.studio-action-menu[open]').length===1&&session.querySelector('details').open);
    key(document.activeElement,'Escape');await settle();
    for(const label of ['Add source','Connect source…']){
      const menu=[...document.querySelectorAll('.studio-action-menu')].find(d=>d.querySelector('summary').textContent===label);menu.querySelector('summary').click();await settle();
      key(document.activeElement,'Escape');await settle();record(label+' Escape returns its summary',!menu.open&&document.activeElement===menu.querySelector('summary'));
    }
    await context(session);window.menuRoot.unmount();await settle();outside.focus();
    record('unmount removes all shared document capture listeners',[...window.menuListeners.values()].every(set=>set.size===0));
    const after=key(outside,'Escape');record('unmounted menu cannot consume Escape or restore stale focus',!after.defaultPrevented&&document.activeElement===outside);
    window.removeEventListener('keydown',parentKey);return{checks,actions:window.menuCalls.length,allPassed:checks.every(c=>c.pass)};
  })()`);
  assert.equal(result.allPassed,true);result.browser=version.Browser;
}catch(error){fatal=error.stack;if(client){try{result=await evaluate('({checks:window.menuChecks??[]})');}catch{}}}
finally{
  client?.close();if(browserClient){try{await bounded(browserClient.send('Browser.close'));}catch{}browserClient.close();}
  if(browser?.exitCode===null){await Promise.race([new Promise(done=>browser.once('exit',done)),delay(1800)]);if(browser.exitCode===null)browser.kill();}
  const sourceAfter={revision:git('rev-parse','HEAD'),status:git('status','--porcelain=v1')};assert.deepEqual(sourceAfter,sourceBefore);
  const receipt={schema:'jsonlview.navigator-menu.dom-regression.v1',time:new Date().toISOString(),state:fatal?'FAIL':'PASS',fatal,sourceBefore,sourceAfter,driverSha256:sha(await readFile(fileURLToPath(import.meta.url))),browserSha256:sha(await readFile(browserPath)),result,inputs:inputs.length,profileRetained:true,limits:'Real component DOM with synthetic pointer/context/key events and stub Host actions. Separate actual App/Workbench native-input browser and installed Host acceptance required.'};
  await writeFile(join(output,'receipt.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({state:receipt.state,fatal,checks:result?.checks?.length,receiptSha256:sha(await readFile(join(output,'receipt.json')))}));process.exitCode=fatal?1:0;
}
