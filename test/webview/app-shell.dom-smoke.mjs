// Real controlled AppShell DOM, focus, keyboard and viewport checks; no Host adapter.
// node test/webview/app-shell.dom-smoke.mjs <chromium-executable> <outside-product-output-directory>
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { CdpClient } from '../../scripts/cdp-measurement-lifecycle.mjs';
import { domSmokeClickPoint } from './dom-smoke-click-point.mjs';
import { assertOutsideTree } from '../../scripts/path-boundary.mjs';
import { createExecutionIdentity, createExecutionIdentityPlugin } from '../../scripts/execution-identity.mjs';

const product = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const browserPath = process.argv[2];
if (!browserPath || !process.argv[3]) throw new Error('Supply a Chromium executable and an output directory outside the product.');
const output = resolve(process.argv[3]);
await assertOutsideTree(product, output, 'AppShell DOM evidence');
await mkdir(output, { recursive: true });
await writeFile(join(output, 'app-shell.dom-smoke.mjs'), await readFile(fileURLToPath(import.meta.url)));
const profile = await mkdtemp(join(tmpdir(), 'jsonlview-app-shell-browser-'));
const source = (path) => JSON.stringify(join(product, path).replaceAll('\\', '/'));
const identity = await createExecutionIdentity({ rootDirectory: product, buildMode: 'test' });
const bundled = await build({
  stdin: { resolveDir: product, loader: 'tsx', contents: `
    import React, { useCallback, useEffect, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { App } from ${source('src/webview/App.tsx')};
    import { PROTOCOL_VERSION, keyPath } from ${source('src/shared/types.ts')};
    import { recordColumnForPath } from ${source('src/webview/format.ts')};
    import { AppShell, StudioDrawers, StudioDropFeedback, StudioSourceContext, toggleAppDrawer, useStudioDrop } from ${source('src/webview/features/app-shell/index.ts')};
    import { WorkspaceHeader } from ${source('src/webview/widgets/workspace-header/workspace-header.tsx')};
    import { SessionsWorkbenchApp, SessionsWorkbenchLayout } from ${source('src/webview/sessions-workbench.tsx')};
    import { CollectionsSection, StudioSessionsDrawer } from ${source('src/webview/features/app-shell/StudioSessionsDrawer.tsx')};
    import ${source('src/webview/styles.css')};
    window.receipt = { readerMounts: 0, readerUnmounts: 0, routes: [], queries: 0, hostActions: 0,
      chooseFiles:0, chooseFolder:0, connect:0, paste:[], drops:[], saves:0, mutations:[], references:[], sessionActions:[], sessionScopes:[], sessionBranches:[] };
    const studio = { onChooseFiles:() => window.receipt.chooseFiles++, onChooseFolder:() => window.receipt.chooseFolder++,
      onConnect:() => window.receipt.connect++, onPasteJsonl:text => window.receipt.paste.push(text),
      onDropIntake:payload => window.receipt.drops.push(payload) };
    const columns = ['status','prompt'].map(name => recordColumnForPath(keyPath(name)));
    const rows = Array.from({length:20}, (_, index) => ({ref:{generation:'g1',ordinal:String(index),
      byteStart:String(index*100),byteEndExclusive:String(index*100+100),contentByteLength:'99',delimiterByteLength:1,parseState:'valid'},
      genericSummary:'Synthetic record '+index,cells:columns.map(column => ({columnId:column.id,kind:'string',value:column.label+' '+index}))}));
    const summary = {snapshot:{documentId:'dom-pane',generation:'g1',uri:'file:///synthetic-pane.jsonl',scheme:'file',sizeBytes:'9000',
      mtimeMs:1,prefixFingerprint:'synthetic',observedAt:'2026-11-17T00:00:00Z'},profileId:'generic',profileSuggestions:[],
      indexedBytes:'9000',indexedRecords:'80',indexingComplete:true,validRecords:'80',problemRecords:'0'};
    window.realBroadcast = (type,payload) => window.dispatchEvent(new MessageEvent('message',{data:{
      protocolVersion:PROTOCOL_VERSION,direction:'host-to-webview',delivery:'broadcast',type,documentId:'dom-pane',generation:window.syntheticGeneration??'g1',requestId:'',payload}}));
    window.publishNextGeneration = () => {window.syntheticGeneration='g2';window.realBroadcast('OPENED',{...summary,snapshot:{...summary.snapshot,generation:'g2'}});};
    window.realHostReply = request => {
      if(request.type==='SESSIONS_WORKBENCH_REQUEST') {
        const send=payload=>window.dispatchEvent(new MessageEvent('message',{data:{type:'SESSIONS_WORKBENCH_REPLY',protocolVersion:1,
          generation:request.generation,requestId:request.requestId,payload:{version:1,revision:request.payload.revision,...payload}}}));
        const headers=['a','b'].map(id=>({collectionId:'collection-'+id,displayName:'Collection '+id.toUpperCase(),entryCount:2}));
        if(request.payload.type==='collection-open'&&window.holdWorkbenchOpen) {window.heldWorkbenchOpen=request;return;}
        if(request.payload.type==='collections-list') {
          if(window.holdWorkbenchCollections) {window.workbenchHeld.push(request);return;}
          send({type:'collections',metadataRevision:'71',collections:headers.filter(row=>!request.payload.collectionId||row.collectionId===request.payload.collectionId),
            entries:request.payload.collectionId?[{entryId:request.payload.collectionId+'-entry',collectionId:request.payload.collectionId,
              referenceKind:'file',available:true,providerId:'generic',sourceId:'source-1',nativeId:request.payload.collectionId,label:'Entry '+request.payload.collectionId}]:[],
            ...(request.payload.collectionId&&!request.payload.cursor?{nextCursor:'entries-next'}:{})});
        } else if(request.payload.type==='list') send({type:'page',enabled:true,sources:[fixtureSource],rows:[fixtureRow]});
        else if(request.payload.type==='previews-list') send({type:'previews',previews:[{previewId:'00000000-0000-4000-8000-000000000001',createdAt:1794960000000,recordCount:20,sizeBytes:2000,status:'temporary',savedCopy:true}]});
        else if(request.payload.type==='connect'||request.payload.type==='preview-add-as-source') send({type:'source-grant',grant:{grantId:'00000000-0000-4000-8000-000000000099',displayName:'Selected provider source',sourceKind:'folder',providerId:'codex'}});
        else send({type:'done',outcome:'shown'});
        return;
      }
      const reply = (type,payload) => window.dispatchEvent(new MessageEvent('message',{data:{protocolVersion:PROTOCOL_VERSION,
        direction:'host-to-webview',delivery:'reply',type,documentId:'dom-pane',generation:window.syntheticGeneration??'g1',requestId:request.requestId,payload}}));
      if(request.type==='READY') reply('OPENED',summary);
      if(request.type==='GET_ROWS') reply('ROWS',{columns,rows:window.resourceFixture?Array.from({length:80},(_,index)=>({...rows[index%rows.length],
        ref:{...rows[0].ref,generation:window.syntheticGeneration??'g1',ordinal:String(index),byteStart:String(index*100),byteEndExclusive:String(index*100+100)}})):rows,...(request.payload.projection?{projection:request.payload.projection}:{}),
        anchorOrdinal:'19',hasBefore:false,hasAfter:true,indexedRecords:'80',totalRecords:'80'});
      if(request.type==='GET_DETAIL') reply('DETAIL',{ref:request.payload.ref,rawPreview:'{"status":"synthetic"}',
        rawComplete:true,value:{status:'synthetic'},problems:[]});
      if(request.type==='GET_SCHEMA') reply('SCHEMA',{fields:[],totalFields:0,complete:true});
      if(request.type==='SESSIONS_REQUEST') {
        const common={version:1,revision:request.payload.revision};
        if(window.resourceFixture) {
          const action=request.payload.type;
          if(action==='collections-list') {
            if(window.holdResourcePage && request.payload.cursor==='entry-2') {window.heldResourceRequest=request;return;}
            if(window.failResourcePage && request.payload.cursor==='entry-2') {reply('SESSIONS_RESULT',{...common,type:'done',outcome:'unavailable'});return;}
            if(window.resourceMissing) {reply('SESSIONS_RESULT',{...common,type:'done',outcome:'unavailable'});return;}
            const id=request.payload.collectionId??'collection-a';
            const header={collectionId:id,displayName:id==='collection-a'?'Actual current collection':'Current collection B',entryCount:70};
            const selected=request.payload.collectionId!==undefined;
            const start=request.payload.cursor==='entry-2'?50:0;
            const entries=selected?Array.from({length:start?20:50},(_,index)=>({entryId:(id==='collection-a'?'entry-':'b-entry-')+(start+index),collectionId:id,referenceKind:'file',
              available:true,providerId:'generic',sourceId:'source-1',nativeId:'file-'+(start+index),label:'Authorized file '+(start+index),generation:'generation-1'})):[];
            reply('SESSIONS_RESULT',{...common,type:'collections',metadataRevision:window.resourceChanged?'42':'41',collections:selected?[header]:[header,{collectionId:'collection-b',displayName:'Current collection B',entryCount:70}],entries,
              ...(selected&&start===0?{nextCursor:'entry-2'}:{})});return;
          }
          if(action==='previews-list') {
            reply('SESSIONS_RESULT',{...common,type:'previews',previews:window.resourceMissing?[]:Array.from({length:12},(_,index)=>({
              previewId:'00000000-0000-4000-8000-'+String(index+1).padStart(12,'0'),createdAt:1794960000000,
              recordCount:20,sizeBytes:2000,status:'temporary',savedCopy:false}))});return;
          }
          if(action==='collection-open'||action==='preview-open'||action==='preview-save-as') {
            window.resourceOpen=request.payload;reply('SESSIONS_RESULT',{...common,type:'done',outcome:'shown'});return;
          }
        }
        if(window.continuityFixture) {
          if(request.payload.type==='open') {
            window.continuityOpen=request.payload;
            reply('SESSIONS_RESULT',{...common,type:'done',outcome:'shown'});
          } else if(request.payload.type==='list') {
            if(window.continuityHold) {window.continuityPending=request;return;}
            const base=request.payload.cursor==='page-two'?200:0;
            const page=Array.from({length:80},(_,index)=>({...fixtureRow,nativeId:'continuity-'+(base+index),label:'Continuity session '+(base+index)}));
            reply('SESSIONS_RESULT',{...common,type:'page',enabled:true,sort:request.payload.scope.sort,
              sources:[{...fixtureSource,count:280}],rows:page,...(base===0?{nextCursor:'page-two'}:{})});
          } else reply('SESSIONS_RESULT',{...common,type:'done',outcome:'accepted'});
          return;
        }
        if(request.payload.type==='list') reply('SESSIONS_RESULT',{...common,type:'page',enabled:true,sources:[fixtureSource],rows:[fixtureRow]});
        else if(request.payload.type==='collections-list') reply('SESSIONS_RESULT',{...common,type:'collections',metadataRevision:'1',collections:[],entries:[]});
        else if(request.payload.type==='previews-list') reply('SESSIONS_RESULT',{...common,type:'previews',previews:[]});
        else reply('SESSIONS_RESULT',{...common,type:'done',outcome:'accepted'});
      }
    };
    function Reader({ onNavigator, sessionsOpen, onToggleSessions, invokerVisible, detailOpen, onDetail, queryOpen, onCloseQuery, onHistory }) {
      useEffect(() => { window.receipt.readerMounts++; return () => { window.receipt.readerUnmounts++; }; }, []);
      const [saved, setSaved] = useState(false);
      return <div className="app-shell" style={{padding:16}}>
        <WorkspaceHeader indexedBytes="1000" sizeBytes="1000" indexedRecords="20" validRecords="20" problemRecords="0"
          complete={true} phase="Ready" appendPending={false} rebuildAvailable={false} rebuildBusy={false}
          sessionsVisible={sessionsOpen} detailVisible={detailOpen} detailDisabled={false} onRebuild={() => {}}
          onToggleSessions={onToggleSessions} onToggleDetail={() => onDetail(!detailOpen)}><span>Reader fixture</span></WorkspaceHeader>
        {invokerVisible && <button id="navigator" onClick={onNavigator}>Navigator</button>}
        <input id="reader-selection" aria-label="Reader selection" defaultValue="Selected record 7" />
        <button id="open-detail" onClick={() => onDetail(true)}>Inspect selected record</button>
        <StudioSourceContext status={{status:'temporary',recordCount:20,sizeBytes:1000,savedCopy:saved}}
          onSaveAs={() => { window.receipt.saves++; setSaved(true); }} onOpenHistory={onHistory} />
        {queryOpen && <section id="query-studio" aria-label="Query Studio"><button id="query-close"
          onClick={onCloseQuery} onKeyDown={event => { if(event.key==='Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault(); event.stopPropagation(); onCloseQuery();
          } }}>Close owned Query overlay</button></section>}
        {detailOpen && <div id="detail" role="dialog" aria-label="Selected record"><button id="detail-close"
          onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault(); event.stopPropagation(); onDetail(false);
          } }} onClick={() => onDetail(false)}>Close record detail</button></div>}
        <div style={{overflow:'auto',minWidth:0}}>Existing five-tab reader stays in this slot.</div>
      </div>;
    }
    function Fixture() {
      const [realApp, setRealApp] = useState(false);
      const [realWorkbench, setRealWorkbench] = useState(false);
      const [realAppEpoch, setRealAppEpoch] = useState(0);
      const [standalone, setStandalone] = useState(false);
      const [collectionsFixture, setCollectionsFixture] = useState(false);
      const [sessionsFixture, setSessionsFixture] = useState(false);
      const [drawer, setDrawer] = useState('none');
      const [queryOpen, setQueryOpen] = useState(false);
      const [detailOpen, setDetailOpen] = useState(false);
      const [invokerVisible, setInvokerVisible] = useState(true);
      const openImport = useCallback(() => setDrawer('import'), []);
      const drop = useStudioDrop(studio.onDropIntake, openImport);
      window.showStandalone = window.showResizeStandalone = () => {
        setRealApp(false);setRealWorkbench(false);setSessionsFixture(false);setCollectionsFixture(false);setStandalone(true);
      };
      window.showCollections = () => setCollectionsFixture(true);
      window.showSessions = () => setSessionsFixture(true);
      window.showRealApp = () => setRealApp(true);
      window.showRealWorkbench = () => {setRealApp(false);setRealWorkbench(true);};
      window.remountRealApp = () => setRealAppEpoch(epoch=>epoch+1);
      window.startContinuity = () => {window.continuityFixture=true;setRealApp(true);};
      window.releaseContinuityPage = () => {window.continuityHold=false;window.realHostReply(window.continuityPending);};
      if (realApp) return <App key={realAppEpoch} />;
      if (realWorkbench) return <SessionsWorkbenchApp />;
      if (sessionsFixture) return <SessionsFixture />;
      if (collectionsFixture) return <CollectionFixture />;
      if (standalone) return <Standalone />;
      return <AppShell activeDrawer={drawer} higherOverlayOpen={detailOpen || queryOpen} queryOpen={queryOpen}
        onToggleDrawer={route => { window.receipt.routes.push(route); setDrawer(current => toggleAppDrawer(current,route)); }}
        onCloseDrawer={() => setDrawer('none')}
        onOpenQuery={() => { window.receipt.queries++; setQueryOpen(true); }}
        dropFeedback={<StudioDropFeedback dragging={drop.dragging} notice={drop.notice} onDismiss={drop.clearNotice} />}
        drawerContent={<><StudioDrawers drawer={drawer} studio={studio}
          onOpenNativeNavigator={() => window.receipt.hostActions++} />
          <input id="drawer-input" aria-label="Drawer input" onKeyDown={event => { if (event.altKey) event.preventDefault(); }} />
          <button id="remove-invoker" onClick={() => setInvokerVisible(false)}>Remove header invoker</button>
          <button id="owned-action" onClick={() => window.receipt.hostActions++}>Explicit supplied action</button>
          <div style={{height:1100}}>Bounded fixture content for internal scrolling.</div></>}
        ><Reader onNavigator={() => setDrawer('sessions')} sessionsOpen={drawer !== 'none'}
          onToggleSessions={() => setDrawer(current => current !== 'none' ? 'none' : 'sessions')} invokerVisible={invokerVisible}
          detailOpen={detailOpen} onDetail={setDetailOpen} queryOpen={queryOpen} onCloseQuery={() => setQueryOpen(false)}
          onHistory={() => setDrawer('history')} /></AppShell>;
    }
    function Standalone() {
      const [leftOpen, setLeftOpen] = useState(true); const [rightOpen, setRightOpen] = useState(false);
      return <SessionsWorkbenchLayout leftOpen={leftOpen} rightOpen={rightOpen}
        initialLeftPaneWidth={window.__jsonlViewVscodeApi.getState()?.studioLeftPaneWidth}
        onLeftPaneWidthChange={width=>window.__jsonlViewVscodeApi.setState({...window.__jsonlViewVscodeApi.getState(),studioLeftPaneWidth:width})}
        onToggleLeft={() => setLeftOpen(open => !open)} onToggleRight={() => setRightOpen(open => !open)}
        sessions={<div>Synthetic authorized source</div>} center={<div>Reader center</div>} detail={<div>Synthetic details</div>} />;
    }
    const fixtureSource = {sourceId:'source-1',provider:'codex',label:'Authorized source',generation:'generation-1',count:1,status:'cached',hasMore:false,
      reference:{providerId:'codex',sourceId:'source-1',nativeId:'@source',referenceKind:'source'}};
    const fixtureRow = {sourceId:'source-1',providerId:'codex',generation:'generation-1',nativeId:'session-1',label:'Current session',kind:'session',hasChildren:false};
    const fixtureEntry = {entryId:'entry-1',collectionId:'collection-1',referenceKind:'session',available:true,providerId:'codex',sourceId:'source-1',nativeId:'session-1',
      generation:'generation-1',label:'Current session',displayAlias:'Saved alias'};
    function CollectionFixture() {
      const [state,setState] = useState({collections:[{collectionId:'collection-1',displayName:'Current collection',entryCount:1}],
        entries:[fixtureEntry],selectedCollectionId:'collection-1',metadataRevision:'7',cursors:[undefined],busy:false});
      const [sources,setSources] = useState([fixtureSource]); const [rows,setRows] = useState([fixtureRow]);
      window.revokeCollection = () => {setSources([]);setRows([]);setState(current=>({...current,metadataRevision:'8',entries:[{
        entryId:'entry-1',collectionId:'collection-1',referenceKind:'session',available:false}]}));};
      window.restoreCollection = () => {setSources([fixtureSource]);setRows([fixtureRow]);setState(current=>({...current,metadataRevision:'9',entries:[fixtureEntry]}));};
      window.removeCollectionCandidates = () => {setSources([]);setRows([]);};
      window.setCollectionBusy = busy => setState(current=>({...current,busy}));
      return <div id="collections-fixture"><CollectionsSection state={state} sources={sources} rows={rows}
        onMutation={value=>window.receipt.mutations.push(value)} onPickReference={value=>window.receipt.references.push(value)} onOpen={()=>{}} /></div>;
    }
    function SessionsFixture() {
      const [sources,setSources] = useState([]); const [rows,setRows] = useState([fixtureRow]);
      const [scope,setScope] = useState({provider:'all',sort:'activity'}); const [grant,setGrant] = useState();
      const [epoch,setEpoch] = useState(0); const [leftOpen,setLeftOpen] = useState(true);
      const [options,setOptions] = useState({enabled:true,busy:false,hasNext:false,hasPrevious:false,status:undefined});
      // Only these synthetic Host publications change consent/source projections.
      window.publishSyntheticGrant = () => setGrant({grantId:'grant-1',displayName:'Synthetic Codex',sourceKind:'folder',providerId:'codex'});
      window.publishSyntheticSessions = () => {setGrant(undefined);setSources([fixtureSource,{...fixtureSource,sourceId:'source-2',label:'Second source',generation:'generation-2',hasMore:true,
        reference:{...fixtureSource.reference,sourceId:'source-2'}}]);setRows([fixtureRow,{...fixtureRow,sourceId:'source-2',generation:'generation-2',nativeId:'session-2',label:'Second session'}]);setScope({provider:'all',sort:'activity'});};
      window.revokeSyntheticSessions = () => {setSources([]);setRows([]);};
      window.remountSyntheticTree = () => setEpoch(value=>value+1);
      window.updateSyntheticTree = changes => setOptions(current=>({...current,...changes}));
      window.clearSyntheticRows = () => setRows([]);
      window.publishSyntheticSelectedScope = () => setScope({provider:'codex',sourceId:'source-1',sort:'activity'});
      window.setSyntheticSourceStatus = status => setSources(current=>current.map(source=>({...source,status})));
      return <SessionsWorkbenchLayout leftOpen={leftOpen} rightOpen={false} onToggleLeft={()=>setLeftOpen(open=>!open)} onToggleRight={()=>{}}
        sessions={<div id="sessions-fixture"><StudioSessionsDrawer key={epoch} scope={scope} {...options} sources={sources} rows={rows}
          nested={false} sourceGrant={grant} sourceGrantOperationId="operation-1"
          onScope={next=>{window.receipt.sessionScopes.push(next);setScope(next);}} onAction={action=>window.receipt.sessionActions.push(action)}
          onBranch={(target,cursors)=>window.receipt.sessionBranches.push({target,cursors})}
          onNext={()=>window.receipt.sessionActions.push({type:'test-next-page'})} onPrevious={()=>window.receipt.sessionActions.push({type:'test-previous-page'})}
          onChildren={()=>{}} onRoot={()=>{}} onSourceGrantDismiss={()=>setGrant(undefined)} /></div>}
        center={<div>Open a synthetic session from the compact tree.</div>} detail={<div>No session selected</div>} />;
    }
    createRoot(document.getElementById('fixture-root')).render(<Fixture />);
  ` },
  bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  tsconfig: join(product, 'tsconfig.json'), outfile: join(output, 'fixture.js'),
  metafile: true,
  plugins: [createExecutionIdentityPlugin({ identity })],
});
const productRevision = execFileSync('git',['rev-parse','HEAD'],{cwd:product,encoding:'utf8',windowsHide:true}).trim();
const inputPaths = Object.keys(bundled.metafile.inputs).filter(path => path.replaceAll('\\','/').startsWith('src/'));
inputPaths.push('test/webview/app-shell.dom-smoke.mjs');
const sourceManifest = await Promise.all(inputPaths.sort().map(async path => ({path:path.replaceAll('\\','/'),
  sha256:createHash('sha256').update(await readFile(join(product,path))).digest('hex')})));
