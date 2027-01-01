// Actual App composition, query controller and DOM; synthetic bounded Host replies.
// node test/webview/query-studio-placement.dom-smoke.mjs <chromium> <outside-product-output>
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { CdpClient } from '../../scripts/cdp-measurement-lifecycle.mjs';
import { domSmokeClickPoint } from './dom-smoke-click-point.mjs';
import { assertOutsideTree } from '../../scripts/path-boundary.mjs';
import { createExecutionIdentity, createExecutionIdentityPlugin } from '../../scripts/execution-identity.mjs';

const product = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const browserPath = process.argv[2];
if (!browserPath || !process.argv[3]) throw new Error('Supply Chromium and an outside-product output directory.');
const output = resolve(process.argv[3]);
await assertOutsideTree(product, output, 'Query Studio DOM evidence');
await mkdir(output, { recursive: true });
const source = (path) => JSON.stringify(join(product, path).replaceAll('\\', '/'));
const identity = await createExecutionIdentity({ rootDirectory: product, buildMode: 'test' });
const manifestPaths = ['src/webview/App.tsx', 'src/webview/features/app-shell/AppShell.tsx',
  'src/webview/features/app-shell/AppWorkspaceHeader.tsx', 'src/webview/features/app-shell/StudioWorkspacePanels.tsx',
  'src/webview/features/app-shell/use-detail-selection.ts', 'src/webview/features/app-shell/use-embedded-studio.tsx',
  'src/webview/features/app-shell/use-studio-mcp.tsx', 'src/webview/features/app-shell/use-studio-reader-tools.tsx',
  'src/webview/features/app-shell/use-studio-reader-attachment.ts',
  'src/webview/features/studio-reader/StudioReader.tsx', 'src/webview/features/studio-reader/StudioReaderToolsSurface.tsx',
  'src/webview/features/studio-reader/presentation.ts', 'src/webview/widgets/detail-drawer/use-detail-drawer-interactions.ts',
  'src/webview/widgets/workspace-header/workspace-header.tsx', 'test/webview/query-studio-placement.dom-smoke.mjs',
  'src/webview/features/record-query/TopQueryStudio.tsx', 'src/webview/features/record-query/query-studio-placement.ts',
  'src/webview/features/record-query/use-query-studio-shell.ts',
  'src/webview/features/record-query/use-query-studio-placement.ts', 'src/webview/features/record-query/use-native-popover-anchor.ts',
  'src/webview/features/workspace/WorkspaceSurface.tsx', 'src/webview/styles/app-shell.css', 'src/webview/styles/query-studio.css'];
const manifest = await Promise.all(manifestPaths.map(async (path) => ({ path,
  sha256: createHash('sha256').update(await readFile(join(product, path))).digest('hex') })));