const sourceManifestJson = `${JSON.stringify({productRevision,sourceManifest},null,2)}\n`;
await writeFile(join(output,'source-manifest.json'),sourceManifestJson);
const sourceManifestSha256 = createHash('sha256').update(sourceManifestJson).digest('hex');
await writeFile(join(output, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><style>
  :root {--vscode-editor-foreground:#20242c;--vscode-editor-background:#ffffff;--vscode-sideBar-background:#f5f6f8;
    --vscode-sideBar-foreground:#20242c;--vscode-panel-border:#d6d9de;--vscode-focusBorder:#005fb8;
    --vscode-button-foreground:#ffffff;--vscode-button-background:#005fb8;--vscode-toolbar-hoverBackground:#e5e7eb;
    --vscode-list-activeSelectionBackground:#005fb8;--vscode-list-activeSelectionForeground:#ffffff;}
  body {font:13px system-ui;}
  #fixture-root {width:100%;height:100%;overflow:hidden;}
  #detail {position:fixed;inset:100px 20px auto auto;z-index:20;background:var(--vscode-editor-background);border:1px solid var(--vscode-panel-border);padding:24px;}
  .app-shell button,.app-shell input,.studio-drawer-content input,.studio-drawer-content button {max-width:100%;}
  </style><link rel="stylesheet" href="fixture.css"></head><body data-document-id="dom-pane" data-generation="bootstrap" data-page-size="20">
  <div id="fixture-root"></div><script>window.realAppReceipt={sent:[],errors:[]};window.onerror=message=>window.realAppReceipt.errors.push(String(message));
  window.__jsonlViewVscodeApi={getState:()=>JSON.parse(sessionStorage.getItem('synthetic-view-state')||'null')??undefined,
    setState:state=>{sessionStorage.setItem('synthetic-view-state',JSON.stringify(state));return state;},postMessage:message=>{window.realAppReceipt.sent.push(message);
    setTimeout(()=>window.realHostReply?.(message),0);}};window.acquireVsCodeApi=()=>window.__jsonlViewVscodeApi;</script><script src="fixture.js"></script></body></html>`);

const browser = spawn(browserPath, ['--headless=new', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`, 'about:blank'],
{ windowsHide: true, stdio: 'ignore' });
let client;
const checks = [];
const resizeEvidence = [];
const positionEvidence = [];
const until = async (read, timeout = 10_000) => {
  const deadline = performance.now() + timeout;
  let lastError;
  while (performance.now() < deadline) {
    try { const value = await read(); if (value) return value; } catch (error) { lastError = error; }
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error('Timed out waiting for AppShell browser state', { cause: lastError });
};
const evaluate = async (expression) => {
  const result = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.result?.description ?? result.exceptionDetails.text);
  return result.result.value;
};
const paint = () => evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))');
const setViewport = async settings => { await client.send('Emulation.setDeviceMetricsOverride',settings); await paint(); };
const click = async (selector, options) => {
  const point = await domSmokeClickPoint(client, selector, options);
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
};
const drawerIs = (name) => until(() => evaluate(`document.querySelector('.studio-shell').dataset.activeDrawer===${JSON.stringify(name)}`));
const escapeKey = async (options = {}) => evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
  {key:'Escape',bubbles:true,cancelable:true,...${JSON.stringify(options)}}))`);
const record = (name, value) => { assert.ok(value, name); checks.push(name); };
const iconMatches = async (side, expanded, selector = '.workspace-header') => evaluate(`(() => {
  const icon = document.querySelector(${JSON.stringify(selector + ' .layout-glyph-' + side)});
  const button = icon?.closest('button'); const fill = icon && getComputedStyle(icon,'::after');
  return icon?.dataset.expanded===${JSON.stringify(String(expanded))}
    && button?.getAttribute('aria-expanded')===${JSON.stringify(String(expanded))}
    && fill?.opacity===${JSON.stringify(expanded ? '0.3' : '0.18')}; })()`);
const glyphColors = async (selector) => evaluate(`(() => {
  const button=document.querySelector(${JSON.stringify(selector)}); const icon=button.querySelector('.layout-glyph');
  return {foreground:getComputedStyle(icon).color,background:getComputedStyle(button).backgroundColor,
    outline:getComputedStyle(icon).borderColor,fill:getComputedStyle(icon,'::after').backgroundColor}; })()`);
const actualPaneMatches = async (expanded) => await iconMatches('left', expanded) && await evaluate(`(() => {
  const visible = element => Boolean(element && !element.hidden && element.getBoundingClientRect().width>0
    && element.getBoundingClientRect().height>0 && getComputedStyle(element).visibility!=='hidden');
  const drawer=visible(document.querySelector('#studio-drawer'));
  const querySlot=document.querySelector('.studio-query-slot');
  const query=querySlot?.dataset.docked==='true' && visible(querySlot) && visible(document.querySelector('#query-studio'));
  return (drawer || query)===${expanded} && document.querySelector('.studio-shell').dataset.drawerOpen===${JSON.stringify(String(expanded))};
})()`);
const continuityOnly = process.argv.includes('--continuity-only');
const workspaceOnly = process.argv.includes('--workspace-only');
const operationsOnly = process.argv.includes('--operations-only');
const standaloneResourcesOnly = process.argv.includes('--standalone-resources-only');
const standaloneLayoutOnly = process.argv.includes('--standalone-layout-only');
const documentLayoutOnly = process.argv.includes('--document-layout-only');
const readerGeometryOnly = process.argv.includes('--reader-geometry-only');
const programmaticControl = process.argv.includes('--programmatic-control');
const workbenchPanes = async (left,right) => await iconMatches('left',left,'.sessions-workbench > .studio-workspace-tabs')
  && await iconMatches('right',right,'.sessions-workbench > .studio-workspace-tabs') && await evaluate(`(() => {
    const left=document.querySelector('#sessions-workbench-left'),right=document.querySelector('#sessions-workbench-detail');
    return left.hidden===${!left}&&left.inert===${!left}&&right.hidden===${!right}&&right.inert===${!right};})()`);
const workbenchCloseHit = side => evaluate(`(() => {
  const button=document.querySelector('#sessions-workbench-${side} [aria-label="${side === 'left' ? 'Close Agent Sessions pane' : 'Close Inspector'}"]');
  const r=button.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=0&&r.right<=innerWidth
    && button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})()`);
async function checkStandalonePaneArbitration() {
  await setViewport({width:360,height:800,deviceScaleFactor:1,mobile:false});
  await evaluate(`(()=>{document.body.dataset.generation='a'.repeat(32);sessionStorage.removeItem('synthetic-view-state');window.showRealWorkbench();})()`);
  await until(()=>evaluate(`Boolean(document.querySelector('.sessions-workbench'))`));
  await evaluate(`window.dispatchEvent(new MessageEvent('message',{data:{type:'SESSIONS_WORKBENCH_STATE',protocolVersion:1,generation:'a'.repeat(32),active:true,visible:true}}))`);
  await until(()=>workbenchPanes(true,false));
  record('actual workbench starts with only the hittable Sessions pane at 360',await workbenchCloseHit('left'));
  await click('.sessions-workbench > .studio-workspace-tabs .detail-layout-action');await until(()=>workbenchPanes(false,true));
  record('actual workbench last-open intent exposes metadata and its close button at 360',await workbenchCloseHit('detail'));
  const narrowShot=await client.send('Page.captureScreenshot',{format:'png'});
  await writeFile(join(output,'actual-workbench-360.png'),Buffer.from(narrowShot.data,'base64'));
  await click('#sessions-workbench-detail [aria-label="Close Inspector"]');await until(()=>workbenchPanes(false,false));
  record('actual workbench explicit metadata close leaves both panes closed',await workbenchPanes(false,false));
  await click('.sessions-workbench > .studio-workspace-tabs .navigator-action');await until(()=>workbenchPanes(true,false));
  await click('#sessions-workbench-left .sessions-workbench-pane-heading button');await until(()=>workbenchPanes(false,false));
  record('actual workbench explicit Sessions close does not reopen metadata',await workbenchPanes(false,false));
  await setViewport({width:1280,height:800,deviceScaleFactor:1,mobile:false});
  await click('.sessions-workbench > .studio-workspace-tabs .navigator-action');await click('.sessions-workbench > .studio-workspace-tabs .detail-layout-action');
  await until(()=>workbenchPanes(true,true));
  record('actual workbench retains independent hittable panes at 1280',await workbenchCloseHit('left')&&await workbenchCloseHit('detail')
    && await evaluate('document.body.scrollWidth===innerWidth'));
  const wideShot=await client.send('Page.captureScreenshot',{format:'png'});
  await writeFile(join(output,'actual-workbench-1280.png'),Buffer.from(wideShot.data,'base64'));
  const edge=await evaluate(`(()=>{const pane=document.querySelector('#sessions-workbench-left'),r=pane.getBoundingClientRect();
    return {x:r.right-1,y:r.top+180};})()`);
  await client.send('Input.dispatchMouseEvent',{type:'mouseMoved',...edge});
  await client.send('Input.dispatchMouseEvent',{type:'mousePressed',...edge,button:'left',clickCount:1});await paint();
  await client.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:edge.x+220,y:edge.y,button:'left',buttons:1});await paint();
  await client.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:edge.x+220,y:edge.y,button:'left',clickCount:1});await paint();
  record('actual workbench trusted drag saves a 492px preference before a passive resize',await evaluate(`document.querySelector('.sessions-workbench').dataset.leftPreferredWidth==='492'
    && document.querySelector('#sessions-workbench-left').getBoundingClientRect().width===492`));
  await setViewport({width:800,height:800,deviceScaleFactor:1,mobile:false});await paint();
  const compact=await evaluate(`(()=>{const shell=document.querySelector('.sessions-workbench'),pane=document.querySelector('#sessions-workbench-left'),
    right=document.querySelector('#sessions-workbench-detail'),center=document.querySelector('.sessions-workbench-center'),sash=document.querySelector('.studio-left-splitter');
    const p=pane.getBoundingClientRect(),r=right.getBoundingClientRect(),c=center.getBoundingClientRect();
    return {left:p.width,leftRight:p.right,right:r.width,rightLeft:r.left,uncoveredCenter:r.left-c.left,
      preferred:Number(shell.dataset.leftPreferredWidth),sash:document.elementFromPoint(p.right-1,p.top+180)===sash,
      centerHit:center.contains(document.elementFromPoint((p.right+r.left)/2,c.top+180)),body:document.body.scrollWidth};})()`);
  await writeFile(join(output,'actual-workbench-800-budget.json'),JSON.stringify(compact,null,2));
  record('actual workbench reserves the visible 800px metadata overlay and keeps both pane controls and center usable',compact.left===220&&compact.right===300
    &&compact.leftRight<=compact.rightLeft&&compact.uncoveredCenter>=240&&compact.preferred===492&&compact.sash&&compact.centerHit&&compact.body===800
    &&await workbenchPanes(true,true)&&await workbenchCloseHit('left')&&await workbenchCloseHit('detail'));
  const compactShot=await client.send('Page.captureScreenshot',{format:'png'});
  await writeFile(join(output,'actual-workbench-800.png'),Buffer.from(compactShot.data,'base64'));
  await setViewport({width:1280,height:800,deviceScaleFactor:1,mobile:false});await paint();
  record('actual workbench restores its 492px preference when wide room returns',await evaluate(`document.querySelector('.sessions-workbench').dataset.leftPreferredWidth==='492'
    && document.querySelector('#sessions-workbench-left').getBoundingClientRect().width===492`));
}
async function checkDocumentPaneControls() {
  await setViewport({width:1280,height:800,deviceScaleFactor:1,mobile:false});
  await evaluate(`(()=>{sessionStorage.removeItem('synthetic-view-state');window.showRealApp();})()`);
  await until(()=>evaluate(`Boolean(document.querySelector('[data-row-ordinal="0"] [role="gridcell"]'))`));
  await click('[data-row-ordinal="0"] [role="gridcell"]');
  await until(()=>evaluate(`Boolean(document.querySelector('#record-detail'))`));
  await click('.workspace-header .navigator-action');await drawerIs('sessions');
  await evaluate(`(()=>{window.documentLayoutRef=JSON.stringify(window.realAppReceipt.sent.filter(request=>request.type==='GET_DETAIL').at(-1).payload.ref);
    window.documentPaneTrace=[];document.addEventListener('pointerdown',event=>window.documentPaneTrace.push({phase:'capture',
      target:event.target.outerHTML.slice(0,600),trusted:event.isTrusted,detail:Boolean(document.querySelector('#record-detail'))}),true);})()`);
  await setViewport({width:360,height:800,deviceScaleFactor:1,mobile:false});await paint();
  const geometry=await evaluate(`(()=>{const pane=document.querySelector('#studio-drawer'),separator=document.querySelector('.studio-left-splitter');
    const close=document.querySelector('[aria-label="Close studio drawer"]'),p=pane.getBoundingClientRect(),c=close.getBoundingClientRect();
    return {width:p.width,x:p.right-1,y:p.top+Math.min(180,p.height/2),close:close.contains(document.elementFromPoint(c.x+c.width/2,c.y+c.height/2)),
      sash:document.elementFromPoint(p.right-1,p.top+Math.min(180,p.height/2))===separator};})()`);
  record('actual Document keeps the left close button and resize edge reachable with row detail open at 360',geometry.close&&geometry.sash
    && await iconMatches('left',true)&&await iconMatches('right',true));
  await client.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:geometry.x,y:geometry.y});
  await client.send('Input.dispatchMouseEvent',{type:'mousePressed',x:geometry.x,y:geometry.y,button:'left',clickCount:1});
  await evaluate(`window.documentPaneTrace.push({phase:'after-left-press',detail:Boolean(document.querySelector('#record-detail'))});true`);
  await client.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:geometry.x-20,y:geometry.y,button:'left',buttons:1});
  await client.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:geometry.x-20,y:geometry.y,button:'left',clickCount:1});await paint();
  record('actual Document trusted left resize preserves selected record and detail state at 360',await evaluate(`Math.abs(document.querySelector('#studio-drawer').getBoundingClientRect().width-(${geometry.width}-20))<2
    && JSON.stringify(window.realAppReceipt.sent.filter(request=>request.type==='GET_DETAIL').at(-1).payload.ref)===window.documentLayoutRef
    && Boolean(document.querySelector('#record-detail:not([hidden])'))`)&&await iconMatches('left',true)&&await iconMatches('right',true));
  await click('[aria-label="Close studio drawer"]');await drawerIs('none');
  record('actual Document left close preserves row detail and its header glyph',await iconMatches('left',false)&&await iconMatches('right',true));
  await setViewport({width:1280,height:800,deviceScaleFactor:1,mobile:false});await click('.workspace-header .navigator-action');await drawerIs('sessions');
  record('actual Document exposes independent left and detail close controls at 1280',await evaluate(`['Close studio drawer','Close detail'].every(label=>{
    const button=document.querySelector('[aria-label="'+label+'"]'),r=button.getBoundingClientRect();return r.width>0&&r.height>0
      && button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})&&document.body.scrollWidth===innerWidth`));
  const detailGeometry=await evaluate(`(()=>{const splitter=document.querySelector('.detail-splitter[aria-controls="record-detail"]'),r=splitter.getBoundingClientRect();
    return {width:document.querySelector('#record-detail').getBoundingClientRect().width,x:r.x+r.width/2,y:r.y+Math.min(180,r.height/2),
      hit:document.elementFromPoint(r.x+r.width/2,r.y+Math.min(180,r.height/2))===splitter};})()`);
  record('actual Document exposes the right detail divider at its visible edge',detailGeometry.hit);
  await client.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:detailGeometry.x,y:detailGeometry.y});
  await client.send('Input.dispatchMouseEvent',{type:'mousePressed',x:detailGeometry.x,y:detailGeometry.y,button:'left',clickCount:1});
  await client.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:detailGeometry.x-20,y:detailGeometry.y,button:'left',buttons:1});
  await client.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:detailGeometry.x-20,y:detailGeometry.y,button:'left',clickCount:1});await paint();
  record('actual Document trusted right detail resize preserves both pane states and selected record',await evaluate(`Math.abs(document.querySelector('#record-detail')?.getBoundingClientRect().width-(${detailGeometry.width}+20))<2
    && JSON.stringify(window.realAppReceipt.sent.filter(request=>request.type==='GET_DETAIL').at(-1).payload.ref)===window.documentLayoutRef`)
    &&await iconMatches('left',true)&&await iconMatches('right',true));
  await click('.studio-reader .page-controls .page-cursor');await paint();
  record('Document native reader outside click keeps detail open',await evaluate(`Boolean(document.querySelector('#record-detail'))`)&&await iconMatches('right',true));
  await click('#record-detail [aria-label="Close detail"]');await until(()=>evaluate(`!document.querySelector('#record-detail')`));
  await click('.workspace-header .detail-layout-action');await until(()=>evaluate(`Boolean(document.querySelector('#record-detail'))`));
  await click('#record-detail [role="tab"]');
  await client.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await client.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await paint();
  record('Document trusted Escape still closes reopened detail without closing Sessions',!await evaluate(`Boolean(document.querySelector('#record-detail'))`)
    &&await iconMatches('right',false)&&await iconMatches('left',true));
  await writeFile(join(output,'document-pane-evidence.json'),JSON.stringify({narrow:geometry,right:detailGeometry,checks,trace:await evaluate('window.documentPaneTrace')},null,2));
}
async function checkStandaloneResourceRequests() {
  await evaluate(`(()=>{document.body.dataset.generation='a'.repeat(32);window.workbenchHeld=[];
    sessionStorage.setItem('synthetic-view-state',JSON.stringify({studioWorkspaceRoute:'collections'}));window.showRealWorkbench();})()`);
  await until(()=>evaluate(`Boolean(document.querySelector('.sessions-workbench'))`));
  await evaluate(`window.dispatchEvent(new MessageEvent('message',{data:{type:'SESSIONS_WORKBENCH_STATE',protocolVersion:1,generation:'a'.repeat(32),active:true,visible:true}}))`);
  await until(()=>evaluate(`document.querySelectorAll('.sessions-workbench [aria-label="Collections list"] button').length===2`));
  await evaluate(`(()=>{window.holdWorkbenchCollections=true;const buttons=document.querySelectorAll('.sessions-workbench [aria-label="Collections list"] button');buttons[0].click();buttons[1].click();})()`);
  await until(()=>evaluate(`window.workbenchHeld.length===2`));
  await evaluate(`(()=>{window.holdWorkbenchCollections=false;window.realHostReply(window.workbenchHeld[1]);window.realHostReply(window.workbenchHeld[0]);})()`);await paint();
  record('standalone reversed B then retired A replies keep the latest collection and rows',await evaluate(`document.querySelector('.sessions-workbench .studio-collections-section h3').textContent==='Collection B'
    && document.querySelector('.sessions-workbench [data-studio-resource-item]').dataset.studioResourceItem==='collection-b-entry'`));
  await evaluate(`[...document.querySelectorAll('.sessions-workbench button')].find(button=>button.textContent==='Back to collections').click()`);
  await until(()=>evaluate(`document.querySelectorAll('.sessions-workbench [aria-label="Collections list"] button').length===2`));
  await evaluate(`window.realHostReply(window.workbenchHeld[0])`);await paint();
  record('standalone retired entry page cannot overwrite the later global collection headers',await evaluate(`document.querySelectorAll('.sessions-workbench [aria-label="Collections list"] button').length===2
    && document.querySelectorAll('.sessions-workbench [data-studio-resource-item]').length===0`));
  await evaluate(`(()=>{const last=window.realAppReceipt.sent.filter(request=>request.type==='SESSIONS_WORKBENCH_REQUEST').at(-1);
    window.realHostReply({...last,requestId:'unknown-retired',payload:{...last.payload,type:'connect'}});})()`);await paint();
  record('standalone unowned grant replies cannot navigate away from a resource',await evaluate(`document.querySelector('#studio-workspace-tab-collections').getAttribute('aria-selected')==='true'`));
  await click('.sessions-workbench [aria-label="Collections list"] button');
  await until(()=>evaluate(`Boolean(document.querySelector('.sessions-workbench [data-studio-resource-item] .studio-resource-open'))`));
  await evaluate(`(()=>{window.beforeWorkbenchHeld=window.workbenchHeld.length;window.holdWorkbenchCollections=true;window.holdWorkbenchOpen=true;
    [...document.querySelectorAll('.sessions-workbench .studio-collections-section button')].find(button=>button.textContent==='Next page').click();
    document.querySelector('.sessions-workbench [data-studio-resource-item] .studio-resource-open').click();})()`);
  await until(()=>evaluate(`Boolean(window.heldWorkbenchOpen)&&window.workbenchHeld.length>window.beforeWorkbenchHeld`));
  await evaluate(`(()=>{window.beforeWorkbenchChanged=window.realAppReceipt.sent.length;
    window.dispatchEvent(new MessageEvent('message',{data:{type:'SESSIONS_WORKBENCH_CHANGED',protocolVersion:1,generation:'a'.repeat(32)}}));
    const old=window.workbenchHeld.at(-1);window.dispatchEvent(new MessageEvent('message',{data:{type:'SESSIONS_WORKBENCH_REPLY',
      protocolVersion:1,generation:old.generation,requestId:old.requestId,payload:{version:1,revision:old.payload.revision,type:'done',outcome:'unavailable'}}}));})()`);await paint();
  record('standalone ignores old projection DONE while an explicit open blocks the invalidated refresh',await evaluate(`document.querySelector('.sessions-workbench #studio-new-collection').disabled
    && !document.querySelector('.sessions-workbench .studio-collections-section [role="status"]')
    && window.realAppReceipt.sent.length===window.beforeWorkbenchChanged`));
  await evaluate(`(()=>{window.holdWorkbenchOpen=false;window.holdWorkbenchCollections=false;window.realHostReply(window.heldWorkbenchOpen);})()`);
  await until(()=>evaluate(`document.querySelector('.sessions-workbench .studio-collections-section h3').textContent==='Collection A'
    && Boolean(document.querySelector('.sessions-workbench [data-studio-resource-item="collection-a-entry"]'))
    && !document.querySelector('.sessions-workbench #studio-new-collection').disabled`));
  record('standalone refreshes current collections after the owned open settles without replaying it',await evaluate(`!document.querySelector('.sessions-workbench .studio-collections-section [role="status"]')
    && window.realAppReceipt.sent.filter(request=>request.type==='SESSIONS_WORKBENCH_REQUEST'&&request.payload.type==='collection-open').length===1
    && window.realAppReceipt.sent.slice(window.beforeWorkbenchChanged).some(request=>request.payload.type==='collections-list')`));
  await click('#studio-workspace-tab-previews');
  await until(()=>evaluate(`[...document.querySelectorAll('.sessions-workbench button')].some(button=>button.textContent==='Add as source')`));
  await evaluate(`[...document.querySelectorAll('.sessions-workbench button')].find(button=>button.textContent==='Add as source').click()`);
  await until(()=>evaluate(`document.querySelector('#studio-workspace-tab-sessions').getAttribute('aria-selected')==='true'
    && document.querySelector('#sessions-workbench-left').textContent.includes('Selected provider source')`));
  record('standalone preview source intake exposes its existing Host confirmation in Sessions',await evaluate(`document.querySelector('#sessions-workbench-left').getBoundingClientRect().width>0
    && !window.realAppReceipt.sent.some(request=>request.type==='SESSIONS_WORKBENCH_REQUEST'&&request.payload.type==='source-grant-confirm')`));
}
async function checkContinuity() {
  const act = script => evaluate('(()=>{'+script+'})()');
  await act('window.startContinuity()');
  await until(() => evaluate('Boolean(document.querySelector(".app-shell"))'));
  for (const activation of ['click', 'keyboard', 'hidden-pane', 'user-input']) {
    await act(`delete document.body.dataset.sessionNavigation;window.continuityHold=false;window.continuityPending=undefined;
      sessionStorage.removeItem('synthetic-view-state');window.remountRealApp();`);
    await drawerIs('none');
    await act(`window.realBroadcast('OPEN_EMBEDDED_SESSIONS',{version:1})`);
    await drawerIs('sessions');
    await until(() => evaluate(`document.querySelector('[title="Open session in JsonlView"]')?.textContent==='Continuity session 0'`));
    await act(`const sort=document.querySelector('#studio-session-sort');sort.value='title';sort.dispatchEvent(new Event('change',{bubbles:true}))`);
    await until(() => evaluate(`!document.querySelector('.studio-tree-paging button:last-child').disabled`));
    await act(`document.querySelector('.studio-tree-paging button:last-child').click();true`);
    await until(() => evaluate(`document.querySelector('[title="Open session in JsonlView"]')?.textContent==='Continuity session 200'`));
    await act(`document.querySelector('[data-session-tree-item="provider:claude"] button').click();
      const viewport=document.querySelector('[data-session-tree-viewport]');
      const target=document.querySelectorAll('.studio-tree-session')[20];
      viewport.scrollTop+=target.getBoundingClientRect().top-viewport.getBoundingClientRect().top-70;true`);
    await paint();
    await act(`window.continuityOpen=undefined;const viewport=document.querySelector('[data-session-tree-viewport]');
      const bounds=viewport.getBoundingClientRect();const row=[...document.querySelectorAll('.studio-tree-session')].find(e=>{
        const r=e.getBoundingClientRect();return r.top>bounds.top+30&&r.bottom<bounds.bottom-10;});
      if(!row)throw new Error('Expected an in-view session');window.continuitySourceRow=row;window.continuitySourceScroll=viewport.scrollTop;
      ${activation === 'keyboard' ? "row.focus({preventScroll:true});row.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));" : "row.querySelector('[title=\"Open session in JsonlView\"]').click();"}true`);
    await until(() => evaluate('Boolean(window.continuityOpen?.presentation?.tree?.anchor)'));
    record(activation+' captures the in-view anchor, page and branch choice', await evaluate(`window.continuityOpen.presentation.tree.cursors.at(-1)==='page-two'
      && window.continuityOpen.presentation.tree.branches['provider:claude']===false
      && window.continuityOpen.scope.sort==='title'
      && document.querySelector('[data-session-tree-viewport]').scrollTop===window.continuitySourceScroll`));
    await act(`window.continuityHold=true;const open=window.continuityOpen;const {leftPaneWidth}=open.presentation;
      window.continuityPresentation={section:'sessions',leftPaneWidth,scope:open.scope,tree:{...open.presentation.tree,selected:open.selected}};
      document.body.dataset.generation='g1';document.body.dataset.sessionNavigation=JSON.stringify({
        intentId:'continuity-${activation}',expiresAt:Date.now()+5000,documentId:'dom-pane',generation:'g1',
        presentation:{section:'sessions',leftPaneWidth,scope:open.scope},treePending:true});
      sessionStorage.setItem('synthetic-view-state',JSON.stringify({studioActiveDrawer:'history',studioLeftPaneWidth:410,query:'own B draft'}));
      window.remountRealApp();true`);
    await until(() => evaluate(`document.querySelector('.studio-session-tree [role="tree"]')?.hidden===true`));
    await paint();
    record(activation+' target first tree frame is neutral and preserves reader focus', await evaluate(`document.querySelector('.studio-session-tree').textContent.includes('Restoring Sessions position')
      && document.querySelector('.studio-tree-paging').hidden
      && document.activeElement.getAttribute('aria-label')!=='Close studio drawer'`));
    await evaluate(`window.realBroadcast('OPEN_EMBEDDED_SESSIONS',{version:1,intentId:'continuity-${activation}',presentation:window.continuityPresentation});true`);
    await until(() => evaluate(`window.continuityPending?.payload.cursor==='page-two'`));
    if (activation === 'hidden-pane') {
      await evaluate('window.hiddenPending=window.continuityPending;true');
      await click('[aria-label="MCP Operations"]'); await paint();
      await evaluate('window.realHostReply(window.hiddenPending);true'); await paint();
      record('hidden Sessions geometry cannot consume a delayed page restoration',await evaluate(`document.querySelector('[data-session-tree-viewport]').clientHeight===0
        && document.querySelector('[data-session-tree-viewport]').scrollTop===0`));
      await click('[aria-label="Agent Sessions"]');
      await until(()=>evaluate(`window.continuityPending!==window.hiddenPending&&window.continuityPending?.payload.cursor==='page-two'`));
    }
    if (activation === 'user-input') {
      await evaluate(`document.querySelector('[data-session-tree-viewport]').dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:-30}));true`);
      await until(() => evaluate(`!document.querySelector('.studio-session-tree [role="tree"]').hidden`));
    }
    await act(`window.continuityFrames=[];window.continuitySample=true;
      function frame(){if(!window.continuitySample)return;const tree=document.querySelector('.studio-session-tree [role="tree"]');
        if(tree&&!tree.hidden){const viewport=document.querySelector('[data-session-tree-viewport]');
          const anchor=window.continuityPresentation.tree.anchor;const row=[...tree.querySelectorAll('[data-session-tree-item]')].find(e=>e.dataset.sessionTreeItem===anchor.id);
          window.continuityFrames.push({offset:row?.querySelector('.studio-tree-content').getBoundingClientRect().top-viewport.getBoundingClientRect().top,
            current:tree.querySelector('[aria-current="true"]')?.dataset.sessionTreeItem,scroll:viewport.scrollTop});}requestAnimationFrame(frame);}
      requestAnimationFrame(frame);window.releaseContinuityPage();true`);
    await until(() => evaluate(`Boolean(document.querySelector('.studio-tree-session[aria-current="true"]'))`));
    await paint();
    await evaluate('window.continuitySample=false;true');
    record(activation+' restores selected row separately from reader focus', await evaluate(`document.querySelector('.studio-tree-session[aria-current="true"] [title="Open session in JsonlView"]').textContent.includes(
      window.continuityPresentation.tree.selected.nativeId.replace('continuity-',''))
      && document.activeElement.getAttribute('aria-label')!=='Close studio drawer'`));
    if (activation === 'user-input') {
      record('local scroll before the delayed page prevents late anchor restoration', await evaluate(`document.querySelector('[data-session-tree-viewport]').scrollTop<50`));
    } else {
      record(activation+' first real tree frame restores viewport offset', await evaluate(`window.continuityFrames.length>0
        && window.continuityFrames.every(frame=>Math.abs(frame.offset-window.continuityPresentation.tree.anchor.offset)<2)`));
      await evaluate('window.continuityMountedTree=document.querySelector(".studio-session-tree");window.continuitySettledScroll=document.querySelector("[data-session-tree-viewport]").scrollTop;true');
      await click('[aria-label="Reader diagnostics"]'); await drawerIs('diagnostics');
      await click('[aria-label="Agent Sessions"]'); await drawerIs('sessions'); await paint();
      record(activation+' Sessions pane switch keeps its tree and scroll', await evaluate(`document.querySelector('.studio-session-tree')===window.continuityMountedTree
        && Math.abs(document.querySelector('[data-session-tree-viewport]').scrollTop-window.continuitySettledScroll)<2`));
      await click('[aria-label="Close studio drawer"]'); await drawerIs('none');
      await click('[aria-label="Agent Sessions"]'); await drawerIs('sessions'); await paint();
      record(activation+' close and reopen keep its tree and scroll', await evaluate(`document.querySelector('.studio-session-tree')===window.continuityMountedTree
        && Math.abs(document.querySelector('[data-session-tree-viewport]').scrollTop-window.continuitySettledScroll)<2`));
    }
  }
}
async function checkOperationsNavigation() {
  await evaluate(`sessionStorage.setItem('synthetic-view-state',JSON.stringify({studioActiveDrawer:'sessions'}));window.showRealApp()`);
  const operationsRail = 'nav[aria-label="Studio commands"] button[aria-label="Operations"]';
  const operationsMenu = '[role="tablist"][aria-label="Operations sections"]';
  await until(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(operationsRail)}))`));
  await click(operationsRail);
  await drawerIs('operations');
  await click('#native-operations-tab-metrics');
  await paint();
  const detailLinked = section => `(() => {
    const tab = document.getElementById(${JSON.stringify('native-operations-tab-' + section)});
    if (!tab) return false;
    const panel = document.getElementById(tab.getAttribute('aria-controls'));
    return tab.getAttribute('aria-selected')==='true' && panel.getAttribute('aria-labelledby')===tab.id
      && !panel.closest('[hidden], [inert]') && panel.getBoundingClientRect().height>0;
  })()`;
  const metricsLinked = detailLinked('metrics');
  record('Operations menu click selects its visible detail panel', await evaluate(metricsLinked));
  await click('nav[aria-label="Studio commands"] button[aria-label="Collections"]');
  await paint();
  const operationsInactive = `!document.querySelector(${JSON.stringify(operationsMenu)})
    && Boolean(document.querySelector('#studio-workspace-panel-operations')?.closest('[hidden], [inert]'))`;
  record('switching via the rail removes the Operations menu and hides its detail', await evaluate(operationsInactive));
  await click('#studio-workspace-tab-operations');
  await drawerIs('operations');
  record('returning through the workspace tab restores the matching selection', await evaluate(metricsLinked));
  await click('[aria-label="Close studio drawer"]');
  await drawerIs('none');
  await until(() => evaluate('window.__jsonlViewVscodeApi.getState()?.studioOperationsDrawerOpen===false'));
  await evaluate(`window.dispatchEvent(new PageTransitionEvent('pagehide'));true`);
  record('pagehide persists the closed Operations menu and Sessions preference', await evaluate(`window.__jsonlViewVscodeApi.getState()?.studioOperationsDrawerOpen===false
    && window.__jsonlViewVscodeApi.getState()?.studioActiveDrawer==='sessions'`));
  await evaluate('window.remountRealApp()');
  await until(() => evaluate(`document.querySelector('#studio-workspace-tab-operations')?.getAttribute('aria-selected')==='true'`));
  record('own-view reconstruction keeps the Operations detail active with its menu closed', await evaluate(`!document.querySelector(${JSON.stringify(operationsMenu)})
    && Boolean(document.querySelector('#studio-workspace-panel-operations:not([hidden])'))`));
  await click('#studio-workspace-tab-collections');
  await click('#studio-workspace-tab-operations');
  await drawerIs('none');
  record('workspace tab navigation preserves deliberate Operations drawer closure', await evaluate(`!document.querySelector(${JSON.stringify(operationsMenu)})
    && Boolean(document.querySelector('#studio-workspace-panel-operations:not([hidden])'))`));
  await click(operationsRail);
  await drawerIs('operations');
  await click('#native-operations-tab-metrics');
  await click('[aria-label="Close studio drawer"]');
  await drawerIs('none');
  await click('[aria-label="Close Operations workspace"]');
  await paint();
  record('closing Operations removes its menu and active detail', await evaluate(`!document.querySelector(${JSON.stringify(operationsMenu)})
    && !document.querySelector('#studio-workspace-panel-operations:not([hidden])')`));
  await click(operationsRail);
  await drawerIs('operations');
  record('Operations rail reopens the closed workspace with its matching Metrics detail', await evaluate(metricsLinked));
  await click('[aria-label="Close studio drawer"]');
  await drawerIs('none');
  await click('nav[aria-label="Studio commands"] button[aria-label="Configuration"]');
  await drawerIs('operations');
  record('Configuration rail opens its matching Operations detail', await evaluate(detailLinked('configuration')));
}

async function checkWorkspaceTabs() {
  const act = script => evaluate('(()=>{'+script+'})()');
  const shot = async name => client.send('Page.captureScreenshot',{format:'png'}).then(result=>writeFile(join(output,name+'.png'),Buffer.from(result.data,'base64')));
  await act(`delete document.body.dataset.sessionNavigation;window.continuityFixture=false;window.resourceFixture=true;document.body.dataset.pageSize='80';
    window.seedWorkspaceRoute=(state,route)=>({...state,studioWorkspaceRoute:route,
      studioWorkspaceTabState:{version:1,pinned:[],...state.studioWorkspaceTabState,
        opened:[...new Set(['document',...(state.studioWorkspaceTabState?.opened??[]),route])],active:route}});
    sessionStorage.removeItem('synthetic-view-state');window.showRealApp();`);
  await until(() => evaluate('Boolean(document.querySelector(".app-shell"))'));
  await until(() => evaluate('document.querySelectorAll(".data-grid-row[data-row-ordinal]").length>0'));
  await act(`window.retainedReader=document.querySelector('.studio-reader');window.retainedApp=document.querySelector('.app-shell');
    document.querySelector('[role="row"][data-row-ordinal="0"] [role="gridcell"]').click();true`);
  await until(() => evaluate('Boolean(document.querySelector("#record-detail"))'));
  await act(`window.retainedDetail=document.querySelector('#record-detail');
    document.querySelector('[aria-label="Resize record detail"]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}));`);
  await paint();
  await act(`window.retainedGrid=document.querySelector('[aria-label="JSONL records"]');window.readerGeometryTrace=[];
    window.retainedGrid.addEventListener('scroll',()=>window.readerGeometryTrace.push({type:'scroll',time:performance.now(),top:window.retainedGrid.scrollTop,width:window.retainedGrid.clientWidth,height:window.retainedGrid.clientHeight}));
    window.readerGeometryObserver=new ResizeObserver(()=>window.readerGeometryTrace.push({type:'resize',time:performance.now(),top:window.retainedGrid.scrollTop,width:window.retainedGrid.clientWidth,height:window.retainedGrid.clientHeight}));
    window.readerGeometryObserver.observe(window.retainedGrid);
    window.detailPreference=window.__jsonlViewVscodeApi.getState().detailWidth;
    window.selectedRecord=JSON.stringify(window.realAppReceipt.sent.filter(message=>message.type==='GET_DETAIL').at(-1).payload.ref);`);
  const wheelPoint=await evaluate(`(()=>{const r=window.retainedGrid.getBoundingClientRect();return{x:r.left+Math.min(200,r.width/2),y:r.top+Math.min(250,r.height/2)};})()`);
  if (programmaticControl) await act(`window.retainedGrid.scrollTop=220;window.retainedGrid.dispatchEvent(new Event('scroll'));`);
  else await client.send('Input.dispatchMouseEvent',{type:'mouseWheel',...wheelPoint,deltaX:0,deltaY:220});
  await until(()=>evaluate('window.retainedGrid.scrollTop>100&&window.readerGeometryTrace.some(item=>item.type===\'scroll\'&&item.top>100)'));
  await paint();
  await act(`window.readerScroll=window.retainedGrid.scrollTop;
    window.readerColumns=[...document.querySelectorAll('[role="columnheader"][data-column-id]')].map(item=>Math.round(item.getBoundingClientRect().width));`);
  record('reader geometry setup starts from a nonzero scroll on the retained actual grid',await evaluate('window.readerScroll>100&&window.retainedGrid===document.querySelector(\'[aria-label="JSONL records"]\')'));
  await shot('workspace-document-detail');
  await click('#studio-workspace-tab-collections'); await paint();
  record('Collections activates an independent center tab with the retained reader hidden', await evaluate(`document.querySelector('#studio-workspace-tab-collections').getAttribute('aria-selected')==='true'
    && window.retainedReader===document.querySelector('.studio-reader') && window.retainedReader.hidden && window.retainedReader.getBoundingClientRect().width===0
    && window.retainedGrid.clientHeight===0 && window.retainedGrid.clientWidth===0`));
  await click('#studio-workspace-tab-document'); await paint();
  record('hidden zero width does not clear the selected record or detail preference', await evaluate(`document.querySelector('#record-detail')===window.retainedDetail
    && document.querySelector('.studio-reader')===window.retainedReader && !window.retainedReader.hidden
    && window.__jsonlViewVscodeApi.getState().detailWidth===window.detailPreference
    && Number(document.querySelector('[aria-label="Resize record detail"]').getAttribute('aria-valuenow'))===window.detailPreference
    && JSON.stringify(window.realAppReceipt.sent.filter(message=>message.type==='GET_DETAIL').at(-1).payload.ref)===window.selectedRecord`));
  await writeFile(join(output,'reader-geometry.json'),JSON.stringify(await evaluate(`({before:window.readerScroll,after:window.retainedGrid.scrollTop,
    beforeColumns:window.readerColumns,afterColumns:[...document.querySelectorAll('[role="columnheader"][data-column-id]')].map(item=>Math.round(item.getBoundingClientRect().width)),trace:window.readerGeometryTrace})`),null,2));
  await act('window.readerGeometryObserver.disconnect();');
  await act(`window.readerGeometryPreserved=window.readerScroll>100
    && Math.abs(window.retainedGrid.scrollTop-window.readerScroll)<2
    && window.readerColumns.length>0 && window.readerColumns.every(width=>width>0)
    && JSON.stringify([...document.querySelectorAll('[role="columnheader"][data-column-id]')].map(item=>Math.round(item.getBoundingClientRect().width)))===JSON.stringify(window.readerColumns);`);
  if (readerGeometryOnly) {
    record('reader geometry control records its actual outcome',await evaluate('typeof window.readerGeometryPreserved===\'boolean\''));
    await writeFile(join(output,'reader-input-control.json'),JSON.stringify({input:programmaticControl?'programmatic-unarmed':'trusted-wheel',preserved:await evaluate('window.readerGeometryPreserved')},null,2));
    return;
  }
  await click('[aria-label="Import & Paste"]'); await paint();
  await act(`const input=document.querySelector('#studio-paste-jsonl');const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;
    setter.call(input,'{"synthetic":"draft"}');input.dispatchEvent(new Event('input',{bubbles:true}));true`);
  await click('#studio-workspace-tab-previews'); await paint();
  record('hidden import draft is inert and cannot be focused', await evaluate(`document.querySelector('#studio-paste-jsonl').closest('[inert]')!==null`));
  await click('#studio-workspace-tab-import'); await paint();
  record('import draft survives workspace switches without replaying intake', await evaluate(`document.querySelector('#studio-paste-jsonl').value==='{"synthetic":"draft"}'
    && window.realAppReceipt.sent.filter(request=>request.type==='STUDIO_INTAKE').length===0`));
  await act(`const input=document.querySelector('#studio-paste-jsonl');const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;
    setter.call(input,'x'.repeat(70_000));input.dispatchEvent(new Event('input',{bubbles:true}));`);await paint();
  record('large eligible paste stays editable while the own-view reload cap is explicit',await evaluate(`document.querySelector('#studio-paste-jsonl').value.length===70_000
    && document.querySelector('#studio-workspace-panel-import').textContent.includes('64 KiB reload limit')
    && window.__jsonlViewVscodeApi.getState().studioImportDraft===''
    && ![...document.querySelectorAll('#studio-workspace-panel-import button')].find(button=>button.textContent==='Open pasted JSONL').disabled`));
  await act(`const input=document.querySelector('#studio-paste-jsonl');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'{"synthetic":"draft"}');input.dispatchEvent(new Event('input',{bubbles:true}));`);await paint();
  await click('[aria-label="Query Studio"]'); await paint();
  record('Query has one editor and one center panel', await evaluate(`document.querySelectorAll('#query-studio').length===1
    && document.querySelector('#studio-workspace-panel-query').contains(document.querySelector('#query-studio'))`));
  const queryModeButtons = '#query-studio [aria-label="Query mode"] button';
  await click(`${queryModeButtons}:nth-of-type(2)`); await paint();
  record('Query DSL mode click opens its visible editor', await evaluate(`document.querySelector(${JSON.stringify(`${queryModeButtons}:nth-of-type(2)`)}).getAttribute('aria-pressed')==='true'
    && (document.querySelector('#query-studio [aria-label="Query DSL editor"]')?.getBoundingClientRect().height ?? 0)>0`));
  await click(`${queryModeButtons}:first-of-type`); await paint();
  await click('#studio-workspace-tab-previews'); await paint();
  await click('#studio-workspace-tab-query'); await paint();
  record('Query stays mounted across tabs', await evaluate(`document.querySelectorAll('#query-studio').length===1`));
  await until(()=>evaluate(`window.__jsonlViewVscodeApi.getState()?.studioWorkspaceRoute==='query'
    && window.__jsonlViewVscodeApi.getState()?.studioImportDraft==='{"synthetic":"draft"}'`));
  await act(`sessionStorage.setItem('synthetic-view-state',JSON.stringify({...window.__jsonlViewVscodeApi.getState(),query:'saved query'}));window.remountRealApp();`);
  await until(()=>evaluate(`document.querySelector('#studio-workspace-tab-query')?.getAttribute('aria-selected')==='true'
    && document.querySelector('#studio-query-text')?.value==='saved query'`));
  record('own-view Query reconstruction displays its single existing editor without another click',await evaluate(`document.querySelectorAll('#query-studio').length===1
    && document.querySelector('#query-studio').getBoundingClientRect().height>0`));
  await act(`const input=document.querySelector('#studio-query-text');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'retained query draft');input.dispatchEvent(new Event('input',{bubbles:true}));`);
  await until(()=>evaluate(`document.querySelector('#studio-query-text')?.value==='retained query draft'`));
  await click('#query-studio [aria-label="Close Query Studio"]');
  await click('[aria-label="Query Studio"]'); await paint();
  record('Query close and reopen retain its draft and one visible editor',await evaluate(`document.querySelector('#studio-query-text').value==='retained query draft'
    && document.querySelectorAll('#query-studio').length===1 && document.querySelector('#query-studio').getBoundingClientRect().height>0`));
  await click('#studio-workspace-tab-document'); await click('[aria-label="MCP Operations"]');
  await click('#studio-workspace-tab-document'); await click('[aria-label="Query Studio"]'); await paint();
  record('one Query activation after Document and MCP reveals the retained editor',await evaluate(`document.querySelector('#studio-workspace-tab-query').getAttribute('aria-selected')==='true'
    && document.querySelector('#studio-query-text').value==='retained query draft'`));
  await shot('workspace-wide');
  await click('#studio-workspace-tab-sessions'); await paint(); await shot('workspace-sessions');
  await click('[aria-label="MCP Operations"]'); await paint(); await shot('workspace-mcp');
  await click('#studio-workspace-tab-collections'); await paint();
  await until(()=>evaluate(`Boolean(document.querySelector('#studio-workspace-panel-collections .studio-resource-open'))`));
  await act(`document.querySelector('#studio-workspace-panel-collections .studio-resource-open').click();`);
  await until(()=>evaluate(`document.querySelectorAll('#studio-workspace-panel-collections [data-studio-resource-item]').length===50`));
  await act(`Array.from(document.querySelectorAll('#studio-workspace-panel-collections button')).find(button=>button.textContent==='Next page').click();`);
  await until(()=>evaluate(`document.querySelectorAll('#studio-workspace-panel-collections [data-studio-resource-item]').length===70`));
  await act(`window.resourcePanel=document.querySelector('#studio-workspace-panel-collections');window.resourcePanel.scrollTop=2500;`); await paint();
  await act(`window.resourceScroll=window.resourcePanel.scrollTop;
    document.querySelector('[data-studio-resource-item="entry-60"] .studio-resource-open').click();`);
  await until(()=>evaluate(`window.resourceOpen?.type==='collection-open'`)); await paint();
  record('collection open captures exact entry cursor chain and bounded viewport anchor',await evaluate(`window.resourceOpen.presentation.origin.collectionId==='collection-a'
    && window.resourceOpen.presentation.origin.entryId==='entry-60' && window.resourceOpen.presentation.origin.cursors.join('|')==='|entry-2'
    && Boolean(window.resourceOpen.presentation.origin.anchor) && !('rows' in window.resourceOpen.presentation.origin)`));
  await shot('workspace-collections');
  await act(`const row=document.querySelector('[data-studio-resource-item="entry-60"]');row.scrollIntoView({block:'center'});
    row.querySelector('summary').focus();row.querySelector('summary').click();`);await paint();
  record('compact collection disclosure reveals secondary actions beside direct Open',await evaluate(`document.querySelector('[data-studio-resource-item="entry-60"] details').open
    && document.querySelector('[data-studio-resource-item="entry-60"] .studio-resource-open').getBoundingClientRect().width>0
    && document.querySelector('[data-studio-resource-item="entry-60"] .studio-inline-form input').getBoundingClientRect().width>0`));
  await escapeKey();await paint();
  record('Escape closes collection actions and returns focus to its disclosure',await evaluate(`!document.querySelector('[data-studio-resource-item="entry-60"] details').open
    && document.activeElement===document.querySelector('[data-studio-resource-item="entry-60"] summary')`));
  await act(`window.resourcePanel.scrollTop=window.resourceScroll;`);await paint();
  await click('#studio-workspace-tab-previews'); await paint(); await click('#studio-workspace-tab-collections'); await paint();
  record('same-view tab switch retains collection DOM, current entry and scroll',await evaluate(`window.resourcePanel===document.querySelector('#studio-workspace-panel-collections')
    && Math.abs(window.resourcePanel.scrollTop-window.resourceScroll)<2 && document.querySelector('[data-studio-resource-item="entry-60"]').getAttribute('aria-current')==='true'`));
  await act(`window.collectionPresentation={section:'document',...window.resourceOpen.presentation};
    window.nativeSourceState=JSON.parse(sessionStorage.getItem('synthetic-view-state'));
    sessionStorage.setItem('synthetic-view-state',JSON.stringify({query:'target B query',studioImportDraft:'{"target":"B draft"}',studioWorkspaceRoute:'history'}));
    document.body.dataset.generation='g1';document.body.dataset.sessionNavigation=JSON.stringify({intentId:'resource-native',expiresAt:Date.now()+20000,
      documentId:'dom-pane',generation:'g1',resourcePending:true,presentation:{section:'document',leftPaneWidth:window.collectionPresentation.leftPaneWidth}});
    window.beforeNativeRequests=window.realAppReceipt.sent.length;window.remountRealApp();`);
  await until(()=>evaluate(`document.querySelector('#studio-workspace-tab-document')?.getAttribute('aria-selected')==='true'
    && window.realAppReceipt.sent.slice(window.beforeNativeRequests).some(request=>request.type==='GET_ROWS')`));
  record('resource HTML seed starts Document without resource reads or copied source state',await evaluate(`!window.realAppReceipt.sent.slice(window.beforeNativeRequests)
    .some(request=>request.type==='SESSIONS_REQUEST'&&['collections-list','previews-list','list'].includes(request.payload.type))
    && window.__jsonlViewVscodeApi.getState().studioImportDraft==='{"target":"B draft"}'`));
  await act(`window.realBroadcast('OPEN_EMBEDDED_SESSIONS',{version:1,intentId:'resource-native',presentation:window.collectionPresentation});`);
  await until(()=>evaluate(`window.realAppReceipt.sent.slice(window.beforeNativeRequests).some(request=>request.type==='STUDIO_PRESENTATION_ACK')`));
  record('live resource adoption stores locator and ACKs only after Document commits',await evaluate(`document.querySelector('#studio-workspace-tab-document').getAttribute('aria-selected')==='true'
    && window.__jsonlViewVscodeApi.getState().studioConsumedNavigationId==='resource-native'
    && window.__jsonlViewVscodeApi.getState().studioResourceLocations.collections.entryId==='entry-60'
    && !window.realAppReceipt.sent.slice(window.beforeNativeRequests).some(request=>request.type==='REVEAL_ACK')`));
  await click('#studio-workspace-tab-collections');
  await until(()=>evaluate(`document.querySelector('[data-studio-resource-item="entry-60"]')?.getAttribute('aria-current')==='true'`)); await paint();
  await writeFile(join(output,'resource-anchor-debug.json'),JSON.stringify(await evaluate(`(()=>{
    const origin=window.collectionPresentation.origin;const panel=document.querySelector('#studio-workspace-panel-collections');
    const row=[...panel.querySelectorAll('[data-studio-resource-item]')].find(item=>item.dataset.studioResourceItem===origin.anchor.id);
    return {origin,scroll:panel.scrollTop,offset:row.getBoundingClientRect().top-panel.getBoundingClientRect().top,
      title:panel.textContent.slice(0,100),reads:window.realAppReceipt.sent.slice(window.beforeNativeRequests).filter(request=>request.type==='SESSIONS_REQUEST')};})()`),null,2));
  record('fresh target replays exact collection pages and restores visible anchor with current exact header',await evaluate(`(()=>{
    const origin=window.collectionPresentation.origin;const panel=document.querySelector('#studio-workspace-panel-collections');
    const row=[...panel.querySelectorAll('[data-studio-resource-item]')].find(item=>item.dataset.studioResourceItem===origin.anchor.id);
    const reads=window.realAppReceipt.sent.slice(window.beforeNativeRequests).filter(request=>request.type==='SESSIONS_REQUEST'&&request.payload.type==='collections-list');
    return reads.length===2&&reads.every(request=>request.payload.collectionId==='collection-a')&&!reads[0].payload.cursor&&reads[1].payload.cursor==='entry-2'
      && panel.textContent.includes('Actual current collection')&&Math.abs(row.getBoundingClientRect().top-panel.getBoundingClientRect().top-origin.anchor.offset)<2;})()`));
  await shot('workspace-collections-restored');
  await setViewport({width:360,height:800,deviceScaleFactor:1,mobile:false});
  await act(`window.bottomResourceRow=[...document.querySelectorAll('#studio-workspace-panel-collections [data-studio-resource-item]')].at(-1);
    window.bottomResourceRow.scrollIntoView({block:'end',behavior:'instant'});window.beforeMenuRequests=window.realAppReceipt.sent.length;`);await paint();
  const bottomMenuTrigger='#studio-workspace-panel-collections [data-studio-resource-item]:last-child summary';
  const bottomMenuPoint=await domSmokeClickPoint(client, bottomMenuTrigger);
  await client.send('Input.dispatchMouseEvent',{type:'mouseMoved',...bottomMenuPoint});await paint();
  await click(bottomMenuTrigger);await paint();
  const bottomMenu = await evaluate(`(()=>{
    const panel=document.querySelector('#studio-workspace-panel-collections'),menu=window.bottomResourceRow.querySelector('.studio-action-menu-items');
    const bounds=node=>node.getBoundingClientRect().toJSON();
    const describeHit=node=>{const r=bounds(node),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
      return {rect:r,hit:hit?.outerHTML.split('>')[0],hitTestable:r.width>0&&r.height>0&&node.contains(hit)};};
    return {open:window.bottomResourceRow.querySelector('details').open,panel:bounds(panel),menu:bounds(menu),
      trigger:describeHit(window.bottomResourceRow.querySelector('summary')),controls:[...menu.querySelectorAll('button,input')].map(describeHit),
      unintendedReads:window.realAppReceipt.sent.slice(window.beforeMenuRequests).some(request=>request.type==='SESSIONS_REQUEST'&&['collection-open','collection-mutate','collection-select-reference'].includes(request.payload.type))};})()`);
  const {panel,menu}=bottomMenu;
  const bottomMenuFits=menu.top>=panel.top&&menu.bottom<=panel.bottom&&menu.left>=panel.left&&menu.right<=panel.right;
  if (!bottomMenu.open || !bottomMenuFits || !bottomMenu.controls.every(control=>control.hitTestable) || bottomMenu.unintendedReads) {
    await writeFile(join(output,'collection-menu-debug.json'),JSON.stringify(bottomMenu,null,2));
  }
  record('narrow bottom-row collection actions are visible and hit-testable without opening a source',bottomMenu.open
    && bottomMenuFits
    && bottomMenu.controls.every(control=>control.hitTestable)&&!bottomMenu.unintendedReads);
  await shot('workspace-collections-menu-narrow');await escapeKey();await setViewport({width:1280,height:800,deviceScaleFactor:1,mobile:false});
  await click('[aria-label="Import & Paste"]'); await paint();
  record('target import draft stays private to its own document',await evaluate(`document.querySelector('#studio-paste-jsonl').value==='{"target":"B draft"}'`));
  await act(`delete document.body.dataset.sessionNavigation;sessionStorage.setItem('synthetic-view-state',JSON.stringify(window.seedWorkspaceRoute(window.nativeSourceState,'import')));window.remountRealApp();`);
  await until(()=>evaluate(`document.querySelector('#studio-paste-jsonl')?.value==='{"synthetic":"draft"}'`));
  record('own-view import draft survives native-style destruction and reconstruction without importing',await evaluate(`window.realAppReceipt.sent.filter(request=>request.type==='STUDIO_INTAKE').length===0`));
  await click('#studio-workspace-tab-collections');
  await until(()=>evaluate(`document.querySelector('[data-studio-resource-item="entry-60"]')?.getAttribute('aria-current')==='true'`)); await paint();
  record('own-view getState revalidates and restores its collection selection after reconstruction',await evaluate(`document.querySelector('#studio-workspace-panel-collections').scrollTop>2000`));
  await act(`window.replayState=window.seedWorkspaceRoute(window.__jsonlViewVscodeApi.getState(),'collections');
    window.resourceChanged=true;sessionStorage.setItem('synthetic-view-state',JSON.stringify(window.replayState));window.remountRealApp();`);
  await until(()=>evaluate(`document.querySelector('#studio-workspace-panel-collections')?.textContent.includes('saved collection position has changed')`));
  record('changed metadata shows a recovery status without stale entry selection',await evaluate(`document.querySelectorAll('#studio-workspace-panel-collections [aria-current="true"]').length===0`));
  await act(`window.resourceChanged=false;window.resourceMissing=true;sessionStorage.setItem('synthetic-view-state',JSON.stringify(window.replayState));window.remountRealApp();`);
  await until(()=>evaluate(`document.querySelector('#studio-workspace-panel-collections')?.textContent.includes('saved resource page has expired')`));
  record('deleted or unavailable resource has an explicit reload path and no stale rows',await evaluate(`document.querySelectorAll('#studio-workspace-panel-collections [data-studio-resource-item]').length===0`));
  await act(`window.resourceMissing=false;window.holdResourcePage=true;sessionStorage.setItem('synthetic-view-state',JSON.stringify(window.replayState));window.remountRealApp();`);
  await until(()=>evaluate(`Boolean(window.heldResourceRequest)`));
  await act(`document.querySelector('#studio-workspace-panel-collections').dispatchEvent(new WheelEvent('wheel',{bubbles:true,deltaY:30}));
    window.holdResourcePage=false;window.realHostReply(window.heldResourceRequest);`); await paint();
  record('local input retires a delayed restore and its late reply cannot move the viewport',await evaluate(`document.querySelector('#studio-workspace-panel-collections').textContent.includes('restoration stopped')
    && !document.querySelector('#studio-workspace-panel-collections [data-studio-resource-item="entry-60"][aria-current="true"]')`));
  await click('#studio-workspace-tab-previews');
  await until(()=>evaluate(`document.querySelectorAll('#studio-workspace-panel-previews [data-studio-resource-item]').length===12`));
  await act(`document.querySelector('#studio-workspace-panel-previews').scrollTop=350;
    document.querySelector('#studio-workspace-panel-previews [data-studio-resource-item] .studio-resource-open').click();`); await paint();
  record('preview native open carries only the preview ID and viewport locator',await evaluate(`window.resourceOpen.type==='preview-open'&&window.resourceOpen.presentation.origin.route==='previews'
    && Object.keys(window.resourceOpen.presentation.origin).every(key=>['route','previewId','anchor'].includes(key))`));
  await act(`sessionStorage.setItem('synthetic-view-state',JSON.stringify(window.seedWorkspaceRoute(window.__jsonlViewVscodeApi.getState(),'previews')));window.remountRealApp();`);
  await until(()=>evaluate(`Boolean(document.querySelector('#studio-workspace-panel-previews [aria-current="true"]'))`));
  record('own-view preview selection is confirmed from a fresh bounded list after reconstruction',await evaluate(`document.querySelectorAll('#studio-workspace-panel-previews [aria-current="true"]').length===1`));
  await shot('workspace-previews');
  await setViewport({width:640,height:800,deviceScaleFactor:1,mobile:false});
  await click('#studio-workspace-tab-previews'); await paint();
  record('narrow resource content remains reachable', await evaluate(`document.querySelector('#studio-workspace-panel-previews').getBoundingClientRect().width>300`));
  await shot('workspace-previews-narrow');
  await setViewport({width:1280,height:800,deviceScaleFactor:1,mobile:false});
  await act(`sessionStorage.setItem('synthetic-view-state',JSON.stringify(window.replayState));window.remountRealApp();`);
  await until(()=>evaluate(`Boolean(document.querySelector('#studio-workspace-panel-collections [data-studio-resource-item="entry-60"][aria-current="true"]'))`));
  await act(`[...document.querySelectorAll('#studio-workspace-panel-collections button')].find(button=>button.textContent==='Back to collections').click();`);
  await until(()=>evaluate(`Boolean(document.querySelector('#studio-workspace-panel-collections [aria-label="Collections list"]'))`));
  record('explicit collection navigation forgets its old durable locator',await evaluate(`!window.__jsonlViewVscodeApi.getState().studioResourceLocations.collections`));
  await act(`window.remountRealApp();`);
  await until(()=>evaluate(`Boolean(document.querySelector('#studio-workspace-panel-collections [aria-label="Collections list"]'))`));
  record('reconstruction after global navigation does not revive the earlier collection selection',await evaluate(`document.querySelectorAll('#studio-workspace-panel-collections [data-studio-resource-item]').length===0`));
  await until(()=>evaluate(`[...document.querySelectorAll('#studio-workspace-panel-collections [aria-label="Collections list"] button')].some(button=>button.textContent==='Current collection B'&&!button.disabled)`));
  await act(`[...document.querySelectorAll('#studio-workspace-panel-collections [aria-label="Collections list"] button')].find(button=>button.textContent==='Current collection B').click();`);
  await until(()=>evaluate(`document.querySelectorAll('#studio-workspace-panel-collections [data-studio-resource-item^="b-entry-"]').length===50`));
  await act(`document.querySelector('#studio-workspace-panel-collections').scrollTop=700;`);await paint();
  record('selection-only B stores its own page and scroll without an invented entry identity',await evaluate(`(()=>{
    const location=window.__jsonlViewVscodeApi.getState().studioResourceLocations.collections;
    return location.collectionId==='collection-b'&&!('entryId' in location)&&location.anchor?.id.startsWith('b-entry-');})()`));
  await act(`window.remountRealApp();`);
  await until(()=>evaluate(`document.querySelector('#studio-workspace-panel-collections .studio-collections-section h3')?.textContent==='Current collection B'
    && document.querySelectorAll('#studio-workspace-panel-collections [data-studio-resource-item^="b-entry-"]').length===50`));
  record('selection-only B survives reconstruction without restoring an A row or losing its scroll',await evaluate(`document.querySelector('#studio-workspace-panel-collections').scrollTop>500
    && !document.querySelector('#studio-workspace-panel-collections [data-studio-resource-item^="entry-"]')
    && document.querySelectorAll('#studio-workspace-panel-collections [data-studio-resource-item][aria-current="true"]').length===0`));
  await act(`window.confirmedBrowse=JSON.parse(JSON.stringify(window.__jsonlViewVscodeApi.getState().studioResourceLocations.collections));window.failResourcePage=true;
    [...document.querySelectorAll('#studio-workspace-panel-collections button')].find(button=>button.textContent==='Next page').click();`);
  await until(()=>evaluate(`document.querySelector('#studio-workspace-panel-collections').textContent.includes('unavailable')`));
  record('failed next page cannot replace the last successful own-view cursor and anchor',await evaluate(`JSON.stringify(window.__jsonlViewVscodeApi.getState().studioResourceLocations.collections)===JSON.stringify(window.confirmedBrowse)`));
  await act(`window.failResourcePage=false;window.remountRealApp();`);
  await until(()=>evaluate(`document.querySelectorAll('#studio-workspace-panel-collections [data-studio-resource-item^="b-entry-"]').length===50`));
  record('reconstruction after a failed next page returns to the last confirmed B page',await evaluate(`window.__jsonlViewVscodeApi.getState().studioResourceLocations.collections.cursors.length===1
    && document.querySelector('#studio-workspace-panel-collections').scrollTop>500`));
  await act(`[...document.querySelectorAll('#studio-workspace-panel-collections button')].find(button=>button.textContent==='Next page').click();`);
  await until(()=>evaluate(`document.querySelectorAll('#studio-workspace-panel-collections [data-studio-resource-item^="b-entry-"]').length===70`));
  await act(`document.querySelector('#studio-workspace-panel-collections').scrollTop=1800;`);await paint();
  await act(`window.browseSecondPage=JSON.parse(JSON.stringify(window.__jsonlViewVscodeApi.getState().studioResourceLocations.collections));window.remountRealApp();`);
  await until(()=>evaluate(`document.querySelectorAll('#studio-workspace-panel-collections [data-studio-resource-item^="b-entry-"]').length===70`));await paint();
  record('selection-only B restores its second cursor page and exact visible anchor offset',await evaluate(`(()=>{
    const origin=window.browseSecondPage,panel=document.querySelector('#studio-workspace-panel-collections');
    const row=[...panel.querySelectorAll('[data-studio-resource-item]')].find(item=>item.dataset.studioResourceItem===origin.anchor.id);
    return origin.cursors.join('|')==='|entry-2'&&!('entryId' in origin)
      && Math.abs(row.getBoundingClientRect().top-panel.getBoundingClientRect().top-origin.anchor.offset)<2;})()`));
  await click('[aria-label="Query Studio"]');await paint();await act(`window.publishNextGeneration();`);await paint();
  record('active Query remains visible through a legal OPENED generation change',await evaluate(`document.querySelector('#studio-workspace-tab-query').getAttribute('aria-selected')==='true'
    && document.querySelectorAll('#query-studio').length===1 && document.querySelector('#studio-query-text').getBoundingClientRect().height>0
    && window.realAppReceipt.sent.some(request=>request.type==='GET_ROWS'&&request.generation==='g2')`));
  record('workspace browser flows finish without script errors',await evaluate(`window.realAppReceipt.errors.length===0`));
  record('reader hidden zero-size observation preserves nonzero viewport and column measurements on reveal',await evaluate('window.readerGeometryPreserved'));
}
try {
  const activePort = await until(async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
  const targets = await (await fetch(`http://127.0.0.1:${activePort}/json/list`)).json();
  client = new CdpClient(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await client.open();
  await setViewport({ width:1280,height:800,deviceScaleFactor:1,mobile:false });
  await client.send('Page.navigate', { url:pathToFileURL(join(output, 'index.html')).href });
  await until(() => evaluate('Boolean(document.querySelector(".studio-shell"))'));
  if (continuityOnly || workspaceOnly || operationsOnly || standaloneResourcesOnly || standaloneLayoutOnly || documentLayoutOnly || readerGeometryOnly) {
    if (continuityOnly) await checkContinuity();
    if (workspaceOnly || readerGeometryOnly) await checkWorkspaceTabs();
    if (operationsOnly) await checkOperationsNavigation();
    if (standaloneResourcesOnly) await checkStandaloneResourceRequests();
    if (standaloneLayoutOnly) await checkStandalonePaneArbitration();
    if (documentLayoutOnly) await checkDocumentPaneControls();
    const receipt={productRevision,sourceManifest:'source-manifest.json',sourceManifestSha256,checks,
      browser:await client.send('Browser.getVersion'),scope:'real App and DOM with bounded synthetic Host replies; not installed VS Code acceptance'};
    await writeFile(join(output,'receipt.json'),JSON.stringify(receipt,null,2)+'\n');
    console.log(JSON.stringify(receipt));
  } else {
  await drawerIs('none');
  record('initial drawer hidden, 40px rail, reader mounted once', await evaluate(`document.querySelector('#studio-drawer').hidden
    && document.querySelector('.studio-rail').getBoundingClientRect().width===40 && window.receipt.readerMounts===1`));
  record('initial reader icons pair closed left and right panes with collapsed glyphs', await iconMatches('left',false) && await iconMatches('right',false));
  await click('[aria-label="Agent Sessions"]');
  await drawerIs('sessions');
  record('rail-opened Sessions binds the reader left expanded glyph', await iconMatches('left',true));
  const readerGlyphColors = await glyphColors('.workspace-header .navigator-action');
  record('expanded reader glyph uses visible selection foreground over selection background',
    readerGlyphColors.foreground==='rgb(255, 255, 255)' && readerGlyphColors.background==='rgb(0, 95, 184)'
      && readerGlyphColors.outline===readerGlyphColors.foreground && readerGlyphColors.fill===readerGlyphColors.foreground);
  record('opens 272px drawer and focuses close command', await evaluate(`document.querySelector('#studio-drawer').getBoundingClientRect().width===272
    && document.activeElement.getAttribute('aria-label')==='Close studio drawer'`));
  record('opening drawer triggers no supplied Host action or query', await evaluate('window.receipt.hostActions===0 && window.receipt.queries===0'));
  await click('[aria-label="History and Collections"]');
  await drawerIs('history');
  record('switching to History retains the actual left pane expanded glyph', await iconMatches('left',true));
  record('one selected route after switching', await evaluate(`document.querySelectorAll('.studio-rail-action[aria-expanded=true]').length===1`));
  await click('[aria-label="Query"]');
  await until(() => evaluate('window.receipt.queries===1'));
  record('Query stays outside drawer union and preserves selected drawer', await evaluate(`document.querySelector('.studio-shell').dataset.activeDrawer==='history'
    && Boolean(document.querySelector('#query-studio'))`));
  await evaluate(`document.querySelector('#query-close').focus()`);
  await escapeKey();
  await until(() => evaluate('!document.querySelector("#query-studio")'));
  record('owned Query consumes Escape before the open drawer', await evaluate(`document.querySelector('.studio-shell').dataset.activeDrawer==='history'`));
  await click('[aria-label="Close studio drawer"]');
  await drawerIs('none');
  record('close restores last rail invoker', await evaluate(`document.activeElement.getAttribute('aria-label')==='History and Collections'`));
  await click('#navigator');
  await drawerIs('sessions');
  record('header route binds the same left expanded glyph', await iconMatches('left',true));
  await escapeKey();
  await drawerIs('none');
  record('Escape closes the Sessions glyph with its pane', await iconMatches('left',false));
  record('header Navigator route and Escape restore header focus', await evaluate(`document.activeElement.id==='navigator'`));
  await click('[aria-label="Import and Paste"]');
  await drawerIs('import');
  await evaluate(`document.querySelector('#drawer-input').focus()`);
  await escapeKey({isComposing:true});
  record('IME Escape retains drawer', await evaluate(`document.querySelector('.studio-shell').dataset.activeDrawer==='import'`));
  await escapeKey({altKey:true});
  record('already-handled Escape retains drawer', await evaluate(`document.querySelector('.studio-shell').dataset.activeDrawer==='import'`));
  await setViewport({ width:800,height:800,deviceScaleFactor:1,mobile:false });
  await click('#open-detail');
  await until(() => evaluate('Boolean(document.querySelector("#detail"))'));
  record('record inspection binds the right expanded glyph', await iconMatches('right',true));
  await evaluate(`document.querySelector('#detail-close').focus()`);
  await escapeKey();
  await until(() => evaluate('!document.querySelector("#detail")'));
  record('detail Escape binds the right collapsed glyph', await iconMatches('right',false));
  record('detail Escape at 800px preserves shell drawer', await evaluate(`document.querySelector('.studio-shell').dataset.activeDrawer==='import'`));
  await evaluate(`document.querySelector('#drawer-input').focus()`);
  await escapeKey();
  await drawerIs('none');
  record('second Escape closes drawer', await evaluate(`document.activeElement.getAttribute('aria-label')==='Import and Paste'`));
  await click('#navigator');
  await drawerIs('sessions');
  await click('#remove-invoker');
  await click('[aria-label="Close studio drawer"]');
  await drawerIs('none');
  record('removed header invoker falls back to visible Agent Sessions rail', await evaluate(`document.activeElement.getAttribute('aria-label')==='Agent Sessions'`));
  await click('.workspace-header .navigator-action'); await drawerIs('sessions');
  record('reader left layout button opens the Sessions pane and glyph together', await iconMatches('left',true));
  await click('.workspace-header .navigator-action'); await drawerIs('none');
  record('reader left layout button closes the Sessions pane and glyph together', await iconMatches('left',false));
  await click('.workspace-header .detail-layout-action');
  await until(() => evaluate('Boolean(document.querySelector("#detail"))'));
  record('reader right layout button opens the detail pane and glyph together', await iconMatches('right',true));
  await click('.workspace-header .detail-layout-action');
  await until(() => evaluate('!document.querySelector("#detail")'));
  record('reader right layout button closes the detail pane and glyph together', await iconMatches('right',false));
  await click('[aria-label="MCP & diagnostics"]');
  await drawerIs('diagnostics');
  await click('#owned-action');
  record('only explicit supplied action dispatches Host callback', await evaluate('window.receipt.hostActions===1'));
  record('reader state survives all drawer routes without remount', await evaluate(`window.receipt.readerMounts===1 && window.receipt.readerUnmounts===0
    && document.querySelector('#reader-selection').value==='Selected record 7'`));
  await click('[aria-label="Save As…"]');
  await until(() => evaluate('window.receipt.saves===1'));
  record('shared Save As is visible and keeps the reader temporary after copy', await evaluate(`document.querySelectorAll('[aria-label="Save As…"]').length===1
    && document.querySelector('.studio-source-description strong').textContent==='Copy saved · preview remains temporary'
    && document.querySelector('.toolbar-action-label').getBoundingClientRect().width>0
    && document.querySelector('#reader-selection').value==='Selected record 7'`));
  await click('[aria-label="Import and Paste"]');
  await drawerIs('import');
  await click('.studio-drawer-actions button:nth-child(1)');
  await click('.studio-drawer-actions button:nth-child(2)');
  await click('.studio-drawer-actions button:nth-child(3)');
  await evaluate(`(() => { const input=document.querySelector('#studio-paste-jsonl');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'{"kind":"synthetic"}\\n');
    input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await until(() => evaluate('!document.querySelector(".studio-drawer-button-primary").disabled'));
  await click('.studio-drawer-button-primary');
  record('left Import exposes explicit chooser, folder, connect and exact paste callbacks', await evaluate(`window.receipt.chooseFiles===1
    && window.receipt.chooseFolder===1 && window.receipt.connect===1 && window.receipt.paste[0]==='{"kind":"synthetic"}\\n'`));
  await evaluate(`(() => { const transfer=new DataTransfer(); transfer.setData('text/uri-list','file:///F:/synthetic.jsonl');
    window.dispatchEvent(new DragEvent('dragenter',{bubbles:true,cancelable:true,dataTransfer:transfer})); })()`);
  await until(() => evaluate('Boolean(document.querySelector(".studio-drop-overlay"))'));
  await evaluate(`(() => { const transfer=new DataTransfer(); transfer.setData('text/uri-list','file:///F:/synthetic.jsonl');
    window.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer})); })()`);
  await until(() => evaluate('window.receipt.drops.length===1'));
  record('global URI drop clears overlay and preserves source reference', await evaluate(`!document.querySelector('.studio-drop-overlay')
    && window.receipt.drops[0].type==='preview-uris' && window.receipt.drops[0].uris[0]==='file:///F:/synthetic.jsonl'`));
  await evaluate(`(() => { const transfer=new DataTransfer(); transfer.items.add(new File(['\\uFEFF{"kind":"资料"}\\r\\n'],'copy.jsonl'));
    window.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer})); })()`);
  await until(() => evaluate('window.receipt.drops.length===2 && Boolean(document.querySelector(".studio-drop-notice"))'));
  record('pathless bounded drop preserves BOM CRLF and labels temporary copy', await evaluate(`window.receipt.drops[1].type==='import-jsonl'
    && window.receipt.drops[1].text==='\\uFEFF{"kind":"资料"}\\r\\n' && document.querySelector('.studio-drop-notice').textContent.includes('temporary copy')`));
  await click('.studio-drop-notice button');
  await evaluate(`(() => { const transfer=new DataTransfer(); transfer.items.add(new File([new Uint8Array(1048577)],'large.jsonl'));
    window.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer})); })()`);
  await until(() => evaluate('document.querySelector(".studio-drop-notice")?.textContent.includes("larger than 1 MiB")'));
  record('large pathless drop guides Choose files without dispatch', await evaluate('window.receipt.drops.length===2'));
  record('ordinary text drag retains browser default', await evaluate(`(() => { const transfer=new DataTransfer(); transfer.setData('text/plain','query text');
    return window.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer})); })()`));
  await click('.studio-drop-notice button');
  const viewports = [];
  for (const width of [1280,800,360]) {
    await setViewport({ width,height:800,deviceScaleFactor:1,mobile:false });
    await paint();
    const layout = await evaluate(`(() => { const drawer=document.querySelector('#studio-drawer'); const content=document.querySelector('.studio-drawer-content');
      return {width:innerWidth,bodyWidth:document.body.scrollWidth,railWidth:document.querySelector('.studio-rail').getBoundingClientRect().width,
        drawerWidth:drawer.getBoundingClientRect().width,readerWidth:document.querySelector('.studio-reader').getBoundingClientRect().width,
        internalScroll:content.scrollHeight>content.clientHeight}; })()`);
    record('viewport '+width+' contains layout and scrolls drawer internally '+JSON.stringify(layout), layout.bodyWidth===width && layout.railWidth===40
      && layout.drawerWidth===272 && layout.readerWidth===width-(width<=679?40:312) && layout.internalScroll);
    viewports.push(layout);
  }
  await setViewport({width:800,height:800,deviceScaleFactor:1,mobile:false});
  const screenshot = await client.send('Page.captureScreenshot', {format:'png'});
  await writeFile(join(output,'app-shell-800x800.png'), Buffer.from(screenshot.data,'base64'));
  await evaluate('window.showStandalone()');
  await until(() => evaluate('Boolean(document.querySelector(".sessions-workbench"))'));
  record('standalone initial left-open/right-closed state binds both real layout glyphs',
    await iconMatches('left',true,'.sessions-workbench > .studio-workspace-tabs') && await iconMatches('right',false,'.sessions-workbench > .studio-workspace-tabs'));
  await click('.sessions-workbench > .studio-workspace-tabs .navigator-action');
  await until(() => iconMatches('left',false,'.sessions-workbench > .studio-workspace-tabs'));
  record('standalone left header closes pane and glyph together', await evaluate('document.querySelector("#sessions-workbench-left").hidden'));
  await click('.sessions-workbench-rail [aria-label="Agent Sessions"]');
  await until(() => iconMatches('left',true,'.sessions-workbench > .studio-workspace-tabs'));
  record('standalone rail reopens pane and left glyph together', await evaluate('!document.querySelector("#sessions-workbench-left").hidden'));
  await click('.sessions-workbench-pane-heading [aria-label="Close Agent Sessions pane"]');
  await until(() => iconMatches('left',false,'.sessions-workbench > .studio-workspace-tabs'));
  record('standalone pane close binds the collapsed left header glyph', await evaluate('document.querySelector("#sessions-workbench-left").hidden'));
  await click('.sessions-workbench > .studio-workspace-tabs .detail-layout-action');
  await until(() => iconMatches('right',true,'.sessions-workbench > .studio-workspace-tabs'));
  record('standalone right header opens detail and expanded glyph together', await evaluate('!document.querySelector("#sessions-workbench-detail").hidden'));
  await click('#sessions-workbench-detail [aria-label="Close Inspector"]');
  await until(() => iconMatches('right',false,'.sessions-workbench > .studio-workspace-tabs'));
  record('standalone detail close binds the collapsed right header glyph', await evaluate('document.querySelector("#sessions-workbench-detail").hidden'));
  const standaloneViewports = [];
  for (const width of [1280,800,360]) {
    await setViewport({width,height:800,deviceScaleFactor:1,mobile:false});
    const layout = await evaluate(`({width:innerWidth,bodyWidth:document.body.scrollWidth,
      center:document.querySelector('.sessions-workbench-center').getBoundingClientRect().width,
      rail:document.querySelector('.sessions-workbench-rail').getBoundingClientRect().width})`);
    record('standalone closed side panes leave center automatic at '+width, layout.bodyWidth===width && layout.center===width-layout.rail && layout.rail===40);
    standaloneViewports.push(layout);
  }
  await setViewport({width:800,height:800,deviceScaleFactor:1,mobile:false});
  await click('.sessions-workbench > .studio-workspace-tabs .navigator-action');
  await click('.sessions-workbench > .studio-workspace-tabs .detail-layout-action');
  await until(() => iconMatches('left',true,'.sessions-workbench > .studio-workspace-tabs'));
  await until(() => iconMatches('right',true,'.sessions-workbench > .studio-workspace-tabs'));
  const standaloneScreenshot = await client.send('Page.captureScreenshot', {format:'png'});
  await writeFile(join(output,'standalone-layout-800x800.png'), Buffer.from(standaloneScreenshot.data,'base64'));
  const standaloneGlyphColors = await glyphColors('.sessions-workbench > .studio-workspace-tabs .navigator-action');
  record('expanded standalone glyph has a visible theme selection foreground',
    standaloneGlyphColors.foreground==='rgb(255, 255, 255)' && standaloneGlyphColors.background==='rgb(0, 95, 184)');
  for (const width of [800,360]) {
    await setViewport({width,height:800,deviceScaleFactor:1,mobile:false});
    if(width===360) {
      await until(()=>workbenchPanes(false,true));
      record('narrow standalone gives the latest open intent a hittable metadata close',await workbenchCloseHit('detail'));
      await click('.sessions-workbench > .studio-workspace-tabs .navigator-action');await until(()=>workbenchPanes(true,false));
      record('narrow standalone switches to Sessions with its close button exposed',await workbenchCloseHit('left'));
      await click('#sessions-workbench-left .sessions-workbench-pane-heading button');await until(()=>workbenchPanes(false,false));
      record('narrow standalone close does not reopen the other pane',await workbenchPanes(false,false));
      continue;
    }
    record('both expanded pane close buttons are hit-testable at '+width, await evaluate(`(() => {
      const targets=[...document.querySelectorAll('[aria-label="Close Agent Sessions pane"], [aria-label="Close Inspector"]')]
        .filter(button=>button.closest('aside'));
      return targets.length===2 && targets.every(button=>{const r=button.getBoundingClientRect();return r.width>0 && r.left>=0 && r.right<=innerWidth
        && button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}); })()`));
    await click('#sessions-workbench-left .sessions-workbench-pane-heading button');
    await until(() => iconMatches('left',false,'.sessions-workbench > .studio-workspace-tabs'));
    await click('#sessions-workbench-detail [aria-label="Close Inspector"]');
    await until(() => iconMatches('right',false,'.sessions-workbench > .studio-workspace-tabs'));
    record('actual narrow pane close clicks keep aria glyph and visibility aligned at '+width,
      await evaluate('document.querySelector("#sessions-workbench-left").hidden && document.querySelector("#sessions-workbench-detail").hidden'));
    await click('.sessions-workbench > .studio-workspace-tabs .navigator-action'); await click('.sessions-workbench > .studio-workspace-tabs .detail-layout-action');
  }
  await setViewport({width:800,height:800,deviceScaleFactor:1,mobile:false});
  await evaluate('window.showCollections()');
  await until(() => evaluate('Boolean(document.querySelector("#collections-fixture"))'));
  await evaluate(`(() => {const input=document.querySelector('[aria-label="Alias for Current session"]');
    const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
    setter.call(input,'Unsaved private alias');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await until(() => evaluate(`document.querySelector('[aria-label="Alias for Current session"]').value==='Unsaved private alias'`));
  await evaluate('window.setCollectionBusy(true)');
  await until(() => evaluate(`document.querySelector('[aria-label="Alias for Current session"]').disabled`));
  await evaluate('window.setCollectionBusy(false)');
  await until(() => evaluate(`!document.querySelector('[aria-label="Alias for Current session"]').disabled`));
  record('valid alias draft survives a busy transition without changing its authorized projection',
    await evaluate(`document.querySelector('[aria-label="Alias for Current session"]').value==='Unsaved private alias'`));
  await evaluate(`([...document.querySelectorAll('#collections-fixture button')].find(button=>button.textContent==='Save alias')).click()`);
  await until(() => evaluate('window.receipt.mutations.length===1'));
  record('valid alias draft saves through the supplied mutation intent with current generation', await evaluate(`window.receipt.mutations[0].displayAlias==='Unsaved private alias'
    && window.receipt.mutations[0].expectedGeneration==='generation-1'`));
  await evaluate(`([...document.querySelectorAll('#collections-fixture button')].find(button=>button.textContent==='Rebind')).click()`);
  await until(() => evaluate('Boolean(document.querySelector("[aria-labelledby=studio-reference-choice-title]"))'));
  await evaluate(`([...document.querySelectorAll('[aria-label="Authorized references"] button')].find(button=>button.textContent==='Current session · session')).click()`);
  await until(() => evaluate('Boolean(document.querySelector("[aria-labelledby=studio-rebind-confirm-title]"))'));
  await evaluate('window.revokeCollection()');
  await until(() => evaluate('!document.querySelector("[aria-labelledby=studio-rebind-confirm-title]")'));
  record('revocation removes old rebind identity label and unsaved alias before rendering unavailable entry', await evaluate(`(() => {
    const root=document.querySelector('#collections-fixture');const input=root.querySelector('[aria-label="Alias for unavailable reference"]');
    return !root.textContent.includes('Current session') && !root.innerHTML.includes('Unsaved private alias')
      && input.value==='' && input.disabled && window.receipt.references.length===0;})()`));
  await evaluate('window.restoreCollection()');
  await until(() => evaluate(`Boolean(document.querySelector('[aria-label="Alias for Current session"]'))`));
  await evaluate(`([...document.querySelectorAll('#collections-fixture button')].find(button=>button.textContent==='Rebind')).click()`);
  await until(() => evaluate('Boolean(document.querySelector("[aria-labelledby=studio-reference-choice-title]"))'));
  await evaluate('window.removeCollectionCandidates()');
  await until(() => evaluate('!document.querySelector("[aria-labelledby=studio-reference-choice-title]")'));
  record('candidate authorization changes retire an in-progress reference choice', await evaluate('window.receipt.references.length===0'));
  const collectionScreenshot = await client.send('Page.captureScreenshot', {format:'png'});
  await writeFile(join(output,'collections-after-revocation.png'), Buffer.from(collectionScreenshot.data,'base64'));
  await evaluate('window.showSessions()');
  await until(() => evaluate('Boolean(document.querySelector("#sessions-fixture"))'));
  record('unauthorized SPA tree offers exactly the four default-home connectors without orphan rows or discovered-home claims', await evaluate(`(() => {
    const root=document.querySelector('#sessions-fixture');
    const connectors=[...root.querySelectorAll('[role="treeitem"] > .studio-tree-content > button[aria-label^="Connect "]')]
      .map(button=>button.getAttribute('aria-label')).sort();
    return connectors.join('|')==='Connect Claude|Connect Codex|Connect Kimi Code|Connect pi'
      && root.textContent.includes('Availability not checked') && !root.textContent.includes('No authorized session sources.')
      && !root.textContent.includes('Current session') && !root.querySelector('[title="Open session in JsonlView"]')
      && window.receipt.sessionActions.length===0 && window.receipt.sessionScopes.length===0; })()`));
  const captureTreeViewports = async state => {
    for (const width of [1280,800,360]) {
      await setViewport({width,height:900,deviceScaleFactor:1,mobile:false});
      const geometry=await evaluate(`(() => {const pane=document.querySelector('#sessions-workbench-left');
        const rows=[...document.querySelectorAll('.studio-tree-provider-heading,.studio-tree-row')].filter(row=>row.checkVisibility());
        return {body:document.body.scrollWidth,pane:pane.getBoundingClientRect().width,maxRow:Math.max(...rows.map(row=>row.getBoundingClientRect().height)),
          overflow:pane.scrollWidth>pane.clientWidth,rows:rows.length};})()`);
      record(`compact ${state} tree fits ${width}px with native-row density ${JSON.stringify(geometry)}`,
        geometry.body<=width && geometry.pane>0 && geometry.pane<=width && !geometry.overflow && geometry.maxRow<=28 && geometry.rows>=4);
      const screenshot=await client.send('Page.captureScreenshot',{format:'png'});
      await writeFile(join(output,`sessions-${state}-${width}.png`),Buffer.from(screenshot.data,'base64'));
    }
  };
  await captureTreeViewports('unauthorized');
  const providerRow='.studio-tree-provider[aria-label="Codex"]';
  const providerSummary=providerRow+' > .studio-tree-content > .studio-tree-provider-heading';
  await click(providerSummary);
  record('provider collapse is independent and keeps other provider consent entries visible', await evaluate(`!document.querySelector('[aria-label="Connect Codex"]').checkVisibility()
    && document.querySelector('[aria-label="Connect Claude"]').checkVisibility() && window.receipt.sessionActions.length===0`));
  await evaluate(`document.querySelector('${providerRow}').focus();true`);
  await client.send('Page.bringToFront');
  await client.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
  await client.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await until(() => evaluate(`document.querySelector('[aria-label="Connect Codex"]').checkVisibility()`));
  record('native provider keyboard disclosure retains tree-row focus and dispatches no request', await evaluate(`document.activeElement===document.querySelector('${providerRow}')
    && document.querySelector('${providerRow}').getAttribute('aria-expanded')==='true'
    && window.receipt.sessionActions.length===0 && window.receipt.sessionScopes.length===0`));
  await click('button[aria-label="Connect Claude"]');
  record('unauthorized Claude placeholder routes only explicit Claude Connect with an operation ID', await evaluate(`(() => {
    const action=window.receipt.sessionActions.at(-1);return action.type==='connect' && action.providerId==='claude'
      && /^[0-9a-f-]{36}$/u.test(action.operationId) && !document.querySelector('[title="Open session in JsonlView"]');})()`));
  await click('button[aria-label="Connect Codex"]');
  record('Codex placeholder reuses the explicit provider consent intent without a UI-owned grant', await evaluate(`window.receipt.sessionActions.length===2
    && window.receipt.sessionActions[1].type==='connect' && window.receipt.sessionActions[1].providerId==='codex'`));
  await evaluate('window.publishSyntheticGrant()');
  await until(() => evaluate('Boolean(document.querySelector("[aria-labelledby=studio-source-grant-title]"))'));
  record('supplied consent candidate is labelled awaiting authorization rather than an authorized source',await evaluate(`document.querySelector('.studio-tree-candidate').textContent.includes('Awaiting authorization')
    && document.querySelector('.studio-tree-candidate').textContent.includes('Synthetic Codex') && !document.querySelector('.studio-tree-source')`));
  await evaluate(`([...document.querySelectorAll('[aria-labelledby=studio-source-grant-title] button')].find(button=>button.textContent==='Authorize source')).click()`);
  record('consent dispatch carries Host grant and operation IDs without UI-owned authorization', await evaluate(`window.receipt.sessionActions.length===3
    && window.receipt.sessionActions[2].type==='source-grant-confirm' && window.receipt.sessionActions[2].grantId==='grant-1'
    && window.receipt.sessionActions[2].operationId==='operation-1' && !document.querySelector('[title="Open session in JsonlView"]')`));
  await evaluate('window.publishSyntheticSessions()');
  await until(() => evaluate(`document.querySelectorAll('[title="Open session in JsonlView"]').length===2`));
  record('authorized all-sources projection immediately shows both source/session branches without another Connect', await evaluate(`(() => {
    const group=document.querySelector('.studio-session-tree [role="treeitem"][aria-label="Codex"]');
    return group.querySelector('[aria-label="Authorized source sessions"] [title="Open session in JsonlView"]').checkVisibility()
      && group.querySelector('[aria-label="Second source sessions"] [title="Open session in JsonlView"]').checkVisibility()
      && !group.querySelector('[aria-label="Connect Codex"]') && group.querySelector('[aria-label="Connect another Codex source"]')
      && window.receipt.sessionActions.length===3 && window.receipt.sessionScopes.length===0; })()`));
  await captureTreeViewports('authorized');
  await click('.studio-tree-disclosure[title="Authorized source"]');
  record('source collapse hides only its own rows and does not change scope or scan', await evaluate(`!document.querySelector('[aria-label="Authorized source sessions"] button').checkVisibility()
    && document.querySelector('[aria-label="Second source sessions"] button').checkVisibility() && window.receipt.sessionScopes.length===0`));
  await evaluate(`document.querySelector('.studio-tree-disclosure[title="Authorized source"]').closest('[role="treeitem"]').focus();true`);
  await client.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r'});
  await client.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await until(() => evaluate(`document.querySelector('[aria-label="Authorized source sessions"] button').checkVisibility()`));
  record('source keyboard expansion exposes its controlled region while retaining focus and cached ownership', await evaluate(`(() => {
    const button=document.querySelector('.studio-tree-disclosure[title="Authorized source"]'),item=button.closest('[role="treeitem"]');return document.activeElement===item
      && item.getAttribute('aria-expanded')==='true' && button.getAttribute('aria-expanded')==='true' && !item.querySelector(':scope > [role="group"]').hidden
      && window.receipt.sessionScopes.length===0 && window.receipt.sessionActions.length===3;})()`));
  await click('[aria-label="Source actions for Authorized source"]');
  await evaluate(`([...document.querySelectorAll('.studio-tree-source [role="menuitem"]')].find(button=>button.textContent==='Copy source path')).click()`);
  record('compact source menu retains generation-bound actions', await evaluate(`(() => {const action=window.receipt.sessionActions.at(-1);
    return action.type==='source-action' && action.action==='copy-path' && action.selected.sourceId==='source-1' && action.selected.generation==='generation-1';})()`));
  await click('[aria-label="Source actions for Authorized source"]');
  await click('[aria-label="Actions for Current session"]');
  await evaluate(`([...document.querySelectorAll('.studio-tree-session [role="menuitem"]')].find(button=>button.textContent==='Open timeline')).click()`);
  record('compact session menu retains secondary timeline action and exact native identity', await evaluate(`(() => {const action=window.receipt.sessionActions.at(-1);
    return action.type==='session-action' && action.action==='timeline' && action.selected.nativeId==='session-1';})()`));
  await click('[aria-label="Actions for Current session"]');
  await evaluate('window.treeActionsBeforeRemount=window.receipt.sessionActions.length;window.remountSyntheticTree();true');
  await until(() => evaluate(`document.querySelector('[aria-label="Authorized source sessions"] button').checkVisibility()`));
  record('shared drawer remount projects existing authorized histories without Connect or scope side effects', await evaluate(`window.receipt.sessionActions.length===window.treeActionsBeforeRemount
    && window.receipt.sessionScopes.length===0 && window.receipt.sessionBranches.length===0 && document.querySelectorAll('[title="Open session in JsonlView"]').length===2`));
  await evaluate('window.clearSyntheticRows()');
  await until(() => evaluate(`!document.querySelector('#sessions-fixture [title="Open session in JsonlView"]')`));
  if (await evaluate(`document.querySelector('.studio-tree-disclosure[title="Authorized source"]').getAttribute('aria-expanded')==='true'`)) {
    await click('.studio-tree-disclosure[title="Authorized source"]');
    await until(() => evaluate(`document.querySelector('.studio-tree-disclosure[title="Authorized source"]').getAttribute('aria-expanded')==='false'`));
  }
  record('clearing rows and collapsing a source do not initiate a branch read', await evaluate(`window.receipt.sessionBranches.length===0
    && window.receipt.sessionScopes.length===0 && window.receipt.sessionActions.length===window.treeActionsBeforeRemount`));
  await click('.studio-tree-disclosure[title="Authorized source"]');
  record('expanding a missing source page requests only the exact bounded root branch', await evaluate(`window.receipt.sessionBranches.length===1
    && JSON.stringify(window.receipt.sessionBranches[0].target)===JSON.stringify({providerId:'codex',sourceId:'source-1',generation:'generation-1',sort:'activity'})
    && window.receipt.sessionBranches[0].cursors===undefined && window.receipt.sessionScopes.length===0
    && window.receipt.sessionActions.length===window.treeActionsBeforeRemount`));
  await evaluate(`window.publishSyntheticSelectedScope();window.setSyntheticSourceStatus('loading');window.updateSyntheticTree({busy:true});true`);
  await until(() => evaluate(`document.querySelector('.studio-session-tree').getAttribute('aria-busy')==='true'`));
  record('loading state remains distinct from empty and unauthorized states',await evaluate(`document.querySelector('#sessions-fixture').textContent.includes('Loading sessions')
    && !document.querySelector('#sessions-fixture').textContent.includes('No sessions in this page.')`));
  await evaluate(`window.setSyntheticSourceStatus('error');window.updateSyntheticTree({busy:false,status:'Provider unavailable'});true`);
  await until(() => evaluate(`[...document.querySelectorAll('button')].some(button=>button.textContent==='Retry source')`));
  await evaluate(`([...document.querySelectorAll('button')].find(button=>button.textContent==='Retry source')).click()`);
  record('source failure preserves Host unavailable status and explicit existing refresh retry',await evaluate(`document.querySelector('#sessions-fixture').textContent.includes('Provider unavailable')
    && document.querySelector('#sessions-fixture').textContent.includes('Could not load') && window.receipt.sessionActions.at(-1).type==='refresh'
    && !document.querySelector('#sessions-fixture').textContent.includes('No sessions in this page.')`));
  await evaluate(`window.setSyntheticSourceStatus('cached');window.updateSyntheticTree({status:undefined,hasNext:true,hasPrevious:true});true`);
  await until(() => evaluate(`document.querySelector('#sessions-fixture').textContent.includes('No sessions in this page.')`));
  await evaluate(`([...document.querySelectorAll('button')].find(button=>button.textContent==='Next page')).click();([...document.querySelectorAll('button')].find(button=>button.textContent==='Previous page')).click()`);
  record('bounded next and previous page commands remain available in the compact tree',await evaluate(`window.receipt.sessionActions.at(-2).type==='test-next-page'
    && window.receipt.sessionActions.at(-1).type==='test-previous-page'`));
  await click('.studio-tree-disclosure[title="Second source"]');
  await evaluate(`([...document.querySelectorAll('button')].find(button=>button.textContent==='Load more sessions')).click()`);
  record('load-more retains the exact selected source generation',await evaluate(`(() => {const action=window.receipt.sessionActions.at(-1);
    return action.type==='load-more' && action.selected.sourceId==='source-2' && action.selected.generation==='generation-2';})()`));
  await evaluate('window.updateSyntheticTree({enabled:false})');
  await until(() => evaluate(`[...document.querySelectorAll('button')].some(button=>button.textContent==='Enable sessions')`));
  await evaluate(`([...document.querySelectorAll('button')].find(button=>button.textContent==='Enable sessions')).click()`);
  record('disabled feature retains authorized sources and an explicit Enable action without granting or opening',await evaluate(`window.receipt.sessionActions.at(-1).type==='enable'
    && document.querySelector('.studio-tree-source') && !document.querySelector('[title="Open session in JsonlView"]')`));
  await evaluate('window.updateSyntheticTree({enabled:true,hasNext:false,hasPrevious:false});window.publishSyntheticSessions();true');
  await until(() => evaluate(`document.querySelectorAll('[title="Open session in JsonlView"]').length===2`));
  await click('[aria-label="Authorized source sessions"] [title="Open session in JsonlView"]');
  record('primary history click directly opens JsonlView with source, generation and native identity', await evaluate(`(() => {
    const action=window.receipt.sessionActions.at(-1);return action.type==='open' && action.selected.sourceId==='source-1'
      && action.selected.generation==='generation-1' && action.selected.nativeId==='session-1'; })()`));
  await evaluate('window.revokeSyntheticSessions()');
  await until(() => evaluate(`!document.querySelector('[title="Open session in JsonlView"]')`));
  record('revocation immediately replaces authorized histories with actionable unauthorized placeholders', await evaluate(`(() => {
    const root=document.querySelector('#sessions-fixture');return !root.textContent.includes('Current session')
      && !root.textContent.includes('Authorized source') && root.querySelector('[aria-label="Connect Codex"]') && !root.querySelector('.studio-tree-source'); })()`));
  // Exercise the real App/controller/header composition; a manually wired fixture cannot satisfy these checks.
  await setViewport({width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await checkWorkspaceTabs();
  await setViewport({width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await evaluate(`(()=>{window.resourceFixture=false;window.continuityFixture=false;document.body.dataset.pageSize='20';delete document.body.dataset.sessionNavigation;
    delete window.syntheticGeneration;document.body.dataset.generation='bootstrap';
    sessionStorage.removeItem('synthetic-view-state');window.remountRealApp();})()`);
  await until(()=>evaluate(`document.querySelectorAll('[data-row-ordinal]').length===20`));
  await click('.workspace-header .navigator-action'); await drawerIs('sessions'); await paint();
  const resizeMetrics = () => evaluate(`(() => {
    const shell=document.querySelector('.studio-shell')||document.querySelector('.sessions-workbench');
    const separator=shell.querySelector('.studio-left-splitter');
    const pane=shell.querySelector('#studio-drawer:not([hidden]),#sessions-workbench-left:not([hidden]),.studio-query-slot[data-docked="true"]:not([hidden])');
    const center=shell.querySelector('.studio-reader,.sessions-workbench-center');
    return {container:shell.clientWidth,left:pane?.getBoundingClientRect().width??0,center:center.getBoundingClientRect().width,
      preferred:Number(shell.dataset.leftPreferredWidth),min:Number(separator?.getAttribute('aria-valuemin')),max:Number(separator?.getAttribute('aria-valuemax')),
      now:Number(separator?.getAttribute('aria-valuenow')),overlay:shell.dataset.leftOverlay==='true',body:document.body.scrollWidth};})()`);
  const checkResizePosition = async (label,screenshotName) => {
    const geometry=await evaluate(`(() => {
      const shell=document.querySelector('.studio-shell')||document.querySelector('.sessions-workbench');
      const separator=shell.querySelector('.studio-left-splitter');
      const pane=shell.querySelector('#studio-drawer:not([hidden]),#sessions-workbench-left:not([hidden]),.studio-query-slot[data-docked="true"]:not([hidden])');
      const container=shell.getBoundingClientRect(),rail=shell.querySelector('.studio-rail,.sessions-workbench-rail').getBoundingClientRect();
      const p=pane.getBoundingClientRect(),s=separator.getBoundingClientRect();
      const hit=document.elementFromPoint(p.right-1,p.top+Math.min(180,p.height/2));
      return {container:container.toJSON(),rail:rail.toJSON(),pane:p.toJSON(),separator:s.toJSON(),
        edgeDifference:p.right-(s.left+s.width/2),paneFits:p.left>=container.left && p.right<=container.right,
        actualRightEdgeHitIsSeparator:hit===separator,body:document.body.scrollWidth};})()`);
    if(screenshotName) {
      const screenshot=await client.send('Page.captureScreenshot',{format:'png'});
      await writeFile(join(output,screenshotName),Buffer.from(screenshot.data,'base64'));
    }
    positionEvidence.push({label,...geometry,...(screenshotName?{screenshot:screenshotName}:{})});
    await writeFile(join(output,'position-evidence.json'),JSON.stringify(positionEvidence,null,2)+'\n');
    record(label+' has contained pane coordinates aligned with the rail and actual hittable resize edge',
      Math.abs(geometry.rail.left-geometry.container.left)<1 && Math.abs(geometry.rail.width-40)<1
      && Math.abs(geometry.pane.left-geometry.rail.right)<1 && Math.abs(geometry.edgeDifference)<1
      && geometry.paneFits && geometry.actualRightEdgeHitIsSeparator);
    return geometry;
  };
  const beginResize = async () => {
    await evaluate(`document.querySelector('.studio-left-splitter').addEventListener('pointerdown',event=>window.resizePointerId=event.pointerId,{once:true});true`);
    const edge=await evaluate(`(() => {const separator=document.querySelector('.studio-left-splitter');
      const pane=document.querySelector('#studio-drawer:not([hidden]),#sessions-workbench-left:not([hidden]),.studio-query-slot[data-docked="true"]:not([hidden])');
      const r=pane.getBoundingClientRect(),x=r.right-1,y=r.top+Math.min(180,r.height/2);
      return {x,y,hit:document.elementFromPoint(x,y)===separator};})()`);
    assert.ok(edge.hit,'trusted drag must start at the actual visible pane edge, not a separately located separator');
    const point={x:edge.x,y:edge.y};
    await client.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
    await client.send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
    return point;
  };
  const moveResize = async (point,delta) => {
    await client.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x+delta,y:point.y,buttons:1}); await paint();
    return resizeMetrics();
  };
  const endResize = (point,delta=0) => client.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x+delta,y:point.y,button:'left',clickCount:1});
  const resizeKey = async (key,shift=false) => {
    await evaluate(`document.querySelector('.studio-left-splitter').focus();true`);
    const code={ArrowLeft:37,ArrowRight:39,Home:36,End:35,Escape:27}[key];
    await client.send('Input.dispatchKeyEvent',{type:'keyDown',key,code:key,windowsVirtualKeyCode:code,modifiers:shift?8:0});
    await client.send('Input.dispatchKeyEvent',{type:'keyUp',key,code:key,windowsVirtualKeyCode:code}); await paint();
  };
  await click('.workspace-header .navigator-action'); await drawerIs('none');
  await click('.workspace-header .navigator-action'); await drawerIs('sessions'); await paint();
  await evaluate(`window.resizeEffectsBefore=window.realAppReceipt.sent.filter(request=>['STUDIO_INTAKE','STUDIO_CONNECT'].includes(request.type)
    || (request.type==='SESSIONS_REQUEST' && ['open','connect','refresh','add-source'].includes(request.payload.type))).length;true`);
  const initialResize=await resizeMetrics();
  let pointer=await beginResize();
  const dragMiddle=await moveResize(pointer,48); const dragEnd=await moveResize(pointer,112);
  await endResize(pointer,112); await paint();
  await writeFile(join(output,'resize-first-drag.json'),JSON.stringify({initialResize,dragMiddle,dragEnd},null,2));
  record('actual App left edge continuously grows and center shrinks by the exact pointer delta',dragMiddle.left===initialResize.left+48
    && dragEnd.left===initialResize.left+112 && dragEnd.center===initialResize.center-112 && dragEnd.now===dragEnd.left);
  pointer=await beginResize(); const dragLeft=await moveResize(pointer,-48); await endResize(pointer,-48); await paint();
  record('actual App trusted leftward drag continuously shrinks the pane and returns width to the center',dragLeft.left===dragEnd.left-48
    && dragLeft.center===dragEnd.center+48 && dragLeft.now===dragLeft.left);
  await resizeKey('ArrowRight'); const keyRight=await resizeMetrics();
  await resizeKey('ArrowLeft',true); const keyLeft=await resizeMetrics();
  record('left separator keyboard arrows and Shift adjust the same width with correct ARIA values',keyRight.left===dragLeft.left+16
    && keyLeft.left===keyRight.left-64 && keyLeft.now===keyLeft.left);
  await resizeKey('Home'); const atMin=await resizeMetrics(); await resizeKey('End'); const atMax=await resizeMetrics();
  record('separator Home and End respect current usable minimum and center-preserving maximum',atMin.left===atMin.min && atMax.left===atMax.max && atMax.center>=320);
  await resizeKey('Home'); pointer=await beginResize(); await moveResize(pointer,196); await endResize(pointer,196); await paint();
  for (const ending of ['cancel','lost-capture','Escape']) {
    pointer=await beginResize(); await moveResize(pointer,12);
    if(ending==='cancel') await evaluate(`window.dispatchEvent(new PointerEvent('pointercancel',{pointerId:window.resizePointerId,clientX:0,bubbles:true}));true`);
    else if(ending==='lost-capture') await evaluate(`document.querySelector('.studio-left-splitter').dispatchEvent(new PointerEvent('lostpointercapture',{pointerId:window.resizePointerId,bubbles:true}));true`);
    else await resizeKey('Escape');
    await paint(); const settled=await resizeMetrics(); const afterMove=await moveResize(pointer,70); await endResize(pointer,70);
    record('actual App '+ending+' retires resize ownership without closing the pane or accepting later moves '+JSON.stringify({settled,afterMove}),settled.left===afterMove.left
      && await actualPaneMatches(true) && await evaluate(`!document.body.classList.contains('is-resizing-left-pane')`));
  }
  const remembered=await resizeMetrics();
  await click('.studio-rail [aria-label="Material history"]');
  await until(()=>evaluate(`document.querySelector('#studio-workspace-tab-history')?.getAttribute('aria-selected')==='true'`));
  record('route switch preserves the chosen left width', (await resizeMetrics()).preferred===remembered.preferred);
  await click('#studio-workspace-tab-document'); await drawerIs('sessions');
  record('returning to Document restores the effective left width', (await resizeMetrics()).left===remembered.left);
  await click('.workspace-header .navigator-action'); await drawerIs('none');
  record('collapse removes the resize hit target and keeps the glyph collapsed',await evaluate(`!document.querySelector('.studio-left-splitter')`) && await actualPaneMatches(false));
  await click('.workspace-header .navigator-action'); await drawerIs('sessions'); await paint();
  record('reopen restores the same preferred and effective width', (await resizeMetrics()).left===remembered.left);
  pointer=await beginResize(); await moveResize(pointer,8);
  await evaluate(`document.querySelector('.workspace-header .navigator-action').click();true`); await drawerIs('none'); await endResize(pointer,8);
  record('unmounting an active separator retires capture and its body resize state',await evaluate(`!document.body.classList.contains('is-resizing-left-pane') && !document.querySelector('.studio-left-splitter')`));
  await click('.workspace-header .navigator-action'); await drawerIs('sessions'); await paint();
  const beforeContainerClamp=await resizeMetrics();
  await checkResizePosition('embedded wide before host clamp');
  await evaluate(`Object.assign(document.getElementById('fixture-root').style,{width:'360px',marginLeft:'96px'});true`); await paint();
  await until(async()=> (await resizeMetrics()).overlay);
  const contained=await resizeMetrics();
  record('a narrow embedded host region clamps using its own container while retaining preferred width',contained.container===360
    && contained.left<=contained.max && contained.left===288 && contained.preferred===beforeContainerClamp.preferred && contained.center===320);
  await checkResizePosition('embedded 360px host offset 96px in 1280px window','position-embedded-host-360.png');
  await evaluate(`Object.assign(document.getElementById('fixture-root').style,{width:'100%',marginLeft:''});true`); await paint();
  await until(async()=> (await resizeMetrics()).left===beforeContainerClamp.preferred);
  record('restoring container room restores preferred width without another resize action',(await resizeMetrics()).left===beforeContainerClamp.preferred);
  await evaluate(`Object.assign(document.getElementById('fixture-root').style,{width:'360px',marginLeft:'96px'});true`); await paint();
  pointer=await beginResize(); const narrowHostDrag=await moveResize(pointer,-40); await endResize(pointer,-40); await paint();
  record('actual narrow host edge drag shrinks its pane continuously and preserves the underlying center',narrowHostDrag.left===contained.left-40
    && narrowHostDrag.center===contained.center && await actualPaneMatches(true));
  await checkResizePosition('embedded narrow host after trusted edge drag','position-embedded-host-drag.png');
  await evaluate(`Object.assign(document.getElementById('fixture-root').style,{width:'100%',marginLeft:''});true`); await paint();
  record('restoring room after a user drag retains the new chosen width',(await resizeMetrics()).left===narrowHostDrag.preferred);
  // Restore the remembered preference after an explicit user resize, then test passive viewport clamps below.
  await resizeKey('Home'); pointer=await beginResize(); await moveResize(pointer,beforeContainerClamp.preferred-220);
  await endResize(pointer,beforeContainerClamp.preferred-220); await paint();
  // Leave enough reader room for the existing non-modal right detail mode.
  await setViewport({width:1600,height:900,deviceScaleFactor:1,mobile:false});
  await click('[data-row-ordinal="0"] [role="gridcell"]'); await until(()=>iconMatches('right',true)); await paint();
  const withRight=await resizeMetrics();
  record('right detail remains independently open while the shared owner recomputes left bounds',await actualPaneMatches(true)
    && await iconMatches('right',true) && withRight.left<=withRight.max && withRight.preferred===beforeContainerClamp.preferred);
  await checkResizePosition('embedded wide with independent right detail');
  await click('.workspace-header .detail-layout-action'); await until(()=>iconMatches('right',false)); await paint();
  await setViewport({width:1280,height:900,deviceScaleFactor:1,mobile:false});
  record('closing right detail preserves left preference and glyph', (await resizeMetrics()).preferred===beforeContainerClamp.preferred && await actualPaneMatches(true));
  record('resizing dispatches no intake, authorization, refresh or session open',await evaluate(`window.realAppReceipt.sent.filter(request=>['STUDIO_INTAKE','STUDIO_CONNECT'].includes(request.type)
    || (request.type==='SESSIONS_REQUEST' && ['open','connect','refresh','add-source'].includes(request.payload.type))).length===window.resizeEffectsBefore`));
  for (const width of [1280,800,360,1280]) {
    await setViewport({width,height:900,deviceScaleFactor:1,mobile:false}); await paint();
    const metric=await resizeMetrics(); resizeEvidence.push({mode:'embedded',viewport:width,...metric});
    await checkResizePosition('embedded viewport '+width);
    record('resized actual App stays bounded and preserves preference at '+width,metric.body===width && metric.left<=metric.max
      && metric.now===metric.left && metric.preferred===beforeContainerClamp.preferred && await actualPaneMatches(true));
    const screenshot=await client.send('Page.captureScreenshot',{format:'png'});
    await writeFile(join(output,'resize-embedded-'+width+'.png'),Buffer.from(screenshot.data,'base64'));
  }
  const persistedWidth=(await resizeMetrics()).preferred;
  await evaluate(`window.__jsonlViewVscodeApi.setState({...window.__jsonlViewVscodeApi.getState(),filter:{stale:true},rowTypes:{stale:true},sort:{stale:true}});
    window.dispatchEvent(new PageTransitionEvent('pagehide'));true`);
  record('existing state flush retains only layout width while cleared optional query fields stay cleared',await evaluate(`(() => {
    const saved=window.__jsonlViewVscodeApi.getState();return saved.studioLeftPaneWidth===${persistedWidth}
      && !('filter' in saved) && !('rowTypes' in saved) && !('sort' in saved);})()`));
  await evaluate('window.oldResizeDocument=true;true'); await client.send('Page.reload');
  await until(()=>evaluate(`!window.oldResizeDocument && typeof window.showRealApp==='function'`));
  await evaluate('window.showRealApp()'); await until(()=>evaluate(`document.querySelectorAll('[data-row-ordinal]').length===20`));
  await drawerIs('sessions'); await paint();
  const restoredWidth=await resizeMetrics();
  record('full browser reload restores actual App width through the synthetic getState/setState Host port',restoredWidth.left===persistedWidth && restoredWidth.preferred===persistedWidth);
  await setViewport({width:360,height:900,deviceScaleFactor:1,mobile:false});
  await click('.studio-rail [aria-label="Query Studio"]'); await paint();
  const narrowQuery = await evaluate(`(() => {
    const panel = document.querySelector('#studio-workspace-panel-query');
    const tab = document.getElementById(panel.getAttribute('aria-labelledby'));
    const bounds = panel.getBoundingClientRect();
    const studio = panel.querySelector('#query-studio').getBoundingClientRect();
    const rail = document.querySelector('.studio-rail').getBoundingClientRect();
    return {viewport:innerWidth, bodyWidth:document.body.scrollWidth, width:bounds.width,
      selected:tab.getAttribute('aria-selected')==='true' && tab.getAttribute('aria-controls')===panel.id,
      visible:!panel.hidden && !panel.inert,
      contained:bounds.width>0 && bounds.height>0 && bounds.left>=rail.right && bounds.right<=innerWidth
        && bounds.top>=0 && bounds.bottom<=innerHeight && studio.width>0 && studio.height>0
        && studio.left>=bounds.left && studio.right<=bounds.right};
  })()`);
  record('narrow Query workspace stays inside the viewport '+JSON.stringify(narrowQuery), narrowQuery.viewport===360
    && narrowQuery.bodyWidth===narrowQuery.viewport && narrowQuery.visible && narrowQuery.selected && narrowQuery.contained);
  await click('#studio-query-text',{requireHit:true});
  record('narrow Query text field receives pointer focus',await evaluate(`document.activeElement.id==='studio-query-text'`));
  const narrowDraft = 'keep narrow query draft';
  await client.send('Input.insertText',{text:narrowDraft}); await paint();
  await click('#query-studio [aria-label="Close Query Studio"]',{requireHit:true});
  await click('.studio-rail [aria-label="Query Studio"]'); await paint();
  record('narrow Query reopens its existing draft in one activation',await evaluate(`document.querySelector('#studio-query-text').value===${JSON.stringify(narrowDraft)}`));
  const hasNarrowQueryRequest = () => evaluate(`window.realAppReceipt.sent.some(request=>request.type==='GET_ROWS'
    && request.payload.predicate?.op==='text_search' && request.payload.predicate.value===${JSON.stringify(narrowDraft)})`);
  record('narrow Query draft remains staged until Run',!(await hasNarrowQueryRequest()));
  await click('#query-studio [aria-label="Run query"]',{requireHit:true});
  record('narrow Query Run submits the reopened draft',await until(hasNarrowQueryRequest));
  await setViewport({width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await evaluate('window.showResizeStandalone()'); await until(()=>evaluate(`Boolean(document.querySelector('.sessions-workbench'))`)); await paint();
  const standaloneStart=await resizeMetrics(); pointer=await beginResize(); const standaloneDrag=await moveResize(pointer,48); await endResize(pointer,48);
  record('standalone left pane reuses continuous drag and adapts the center',standaloneDrag.left===standaloneStart.left+48
    && standaloneDrag.center===standaloneStart.center-48);
  await resizeKey('ArrowLeft'); const standaloneKey=await resizeMetrics();
  record('standalone keyboard uses the same preferred-width owner',standaloneKey.left===standaloneDrag.left-16);
  await click('.sessions-workbench > .studio-workspace-tabs .navigator-action'); await click('.sessions-workbench > .studio-workspace-tabs .navigator-action'); await paint();
  record('standalone collapse and reopen retain width and expanded glyph',(await resizeMetrics()).left===standaloneKey.left && await iconMatches('left',true,'.sessions-workbench > .studio-workspace-tabs'));
  await click('.sessions-workbench > .studio-workspace-tabs .detail-layout-action'); await paint();
  for (const width of [1280,800,360,1280]) {
    await setViewport({width,height:900,deviceScaleFactor:1,mobile:false}); await paint();
    if(width===360) {
      await until(()=>workbenchPanes(false,true));
      record('narrow resize layout exposes the last-open metadata pane without overlap',await workbenchCloseHit('detail'));
      await click('.sessions-workbench > .studio-workspace-tabs .navigator-action');await until(()=>workbenchPanes(true,false));
    } else if(await evaluate('document.querySelector("#sessions-workbench-detail").hidden')) {
      await click('.sessions-workbench > .studio-workspace-tabs .detail-layout-action');await until(()=>workbenchPanes(true,true));
    }
    const metric=await resizeMetrics(); resizeEvidence.push({mode:'standalone-both',viewport:width,...metric});
    await checkResizePosition('standalone both panes viewport '+width);
    const right=await evaluate(`document.querySelector('#sessions-workbench-detail').getBoundingClientRect().width`);
    record('standalone both-side bounds and independent glyphs remain usable at '+width,metric.body===width && metric.left<=metric.max
      && metric.preferred===standaloneKey.preferred && metric.left+right+40<=width && await iconMatches('left',true,'.sessions-workbench > .studio-workspace-tabs') && await iconMatches('right',width!==360,'.sessions-workbench > .studio-workspace-tabs'));
    const screenshot=await client.send('Page.captureScreenshot',{format:'png'});
    await writeFile(join(output,'resize-standalone-'+width+'.png'),Buffer.from(screenshot.data,'base64'));
  }
  const standalonePersisted=(await resizeMetrics()).preferred;
  await evaluate('window.oldResizeDocument=true;true'); await client.send('Page.reload');
  await until(()=>evaluate(`!window.oldResizeDocument && typeof window.showResizeStandalone==='function'`));
  await evaluate('window.showResizeStandalone()'); await until(()=>evaluate(`Boolean(document.querySelector('.sessions-workbench'))`)); await paint();
  record('standalone shared layout restores its width after full reload through the synthetic state port',(await resizeMetrics()).left===standalonePersisted);
  record('resize browser paths finish without script errors or a stuck drag class',await evaluate(`window.realAppReceipt.errors.length===0 && !document.body.classList.contains('is-resizing-left-pane')`));
  const receipt = {productRevision,sourceManifest:'source-manifest.json',sourceManifestSha256,
    checks,resizeEvidence,positionEvidence,viewports,standaloneViewports,readerGlyphColors,standaloneGlyphColors,browser:await client.send('Browser.getVersion'),
    scope:'real product App plus controlled shared components, synthetic bounded Host replies and sessionStorage-backed getState/setState port for reload tests; no native Host adapter, durable materials, VS Code or installed-host acceptance'};
  await writeFile(join(output,'receipt.json'), `${JSON.stringify(receipt,null,2)}\n`);
  console.log(JSON.stringify(receipt));
  }
} catch (error) {
  if (client) await writeFile(join(output,'failure-state.json'),JSON.stringify(await evaluate(`({pass:window.currentRealTreePass,
    workbench:{held:window.workbenchHeld?.map(request=>request.payload.type),beforeHeld:window.beforeWorkbenchHeld,open:window.heldWorkbenchOpen?.payload},
    documentPaneTrace:window.documentPaneTrace,
    continuity:{open:window.continuityOpen,sourceScroll:window.continuitySourceScroll,
      currentScroll:document.querySelector('[data-session-tree-viewport]')?.scrollTop,frames:window.continuityFrames},
    drawer:document.querySelector('.studio-shell')?.dataset.activeDrawer,busy:document.querySelector('.studio-session-tree')?.getAttribute('aria-busy'),
    sessionButtons:document.querySelectorAll('[title="Open session in JsonlView"]').length,errors:window.realAppReceipt?.errors,
    requests:window.realAppReceipt?.sent.slice(-25).map(request=>({type:request.type,action:request.payload?.type,revision:request.payload?.revision}))})`).catch(()=>({})),null,2));
  if (client) await writeFile(join(output,'failure.json'),JSON.stringify(await evaluate(`({receipt:window.receipt,
    active:document.activeElement?.outerHTML,shell:document.querySelector('.studio-shell')?.outerHTML.slice(0,6000),
    layout:[...document.querySelectorAll('.sessions-workbench button, .sessions-workbench aside')].map(e=>({label:e.getAttribute('aria-label'),rect:e.getBoundingClientRect().toJSON()}))})`).catch(() => ({})),null,2));
  if (client) { const screenshot = await client.send('Page.captureScreenshot', {format:'png'}).catch(() => undefined);
    if (screenshot) await writeFile(join(output,'failure.png'),Buffer.from(screenshot.data,'base64')); }
  throw error;
} finally {
  if (client) { await client.send('Browser.close').catch(() => {}); client.close(); }
  if (browser.exitCode===null) await Promise.race([
    new Promise((done) => browser.once('exit',done)),new Promise((done) => setTimeout(done,3000)),
  ]);
  if (browser.exitCode===null) browser.kill();
  if (!resolve(profile).startsWith(`${resolve(tmpdir())}${sep}jsonlview-app-shell-browser-`)) throw new Error('Unexpected browser profile path');
  await rm(profile,{recursive:true,force:true,maxRetries:3}).catch(() => {});
}