await build({
  stdin: { resolveDir: product, loader: 'tsx', contents: `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { App } from ${source('src/webview/App.tsx')};
    import { PROTOCOL_VERSION, keyPath } from ${source('src/shared/types.ts')};
    import { OpsStore } from ${source('src/extension/mcp/ops-store.ts')};
    import { recordColumnForPath } from ${source('src/webview/format.ts')};
    import ${source('src/webview/styles.css')};
    const columns = ['status','prompt'].map(name => recordColumnForPath(keyPath(name)));
    const rows = Array.from({length:20}, (_, index) => ({ref:{generation:'g1',ordinal:String(index),
      byteStart:String(index*100),byteEndExclusive:String(index*100+100),contentByteLength:'99',delimiterByteLength:1,parseState:'valid'},
      genericSummary:'Synthetic record '+index,
      cells:columns.map(column => ({columnId:column.id,kind:'string',value:column.label+' '+index}))}));
    const summary = {snapshot:{documentId:'dom-query',generation:'g1',epoch:0,uri:'file:///synthetic-query.jsonl',scheme:'file',sizeBytes:'9000',
      mtimeMs:1,prefixFingerprint:'synthetic',observedAt:'2026-11-14T00:00:00Z'},profileId:'generic',profileSuggestions:[],
      indexedBytes:'9000',indexedRecords:'80',indexingComplete:true,validRecords:'80',problemRecords:'0'};
    window.host = {holdRows:false,holdMcpAction:false,reply(request,type,payload) {window.dispatchEvent(new MessageEvent('message',{data:{
      protocolVersion:PROTOCOL_VERSION,direction:'host-to-webview',delivery:'reply',type,documentId:'dom-query',generation:'g1',epoch:0,
      requestId:request.requestId,payload}}));}};
    window.openMcpFromHost = () => window.dispatchEvent(new MessageEvent('message',{data:{
      protocolVersion:PROTOCOL_VERSION,direction:'host-to-webview',delivery:'broadcast',type:'OPEN_STUDIO_MCP',
      documentId:'dom-query',generation:'g1',epoch:0,requestId:'',payload:{version:1}}}));
    const opsSnapshot = new OpsStore().snapshot();
    const mcpResult = (message, grantedCount) => ({
      version:1,action:message.payload.action,outcome:'accepted',snapshot:opsSnapshot,
      access:{revision:1,trusted:true,grantedCount,contentEnabledCount:0},
    });
    const attachmentAddress = {generation:'a'.repeat(32),attachmentId:'00000000-0000-4000-8000-000000000133',navigationRevision:1};
    const attachedSource = {uri:'file:///synthetic-attached-query.jsonl',documentId:'attached-query',generation:'g2',epoch:0,pageSize:20};
    window.attachReader = () => {
      attachmentAddress.navigationRevision++;
      window.dispatchEvent(new MessageEvent('message',{data:{
        ...attachmentAddress,type:'STUDIO_READER_ATTACHED',protocolVersion:1,source:attachedSource}}));
    };
    window.retireReader = () => window.dispatchEvent(new MessageEvent('message',{data:{
      ...attachmentAddress,type:'STUDIO_READER_RETIRED',protocolVersion:1,reason:'unavailable'}}));
    const attachedRows = rows.map(row=>({...row,ref:{...row.ref,generation:attachedSource.generation}}));
    const replyToAttached = (request,type,payload) => window.dispatchEvent(new MessageEvent('message',{data:{
      ...attachmentAddress,type:'STUDIO_READER_MESSAGE',protocolVersion:1,payload:{
        protocolVersion:1,direction:'host-to-webview',delivery:'reply',type,documentId:attachedSource.documentId,
        generation:attachedSource.generation,epoch:0,requestId:request.requestId,payload}}}));
    window.hostReply = request => {
      if(request.type==='STUDIO_READER_REQUEST') {
        const message=request.payload;
        if(message.type==='READY') replyToAttached(message,'OPENED',{...summary,snapshot:{...summary.snapshot,
          uri:attachedSource.uri,documentId:attachedSource.documentId,generation:attachedSource.generation,epoch:attachedSource.epoch}});
        if(message.type==='GET_ROWS' && !window.host.holdRows) replyToAttached(message,'ROWS',{columns,rows:attachedRows,
          ...(message.payload.projection ? {projection:message.payload.projection} : {}),anchorOrdinal:'19',hasBefore:false,
          hasAfter:true,indexedRecords:'80',totalRecords:'80'});
        if(message.type==='GET_DETAIL') replyToAttached(message,'DETAIL',{ref:message.payload.ref,rawPreview:'{"status":"ready"}',
          rawComplete:true,value:{status:'ready'},problems:[]});
        if(message.type==='GET_SCHEMA') replyToAttached(message,'SCHEMA',{fields:[],totalFields:0,complete:true});
        if(message.type==='STUDIO_MCP_REQUEST') replyToAttached(message,'STUDIO_MCP_RESULT',mcpResult(message,7));
        return;
      }
      if(request.type==='READY') window.host.reply(request,'OPENED',summary);
      if(request.type==='GET_ROWS' && !window.host.holdRows) window.host.reply(request,'ROWS',{columns,rows,
        ...(request.payload.projection ? {projection:request.payload.projection} : {}),anchorOrdinal:'19',hasBefore:false,
        hasAfter:true,indexedRecords:'80',totalRecords:'80'});
      if(request.type==='GET_DETAIL') window.host.reply(request,'DETAIL',{ref:request.payload.ref,
        rawPreview:JSON.stringify({status:'ready',prompt:'Synthetic record '+request.payload.ref.ordinal}),
        rawComplete:true,value:{status:'ready',prompt:'Synthetic record '+request.payload.ref.ordinal},problems:[]});
      if(request.type==='GET_SCHEMA') window.host.reply(request,'SCHEMA',{fields:[],totalFields:0,complete:true});
      if(request.type==='STUDIO_MCP_REQUEST' && !(window.host.holdMcpAction && request.payload.action==='grant')) {
        window.host.reply(request,'STUDIO_MCP_RESULT',mcpResult(request,2));
      }
    };
    createRoot(document.getElementById('root')).render(<App />);
  ` },
  bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  tsconfig: join(product, 'tsconfig.json'), outfile: join(output, 'fixture.js'),
  plugins: [createExecutionIdentityPlugin({ identity })],
});
await writeFile(join(output, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><style>
  :root {--vscode-foreground:#dce3ec;--vscode-editor-foreground:#dce3ec;--vscode-editor-background:#171b22;
    --vscode-sideBar-background:#20252d;--vscode-sideBar-foreground:#dce3ec;--vscode-panel-border:#39414e;
    --vscode-descriptionForeground:#aab4c2;--vscode-focusBorder:#80bfff;--vscode-button-foreground:#ffffff;
    --vscode-button-background:#335f96;--vscode-button-secondaryForeground:#dce3ec;--vscode-button-secondaryBackground:#303844;
    --vscode-toolbar-hoverBackground:#344151;--vscode-list-activeSelectionBackground:#2e4f75;
    --vscode-list-activeSelectionForeground:#ffffff;--vscode-widget-shadow:#0008;--vscode-editorWidget-background:#20252d;}
  html,body,#root{height:100%;margin:0;}body{font:13px system-ui;}
  </style><link rel="stylesheet" href="fixture.css"></head><body data-document-id="dom-query" data-generation="bootstrap" data-page-size="20" data-studio-reader-generation="${'a'.repeat(32)}">
  <div id="root"></div><script>window.receipt={sent:[],errors:[]};window.onerror=(message)=>window.receipt.errors.push(String(message));
  window.__jsonlViewVscodeApi={getState:()=>undefined,setState:()=>{},postMessage:message=>{window.receipt.sent.push(message);
    setTimeout(()=>window.hostReply?.(message),0);}};</script><script src="fixture.js"></script></body></html>`);

const profile = await mkdtemp(join(tmpdir(), 'jsonlview-query-placement-browser-'));
if (!resolve(profile).startsWith(`${resolve(tmpdir())}${sep}jsonlview-query-placement-browser-`)) {
  throw new Error('Unexpected browser profile path');
}
const browser = spawn(browserPath, ['--headless=new', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`, 'about:blank'],
{ windowsHide: true, stdio: 'ignore' });
let client;
const checks = [];
const screenshots = [];
const until = async (read, timeout = 10_000) => {
  const deadline = performance.now() + timeout;
  let lastError;
  while (performance.now() < deadline) {
    try { const value = await read(); if (value) return value; } catch (error) { lastError = error; }
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error('Timed out waiting for Query Studio DOM', { cause: lastError });
};
const evaluate = async (expression) => {
  const result = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.result?.description ?? result.exceptionDetails.text);
  return result.result.value;
};
const click = async (selector) => {
  const point = await domSmokeClickPoint(client, selector, { scroll: { block: 'nearest' } });
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
};
const record = (name, value) => { assert.ok(value, name); checks.push(name); };
const screenshot = async (name) => {
  const capture = await client.send('Page.captureScreenshot', { format: 'png' });
  await writeFile(join(output, name), Buffer.from(capture.data, 'base64'));
  screenshots.push(name);
};
const rowsCount = () => evaluate(`window.receipt.sent.filter(message=>message.type==='GET_ROWS').length`);
const cancelCount = () => evaluate(`window.receipt.sent.filter(message=>message.type==='CANCEL').length`);
const placementIs = (placement) => until(() => evaluate(`document.querySelector('#query-studio')?.dataset.queryPlacement===${JSON.stringify(placement)}`));
const queryCanvas = '#studio-workspace-panel-query';
const fits = () => evaluate(`(() => {const q=document.querySelector('#query-studio').getBoundingClientRect();
  const c=document.querySelector('${queryCanvas}').getBoundingClientRect();return q.left>=c.left-1 && q.top>=c.top-1
    && q.right<=c.right+1 && q.bottom<=c.bottom+1 && q.width>0 && q.height>0;})()`);
const pressEscape = (isComposing = false) => evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
  {key:'Escape',bubbles:true,cancelable:true,isComposing:${isComposing}}))`);
try {
  const activePort = await until(async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
  const targets = await (await fetch(`http://127.0.0.1:${activePort}/json/list`)).json();
  client = new CdpClient(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await client.open();
  await client.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await client.send('Page.navigate', { url: pathToFileURL(join(output, 'index.html')).href });
  await until(() => evaluate(`document.querySelectorAll('[data-row-ordinal]').length===20`));
  const initialRows = await rowsCount();
  const queryTrigger = '.studio-rail [aria-label="Query Studio"]';
  await click(queryTrigger);
  await placementIs('docked');
  await click(queryTrigger);
  record('a second rail click closes Query without reopening', await evaluate(`document.querySelector('${queryCanvas}').hidden
    && document.querySelector('${queryTrigger}').getAttribute('aria-expanded')==='false'`));
  await click(queryTrigger);
  await placementIs('docked');
  record('Query opens docked with one shared Studio and focused search', await evaluate(`!document.querySelector('${queryCanvas}').hidden
    && document.querySelectorAll('#query-studio').length===1 && document.activeElement.matches('#query-studio #studio-query-text')`));
  await evaluate(`(() => {const input=document.querySelector('#query-studio #studio-query-text');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'keep query draft');
    input.dispatchEvent(new Event('input',{bubbles:true}));input.setSelectionRange(2,9);
    window.sharedInput=input;window.host.holdRows=true;})()`);
  await until(() => evaluate(`document.querySelector('#query-studio #studio-query-text').value==='keep query draft'`));
  await screenshot('query-docked-1440.png');
  await click('[aria-label="Float Query Studio"]');
  await placementIs('floating');
  await until(fits);
  record('Float preserves the input node, focus, selection and draft without submitting', await evaluate(`document.activeElement===window.sharedInput
    && window.sharedInput===document.querySelector('#query-studio #studio-query-text')
    && window.sharedInput.selectionStart===2 && window.sharedInput.selectionEnd===9 && window.sharedInput.value==='keep query draft'`));
  record('opening and placement emit no row request or cancel', await rowsCount() === initialRows && await cancelCount() === 0);
  await click('[aria-label="Run query"]');
  await until(() => evaluate(`Boolean(document.querySelector('#query-studio [aria-label="Cancel running query"]'))`));
  record('Run keeps the panel visible and admits one owned request', await rowsCount() === initialRows + 1);
  await click('[aria-label="Dock Query Studio"]');
  await placementIs('docked');
  await click('[aria-label="Float Query Studio"]');
  await placementIs('floating');
  record('placement while pending does not run or cancel', await rowsCount() === initialRows + 1 && await cancelCount() === 0);

  const bounds = () => evaluate(`document.querySelector('#query-studio').getBoundingClientRect().toJSON()`);
  const resize = async (widthDelta, heightDelta) => {
    const start = await evaluate(`(() => {const grip=document.querySelector('.query-studio-resize-grip').getBoundingClientRect();
      return {x:grip.x+grip.width/2,y:grip.y+grip.height/2};})()`);
    const end = { x: start.x + widthDelta, y: start.y + heightDelta };
    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, button: 'left', clickCount: 1 });
    assert.equal(await evaluate(`document.querySelector('.query-studio-resize-grip').hasPointerCapture(1)`), true);
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...end, buttons: 1, button: 'left' });
    await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...end, button: 'left' });
  };
  const initialSize = await bounds();
  await resize(95, 65);
  await until(async () => (await bounds()).width === initialSize.width + 95);
  const grown = await bounds();
  record('corner drag grows both dimensions without moving the origin', grown.height === initialSize.height + 65
    && grown.x === initialSize.x && grown.y === initialSize.y && await fits());
  await resize(-95, -65);
  await until(async () => (await bounds()).width === initialSize.width);
  record('corner drag shrinks both dimensions and releases capture', (await bounds()).height === initialSize.height
    && await evaluate(`!document.querySelector('.query-studio-resize-grip').hasPointerCapture(1)`));
  const headingGap = () => evaluate(`(() => {
    const handle=document.querySelector('.query-studio-drag-handle').getBoundingClientRect();
    const actions=document.querySelector('.query-studio-heading-actions').getBoundingClientRect();
    return {x:(handle.right+actions.left)/2,y:handle.y+handle.height/2};})()`);
  const dragHeading = async (dx, dy, captured) => {
    const start = await headingGap();
    const end = { x: start.x + dx, y: start.y + dy };
    await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, button: 'left', clickCount: 1 });
    assert.equal(await evaluate(`document.querySelector('.query-studio-heading').hasPointerCapture(1)`), captured);
    await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...end, buttons: 1, button: 'left' });
    await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...end, button: 'left' });
  };
  const beforeDrag = await bounds();
  await dragHeading(140, 80, true);
  const moved = await bounds();
  record('blank heading drag moves both axes and releases capture', moved.x > beforeDrag.x + 100 && moved.y > beforeDrag.y + 50
    && await evaluate(`!document.querySelector('.query-studio-heading').hasPointerCapture(1)`));
  await dragHeading(900, 700, true);
  record('drag clamps at both canvas edges', await fits() && await evaluate(`(() => {
    const panel=document.querySelector('#query-studio').getBoundingClientRect();
    const canvas=document.querySelector('${queryCanvas}').getBoundingClientRect();
    return Math.abs(canvas.right-panel.right-8)<1 && Math.abs(canvas.bottom-panel.bottom-8)<1;})()`));

  const beforeTouch = await bounds();
  const touch = await headingGap();
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touch] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: touch.x - 90, y: touch.y - 60 }] });
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const afterTouch = await bounds();
  record('touch drag moves the panel instead of starting a scroll', afterTouch.x < beforeTouch.x - 50 && afterTouch.y < beforeTouch.y - 30
    && await evaluate(`getComputedStyle(document.querySelector('.query-studio-heading')).touchAction==='none'`));

  await click('[aria-label="Maximize Query Studio"]');
  const maximized = await bounds();
  await dragHeading(80, 60, false);
  record('maximize fills the canvas and disables pointer and keyboard movement', await fits() && maximized.width > afterTouch.width
    && maximized.height > afterTouch.height && (await bounds()).x === maximized.x && (await bounds()).y === maximized.y
    && await evaluate(`document.querySelector('.query-studio-drag-handle').disabled`));
  await click('[aria-label="Restore Query Studio"]');
  assert.deepEqual(await bounds(), afterTouch);
  checks.push('restore recovers the position and size before maximize');
  await evaluate(`document.querySelector('.query-studio-drag-handle').focus()`);
  const beforeKey = await evaluate(`document.querySelector('#query-studio').getBoundingClientRect().x`);
  await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  record('focused heading supports arrow-key movement', await evaluate(`Math.abs(document.querySelector('#query-studio').getBoundingClientRect().x-${beforeKey - 16})<1`));
  await screenshot('query-floating-pending-1440.png');
  await evaluate(`document.querySelector('#query-studio #studio-query-text').focus()`);
  await pressEscape();
  await until(() => evaluate(`Boolean(document.querySelector('#query-studio [aria-label="Run query"]'))`));
  record('pending Escape keeps the panel open and cancels its exact request', await fits() && await cancelCount() === 1 && await evaluate(`(() => {
    const rows=window.receipt.sent.filter(m=>m.type==='GET_ROWS').at(-1);const cancel=window.receipt.sent.filter(m=>m.type==='CANCEL').at(-1);
    return cancel.payload.targetRequestId===rows.requestId;})()`));

  await click('.studio-rail [aria-label="Document"]');
  await until(() => evaluate(`document.querySelector('${queryCanvas}').hidden`));
  await click(queryTrigger);
  await until(fits);
  record('activating Query again retains the floating draft without another request', await evaluate(
    `document.querySelector('#query-studio #studio-query-text').value==='keep query draft'`)
    && await rowsCount() === initialRows + 1 && await cancelCount() === 1);
  await click(queryTrigger);
  await until(() => evaluate(`document.querySelector('${queryCanvas}').hidden`));
  await click(queryTrigger);
  await until(fits);
  record('the rail toggle closes and can reopen the floating workspace', await fits());
  await click('#query-studio [aria-label="Close Query Studio"]');
  await until(() => evaluate(`document.querySelector('${queryCanvas}').hidden`));
  checks.push('the panel close button closes the workspace');
  await click(queryTrigger);
  await until(fits);
  await evaluate(`document.querySelector('#query-studio #studio-query-text').focus()`);
  await pressEscape(true);
  record('composing Escape leaves the panel open', await fits());
  await pressEscape();
  await until(() => evaluate(`document.querySelector('${queryCanvas}').hidden`));
  record('idle Escape closes Query and moves focus outside the hidden workspace', await evaluate(
    `!document.querySelector('${queryCanvas}').contains(document.activeElement)`));
  await click(queryTrigger);
  await until(fits);
  record('reopening retains the query draft', await evaluate(`document.querySelector('#query-studio #studio-query-text').value==='keep query draft'`));
  const viewports = [];
  for (const width of [1280, 800, 360, 220]) {
    await client.send('Emulation.setDeviceMetricsOverride', { width, height: 780, deviceScaleFactor: 1, mobile: false });
    await until(fits);
    const layout = await evaluate(`(() => {const q=document.querySelector('#query-studio').getBoundingClientRect();const c=document.querySelector('${queryCanvas}').getBoundingClientRect();
      return {width:innerWidth,bodyWidth:document.body.scrollWidth,query:{left:q.left,top:q.top,width:q.width,height:q.height},
      canvas:{left:c.left,top:c.top,width:c.width,height:c.height},internalScroll:document.querySelector('#query-studio').scrollHeight>q.height};})()`);
    record('viewport ' + width + ' contains the float and outer document', layout.bodyWidth === width && await fits());
    viewports.push(layout);
  }
  await click('[aria-label="Dock Query Studio"]');
  await placementIs('docked');
  record('tiny dock fits the workspace without widening the document', await evaluate(`document.body.scrollWidth===innerWidth
    && document.querySelector('#query-studio').getBoundingClientRect().width<=document.querySelector('${queryCanvas}').clientWidth`));
  await screenshot('query-docked-220.png');
  await client.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await evaluate('window.host.holdRows=false');
  await click('.studio-rail [aria-label="Document"]');
  const firstRow = '[data-row-ordinal="0"]';
  const attached = '.studio-attached-reader';
  const attachedDetail = `${attached} .detail-drawer`;
  await click(firstRow);
  await until(() => evaluate(`Boolean(document.querySelector('.detail-drawer .detail-content'))`));
  await evaluate('window.attachReader()');
  await until(() => evaluate(`Boolean(document.querySelector('${attached} ${firstRow}'))`));
  await click('.studio-rail [aria-label="Agent Sessions"]');
  await evaluate(`document.querySelector('#studio-drawer button[aria-label="Close studio drawer"]').focus()`);
  await pressEscape();
  record('the hidden native Inspector does not intercept Escape in Sessions', await evaluate(`
    document.querySelector('#studio-drawer').hidden&&Boolean(document.querySelector('.app-shell[hidden] .detail-drawer .detail-content'))`));
  await click('.studio-rail [aria-label="Document"]');
  await until(() => evaluate(`Boolean(document.querySelector('${attached} ${firstRow}'))`));
  await click(`${attached} ${firstRow}`);
  await until(() => evaluate(`Boolean(document.querySelector('${attachedDetail} .detail-content'))`));
  await click('.studio-rail [aria-label="Agent Sessions"]');
  await evaluate(`document.querySelector('#studio-drawer button[aria-label="Close studio drawer"]').focus()`);
  await pressEscape();
  record('the hidden attached Inspector does not intercept Escape in Sessions', await evaluate(`
    document.querySelector('#studio-drawer').hidden&&Boolean(document.querySelector('${attachedDetail} .detail-content'))`));
  await click('.studio-rail [aria-label="Document"]');
  await until(() => evaluate(`Boolean(document.querySelector('${attached} ${firstRow}'))`));
  const attachedRequests = type => evaluate(`window.receipt.sent.filter(message=>message.type==='STUDIO_READER_REQUEST'
    && message.payload.type===${JSON.stringify(type)}).map(message=>message.payload)`);
  const attachedRowsBefore = (await attachedRequests('GET_ROWS')).length;
  const attachedCancelsBefore = (await attachedRequests('CANCEL')).length;
  const nativeRowsBefore = await rowsCount();
  await click('.studio-rail [aria-label="Document"]');
  await click(queryTrigger);
  record('outer Query route opens and focuses the attached editor alongside its reader', await evaluate(`(() => {
    const canvas=document.querySelector('${queryCanvas}');
    const editor=canvas.querySelector('[data-query-studio]:not([hidden])');
    const reader=document.querySelector('${attached}');
    return !canvas.hidden&&editor?.contains(document.activeElement)&&reader.getBoundingClientRect().width>0
      && document.querySelector('${queryTrigger}').getAttribute('aria-expanded')==='true';
  })()`));
  record('the docked Query splitter controls the visible workspace panel', await evaluate(`(() => {
    const splitter=document.querySelector('.studio-left-splitter');
    const target=document.getElementById(splitter?.getAttribute('aria-controls'));
    return target?.matches('${queryCanvas}')&&target.dataset.docked==='true'&&!target.hidden;
  })()`));
  const attachedInput = `${queryCanvas} [data-query-studio]:not([hidden]) [aria-label="Search current records"]`;
  await evaluate(`(() => {
    const input=document.querySelector('${attachedInput}');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'attached only');
    input.dispatchEvent(new Event('input',{bubbles:true}));window.attachedInput=input;window.host.holdRows=true;
  })()`);
  await click(`${queryCanvas} [data-query-studio]:not([hidden]) [aria-label="Run query"]`);
  await until(() => evaluate(`Boolean(document.querySelector('${queryCanvas} [aria-label="Cancel running query"]'))`));
  const submitted = await attachedRequests('GET_ROWS');
  record('one explicit Run queries only the attachment', submitted.length === attachedRowsBefore + 1
    && submitted.at(-1).payload.predicate?.value === 'attached only' && await rowsCount() === nativeRowsBefore);
  await click(queryTrigger);
  record('second rail click closes attached Query and focuses the successor workspace', await evaluate(`
    document.querySelector('${queryCanvas}').hidden&&document.activeElement.id==='studio-workspace-tab-document'`));
  await click('#studio-workspace-tab-document');
  await click(queryTrigger);
  record('reopening retains attached draft and pending request', await evaluate(`
    document.activeElement===window.attachedInput&&window.attachedInput.value==='attached only'`)
    && (await attachedRequests('GET_ROWS')).length === submitted.length
    && (await attachedRequests('CANCEL')).length === attachedCancelsBefore);
  await pressEscape();
  await until(async () => (await attachedRequests('CANCEL')).some(request => request.payload.targetRequestId === submitted.at(-1).requestId));
  await until(() => evaluate(`Boolean(document.querySelector('${queryCanvas} [aria-label="Run query"]'))`));
  await pressEscape();
  record('idle Escape closes attached Query with visible workspace focus', await evaluate(`
    document.querySelector('${queryCanvas}').hidden&&document.activeElement.id==='studio-workspace-tab-document'`));
  record('both mounted readers have distinct view and Inspector IDs with local ARIA targets', await evaluate(`(() => {
    const readers=[...document.querySelectorAll('.app-shell')];
    const ids=readers.flatMap(reader=>[...reader.querySelectorAll('.workspace-tabs [id], .detail-drawer[id], .detail-drawer [id]')].map(el=>el.id));
    return readers.length===2&&new Set(ids).size===ids.length&&readers.every(reader=>
      [...reader.querySelectorAll('.workspace-tabs [aria-controls], .detail-splitter[aria-controls], .detail-layout-action[aria-controls]')]
        .every(control=>reader.contains(document.getElementById(control.getAttribute('aria-controls')))));
  })()`));
  const detailsBefore = (await attachedRequests('GET_DETAIL')).length;
  await evaluate(`document.querySelector('${attachedDetail} [aria-label="Next row detail"]').focus();
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));`);
  await until(async () => (await attachedRequests('GET_DETAIL')).length === detailsBefore + 1);
  record('Inspector header arrow addresses only the focused attached reader', (await attachedRequests('GET_DETAIL')).at(-1).payload.ref.ordinal === '1'
    && await evaluate(`window.receipt.sent.filter(message=>message.type==='GET_DETAIL').length===1`));
  await click(queryTrigger);
  await evaluate('window.host.holdRows=false');
  await click(`${queryCanvas} [data-query-studio]:not([hidden]) [aria-label="Run query"]`);
  await until(async () => (await attachedRequests('GET_ROWS')).length === submitted.length + 1);
  await until(() => evaluate(`Boolean(document.querySelector('${queryCanvas} [aria-label="Run query"]'))`));
  record('an accepted result keeps attached Query and its focus in the outer workspace', await evaluate(`
    document.querySelector('${queryCanvas}').contains(document.activeElement)
    && !document.querySelector('${queryCanvas}').hidden`) && await rowsCount() === nativeRowsBefore);
  const mcpRequests = () => attachedRequests('STUDIO_MCP_REQUEST');
  const nativeMcpCount = () => evaluate(`window.receipt.sent.filter(message=>message.type==='STUDIO_MCP_REQUEST').length`);
  const mcpPanel = '#studio-workspace-panel-mcp';
  const mcpCountBeforeReopen = (await mcpRequests()).length;
  await click('.studio-rail [aria-label="MCP Operations"]');
  await until(() => evaluate(`document.querySelector('${mcpPanel}').textContent.includes('7 Host session grants')`));
  await until(async () => (await mcpRequests()).length > mcpCountBeforeReopen);
  record('reopening MCP Operations observes only the attached reader', await nativeMcpCount() === 0
    && (await mcpRequests()).slice(mcpCountBeforeReopen).map(request => request.payload.action).join() === 'snapshot');
  const mcpCountBeforeCommand = (await mcpRequests()).length;
  await evaluate('window.openMcpFromHost()');
  await until(async () => (await mcpRequests()).length > mcpCountBeforeCommand);
  record('the native command opens the shared MCP context and refreshes the attached reader', await nativeMcpCount() === 0
    && (await mcpRequests()).slice(mcpCountBeforeCommand).map(request => request.payload.action).join() === 'refresh'
    && await evaluate(`(() => {
      const drawer=document.querySelector('#studio-drawer');
      const access=drawer.querySelector('a[href="#studio-mcp-access"]');
      return !drawer.hidden&&access?.textContent.includes('7 Host grants')
        &&document.querySelector('${mcpPanel}').contains(document.getElementById('studio-mcp-access'));
    })()`));
  await click(`${mcpPanel} .studio-mcp > .studio-drawer-actions > button:first-child`);
  await until(async () => (await mcpRequests()).length > mcpCountBeforeCommand + 1);
  record('manual refresh stays on the attached MCP transport', await nativeMcpCount() === 0
    && (await mcpRequests()).slice(mcpCountBeforeCommand + 1).map(request => request.payload.action).join() === 'refresh');
  await click(queryTrigger);
  record('Query opens from MCP Operations with focus in the attached editor', await evaluate(`(() => {
    const canvas=document.querySelector('${queryCanvas}');
    return !canvas.hidden&&canvas.querySelector('[data-query-studio]:not([hidden])')?.contains(document.activeElement);
  })()`));
  await click(queryTrigger);
  await until(() => evaluate(`!document.querySelector('${mcpPanel}').hidden`));
  await evaluate('window.retireReader()');
  await until(() => evaluate(`document.querySelector('${mcpPanel}').textContent.includes('2 Host session grants')`));
  await evaluate('window.host.holdMcpAction=true');
  await click(`${mcpPanel} .studio-mcp-access .studio-drawer-actions > button:first-child`);
  await until(async () => await nativeMcpCount() === 2);
  const nativeGrantId = await evaluate(`window.receipt.sent.find(message=>message.type==='STUDIO_MCP_REQUEST'
    && message.payload.action==='grant').requestId`);
  await evaluate('window.attachReader()');
  await until(() => evaluate(`window.receipt.sent.some(message=>message.type==='CANCEL'
    && message.payload.targetRequestId===${JSON.stringify(nativeGrantId)})`));
  record('attaching the new reader cancels the previous native MCP action', await nativeMcpCount() === 2);
  record('fixture reports no browser errors', await evaluate('window.receipt.errors.length===0'));
  const receipt = { source: { product, head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: product, encoding: 'utf8' }).trim(),
    manifest, script: relative(product, fileURLToPath(import.meta.url)) }, checks, viewports, screenshots,
    browser: await client.send('Browser.getVersion'), requests: await evaluate(`window.receipt.sent.map(({type,requestId,payload})=>({type,requestId,
      ...(type==='CANCEL'?{targetRequestId:payload.targetRequestId}:{} )}))`),
    scope: 'actual App React DOM, real query controller/client with synthetic Host replies; excludes VS Code installation and actual Host services' };
  await writeFile(join(output, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`);
  console.log(JSON.stringify({ checks: checks.length, screenshots, receipt: join(output, 'receipt.json') }));
} catch (error) {
  if (client) {
    await screenshot('failure.png').catch(() => {});
    await writeFile(join(output, 'failure.json'), JSON.stringify(await evaluate(`({receipt:window.receipt,active:document.activeElement?.outerHTML,
      query:document.querySelector('#query-studio')?.outerHTML,canvas:document.querySelector('${queryCanvas}')?.getBoundingClientRect().toJSON()})`).catch(() => ({})), null, 2));
  }
  throw error;
} finally {
  if (client) { await client.send('Browser.close').catch(() => {}); client.close(); }
  if (browser.exitCode === null) await Promise.race([new Promise((done) => browser.once('exit', done)), new Promise((done) => setTimeout(done, 3000))]);
  if (browser.exitCode === null) browser.kill();
  await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
}
