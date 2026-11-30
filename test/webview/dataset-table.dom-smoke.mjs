// Mounted App/WorkspaceSurface/RecordTable with an isolated synthetic Host. No VS Code or product build.
// node test/webview/dataset-table.dom-smoke.mjs <chromium-executable> <fresh-outside-product-output>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { CdpClient } from '../../scripts/cdp-measurement-lifecycle.mjs';
import { assertOutsideTree } from '../../scripts/path-boundary.mjs';
import { createExecutionIdentity, createExecutionIdentityPlugin } from '../../scripts/execution-identity.mjs';

const product = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const browserPath = process.argv[2];
if (!browserPath || !process.argv[3]) throw new Error('Supply Chromium and a fresh output directory outside the product.');
const output = resolve(process.argv[3]);
await assertOutsideTree(product, output, 'Dataset Table DOM evidence');
await mkdir(output, { recursive: true });
if ((await readdir(output)).length !== 0) throw new Error('Output must be empty; retain earlier evidence.');
const profile = await mkdtemp(join(tmpdir(), 'jsonlview-dataset-table-browser-'));
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: product, encoding: 'utf8', windowsHide: true }).trim();
const diff = execFileSync('git', ['diff', '--binary'], { cwd: product, encoding: 'utf8', windowsHide: true });
const sourcePaths = ['src/webview/App.tsx', 'src/webview/features/workspace/WorkspaceSurface.tsx',
  'src/webview/features/record-query/RecordTable.tsx', 'src/webview/features/record-query/dataset-table.ts',
  'src/webview/features/record-query/use-dataset-table.ts', 'src/webview/features/record-query/use-page-waterfall.ts',
  'src/webview/features/record-query/row-query-controller.ts', 'src/webview/widgets/insights-panel/dataset-column-overview.tsx',
  'src/webview/widgets/insights-panel/dataset-column-overview.css', 'src/webview/styles/record-query.css',
  'src/webview/features/workspace/use-workspace-columns.ts', 'src/webview/features/record-query/DatasetTableControls.tsx',
  'src/webview/features/record-query/accepted-page.ts',
  'src/webview/features/record-query/reveal-controller.ts', 'src/webview/features/record-query/use-physical-reveal.ts',
  'src/webview/features/record-query/use-reveal-dom.ts', 'src/webview/protocol-client.ts',
  'src/profiles/dataset-profile.ts', 'src/shared/row-projection.ts',
  'test/webview/dataset-table.dom-smoke.mjs'];
const sources = await Promise.all(sourcePaths.map(async path => ({ path,
  sha256: createHash('sha256').update(await readFile(join(product, path))).digest('hex') })));
const identity = await createExecutionIdentity({ rootDirectory: product, buildMode: 'test' });
await writeFile(join(output, 'source-manifest.json'), JSON.stringify({ revision, diffSha256: createHash('sha256').update(diff).digest('hex'), sources, identity }, null, 2));
const source = path => JSON.stringify(join(product, path).replaceAll('\\', '/'));
// Receipt-only probes: these replacements observe existing state/seek calls without changing their result.
const tracePlugin = { name: 'dataset-dom-observation', setup(context) {
  context.onLoad({ filter: /[\\/]src[\\/]webview[\\/](App\.tsx|features[\\/]record-query[\\/]RecordTable\.tsx)$/ }, async ({ path }) => {
    let contents = await readFile(path, 'utf8');
    const probe = path.endsWith('App.tsx')
      ? ['stateRef.current = state;', "globalThis.__datasetTrace?.('app-state', {statePhase:state.phase,tab:state.activeTab,mode:state.displayMode,selected:state.selectedOrdinal,revision:state.acceptedRowsRevision,identity:state.acceptedRowsIdentity,pendingRows:Boolean(state.pending.rows)});"]
      : ["virtualizer.scrollToOffset(revealTop);", "globalThis.__datasetTrace?.('seek-before', {index:revealIndex,target:revealTarget,top:scrollRef.current?.scrollTop});\nvirtualizer.scrollToOffset(revealTop);\nglobalThis.__datasetTrace?.('seek-after', {index:revealIndex,target:revealTarget,top:scrollRef.current?.scrollTop});"];
    if (contents.split(probe[0]).length !== 2) throw new Error('DOM observation probe drift: ' + path);
    contents = contents.replace(probe[0], path.endsWith('App.tsx') ? probe[0] + '\n' + probe[1] : probe[1]);
    return { contents, loader: 'tsx', resolveDir: dirname(path) };
  });
} };
await build({ stdin: { resolveDir: product, loader: 'tsx', contents: `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { App } from ${source('src/webview/App.tsx')};
  import { PROTOCOL_VERSION, keyPath } from ${source('src/shared/types.ts')};
  import { recordColumnForPath } from ${source('src/webview/format.ts')};
  import { summarizeDatasetRecord } from ${source('src/profiles/dataset-analysis.ts')};
  import { DatasetProfile } from ${source('src/profiles/dataset-profile.ts')};
  import { resolveRowProjectionPlan } from ${source('src/shared/row-projection.ts')};
  import ${source('src/webview/styles.css')};
  import { isExtensionMessage } from ${source('src/shared/contracts/extension-message.ts')};
  import { VsCodeMessageClient } from ${source('src/webview/protocol-client.ts')};
  import { WebviewRevealController } from ${source('src/webview/features/record-query/reveal-controller.ts')};
  window.receipt = { sent: [], accepted: [], errors: [], trace: [] };
  window.__datasetTrace = (phase, data) => {
    if (window.receipt.activeReveal && window.receipt.trace.length < 128)
      window.receipt.trace.push({ time: performance.now(), phase, ...data });
  };
  const geometry = () => {
    const grid = document.querySelector('.data-grid-scroll');
    const row = grid?.querySelector('[data-row-ordinal="' + window.receipt.activeReveal?.ordinal + '"]');
    const box = row?.getBoundingClientRect(); const viewport = grid?.getBoundingClientRect();
    const headerBottom = grid?.querySelector('.data-grid-header')?.getBoundingClientRect().bottom;
    return { top: grid?.scrollTop, selected: grid?.querySelector('[aria-selected="true"][data-row-ordinal]')?.dataset.rowOrdinal,
      target: box && { top: box.top, bottom: box.bottom }, viewport: viewport && { top: viewport.top, bottom: viewport.bottom }, headerBottom };
  };
  const accept = VsCodeMessageClient.prototype.accept;
  VsCodeMessageClient.prototype.accept = function(message) {
    const before = { ...this.session }; const result = accept.call(this, message);
    if ((result?.type === 'PROFILE_CHANGED' || result?.type === 'ROWS') && window.receipt.accepted.length < 16)
      window.receipt.accepted.push({ type: result.type, requestId: result.requestId,
        ...(result.type === 'PROFILE_CHANGED'
          ? { profileId: result.payload.profileId, profileVersion: result.payload.profileVersion, profileEpoch: result.payload.profileEpoch }
          : { projection: result.payload.projection, profileIds: [...new Set(result.payload.rows.map(row => row.profile?.profileId))] }) });
    if (message?.type === 'REVEAL') window.__datasetTrace('protocol-admission', {
      valid: isExtensionMessage(message), message, before, after: { ...this.session }, accepted: result?.type });
    return result;
  };
  for (const method of ['begin', 'rendered', 'invalidate', 'cancel', 'prepareProjection', 'resumeProjection']) {
    const original = WebviewRevealController.prototype[method];
    WebviewRevealController.prototype[method] = function(...args) {
      window.__datasetTrace('controller-' + method + '-before', {
        requestId: typeof args[0] === 'string' ? args[0] : args[0]?.requestId, target: this.target, pending: this.pending });
      const result = original.apply(this, args);
      window.__datasetTrace('controller-' + method + '-after', { target: this.target, pending: this.pending });
      return result;
    };
  }
  const nativeScrollTo = Element.prototype.scrollTo;
  Element.prototype.scrollTo = function(...args) {
    const observed = this.matches('.data-grid-scroll'); const before = observed && this.scrollTop;
    const result = nativeScrollTo.apply(this, args);
    if (observed) window.__datasetTrace('scrollTo', { args, before, after: this.scrollTop, stack: new Error().stack?.split('\\n').slice(1, 4) });
    return result;
  };
  const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  if (!scrollTop?.get || !scrollTop?.set) throw new Error('Missing native scrollTop descriptor');
  Object.defineProperty(Element.prototype, 'scrollTop', { ...scrollTop, set(value) {
    const before = scrollTop.get.call(this); scrollTop.set.call(this, value);
    if (this.matches('.data-grid-scroll')) window.__datasetTrace('scrollTop-set', {
      value, before, after: scrollTop.get.call(this), stack: new Error().stack?.split('\\n').slice(1, 4) });
  } });
  document.addEventListener('scroll', event => {
    if (event.target?.matches?.('.data-grid-scroll')) window.__datasetTrace('scroll-event', geometry());
  }, true);
  window.addEventListener('error', e => window.receipt.errors.push(e.message));
  window.addEventListener('unhandledrejection', e => window.receipt.errors.push(String(e.reason)));
  Object.assign(document.body.dataset, { documentId: 'dataset-dom', generation: 'g1', startupId: 'dataset-dom-reader', pageSize: '120' });
  const columns = ['status', 'question', 'answer'].map(name => recordColumnForPath(keyPath(name)));
  const raw = Array.from({ length: 120 }, (_, index) => ({ status: ['Ready', 'ready', '1', 1][index % 4], question: 'Question ' + index, answer: 'Answer ' + index }));
  const refs = raw.map((_, index) => ({ generation: 'g1', ordinal: String(index), byteStart: String(index * 100),
    byteEndExclusive: String(index * 100 + 99), contentByteLength: '99', delimiterByteLength: 1, parseState: 'valid' }));
  const datasetProfile = new DatasetProfile();
  let summary = { snapshot: { documentId: 'dataset-dom', generation: 'g1', uri: 'file:///synthetic.jsonl', scheme: 'file',
    sizeBytes: '12000', mtimeMs: 1, prefixFingerprint: 'synthetic', observedAt: '2026-11-22T00:00:00Z' },
    profileId: 'generic', profileVersion: '1', profileEpoch: 1, profileSuggestions: [], indexedBytes: '12000',
    indexedRecords: '120', indexingComplete: true, validRecords: '120', problemRecords: '0' };
  let saved = { studioActiveDrawer: 'none', studioWorkspaceTabState: { version: 1, opened: ['document'], pinned: [], active: 'document' } };
  const reply = (request, type, payload) => window.dispatchEvent(new MessageEvent('message', { data: {
    protocolVersion: PROTOCOL_VERSION, documentId: 'dataset-dom', generation: 'g1', direction: 'host-to-webview',
    delivery: 'reply', requestId: request.requestId, type, payload } }));
  window.reveal = (requestId, ordinal) => {
    window.receipt.activeReveal = { requestId, ordinal };
    const message = {
    protocolVersion: PROTOCOL_VERSION, documentId: 'dataset-dom', generation: 'g1', direction: 'host-to-webview',
    delivery: 'request', requestId, type: 'REVEAL', payload: { sourceId: 'dataset-dom', generation: 'g1', nativeId: 'synthetic-physical', anchorOrdinal: ordinal } };
    window.__datasetTrace('dispatch-before', { valid: isExtensionMessage(message), message, geometry: geometry() });
    const dispatched = window.dispatchEvent(new MessageEvent('message', { data: message }));
    window.__datasetTrace('dispatch-after', { dispatched, geometry: geometry() });
    return { dispatched, valid: isExtensionMessage(message) };
  };
  window.__jsonlViewVscodeApi = { getState: () => saved, setState: value => { saved = value; }, postMessage: request => {
    window.receipt.sent.push(request);
    if (request.type === 'REVEAL_ACK') window.__datasetTrace('ack', { request, geometry: geometry() });
    setTimeout(() => {
      if (request.type === 'READY') reply(request, 'OPENED', summary);
      if (request.type === 'SET_PROFILE') {
        if (request.payload.profileId !== datasetProfile.id) throw new Error('Unexpected Dataset DOM profile request');
        summary = { ...summary, profileId: datasetProfile.id, profileVersion: datasetProfile.version, profileEpoch: summary.profileEpoch + 1 };
        reply(request, 'PROFILE_CHANGED', { profileId: summary.profileId, profileVersion: summary.profileVersion,
          profileEpoch: summary.profileEpoch, columns });
      }
      if (request.type === 'GET_SCHEMA') reply(request, 'SCHEMA', { fields: [], totalFields: 0, complete: true });
      if (request.type === 'GET_DETAIL') reply(request, 'DETAIL', { ref: request.payload.ref, rawPreview: JSON.stringify(raw[Number(request.payload.ref.ordinal)]), rawComplete: true, value: raw[Number(request.payload.ref.ordinal)], problems: [] });
      if (request.type === 'GET_ROWS') {
        const selected = request.payload.columns ?? columns;
        const projection = resolveRowProjectionPlan(request.payload.projection, summary.profileId);
        const rows = raw.map((value, index) => ({ ref: refs[index], genericSummary: value.question,
          cells: selected.map(column => ({ columnId: column.id, kind: typeof value[column.path.tokens[0].value], value: value[column.path.tokens[0].value] })),
          ...(summary.profileId === datasetProfile.id ? { profile: datasetProfile.project({ ref: refs[index], value }, { generation: 'g1' }) } : {}),
          ...(projection.dataset ? { dataset: summarizeDatasetRecord(value) } : {}),
          ...(projection.conversation ? { conversation: { parts: [{ role: 'user', label: 'user', text: value.question, path: keyPath('question') }], truncated: false } } : {}) }));
        reply(request, 'ROWS', { columns: selected, rows, projection, anchorOrdinal: '119', hasBefore: false, hasAfter: false, indexedRecords: '120', totalRecords: '120' });
      }
    }, 0);
  } };
  createRoot(document.getElementById('root')).render(<App />);
` }, bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' }, tsconfig: join(product, 'tsconfig.json'),
  plugins: [createExecutionIdentityPlugin({ identity }), tracePlugin], outfile: join(output, 'fixture.js') });
await writeFile(join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}</style><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script src="fixture.js"></script></body></html>');

const browser = spawn(browserPath, ['--headless=new', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`, 'about:blank'],
{ windowsHide: true, stdio: 'ignore' });
let client;
const checks = [];
const pause = () => new Promise(done => setTimeout(done, 25));
const until = async read => {
  const deadline = performance.now() + 10_000;
  let lastError;
  while (performance.now() < deadline) {
    try { const result = await read(); if (result) return result; } catch (error) { lastError = error; }
    await pause();
  }
  throw new Error('Timed out waiting for dataset DOM state', { cause: lastError });
};
const evaluate = async expression => {
  const value = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (value.exceptionDetails) throw new Error(value.result?.description ?? value.exceptionDetails.text);
  return value.result.value;
};
const settle = () => evaluate('new Promise(done => requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done))))');
const click = async expression => {
  const point = await evaluate(`(() => { const e=(${expression}); if (!e) throw new Error('Missing click target');
    const r=e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
  await settle();
};
const snapshot = () => evaluate(`(() => { const grid=document.querySelector('.data-grid-scroll'); const viewport=grid.getBoundingClientRect();
  const headerElement=grid.querySelector('.data-grid-header'); const header=headerElement.getBoundingClientRect();
  const first=[...grid.querySelectorAll('[data-row-ordinal]')].map(row=>({row,box:row.getBoundingClientRect()}))
    .filter(x=>x.box.bottom>header.bottom+.5 && x.box.top<viewport.bottom).sort((a,b)=>a.box.top-b.box.top)[0];
  return {sameGrid:grid===window.retainedGrid, grids:document.querySelectorAll('.data-grid-scroll').length,
    virtualizers:document.querySelectorAll('.virtual-space').length, headerHeight:header.height,
    datasetHeader:headerElement.dataset.datasetColumns==='true', headerCharts:headerElement.querySelectorAll('.dataset-header-microchart').length,
    indexHeader:[...headerElement.querySelectorAll('[role="columnheader"]')].some(e=>e.textContent.trim()==='#'),
    overviewHidden:document.querySelector('.dataset-column-overview-body')?.hidden,
    largeCharts:document.querySelectorAll('.dataset-distribution-card .dataset-distribution-chart').length,
    details:document.querySelectorAll('.dataset-column-overview-summary').length,
    height:grid.clientHeight, mode:grid.dataset.displayMode, ordinal:first?.row.dataset.rowOrdinal,
    offset:first ? Math.round((header.bottom-first.box.top)*100)/100 : null,
    selected:[...grid.querySelectorAll('[aria-selected="true"][data-row-ordinal]')].map(row=>row.dataset.rowOrdinal),
    mounted:grid.querySelectorAll('[data-row-ordinal]').length, requests:window.receipt.sent.filter(x=>x.type==='GET_ROWS').length}; })()`);
// Dataset Table headers retain their measured microchart height in both disclosure states.
const checkHeader = (value, label, expectedHeaderHeight) => {
  assert.equal(value.headerHeight, expectedHeaderHeight, label);
  assert.equal(value.datasetHeader, expectedHeaderHeight === 78, label);
  assert.equal(value.headerCharts > 0, expectedHeaderHeight === 78, label);
};
const checkAnchor = (value, label, expectedHeaderHeight = 30) => {
  assert.equal(value.sameGrid, true, label); assert.equal(value.grids, 1, label); assert.equal(value.virtualizers, 1, label);
  checkHeader(value, label, expectedHeaderHeight); assert.equal(value.ordinal, '60', label); assert.ok(Math.abs(value.offset - 7) <= 1, label);
  assert.ok(value.mounted < 80, label); checks.push({ label, ...value });
};
const capture = async name => {
  const shot = await client.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await writeFile(join(output, `${name}.png`), Buffer.from(shot.data, 'base64'));
};
try {
  const port = await until(async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  client = new CdpClient(targets.find(target => target.type === 'page').webSocketDebuggerUrl); await client.open();
  await client.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
  await client.send('Page.navigate', { url: pathToFileURL(join(output, 'index.html')).href });
  await until(() => evaluate('document.querySelectorAll("[data-row-ordinal]").length>0 && document.querySelector(".data-grid-scroll").getAttribute("aria-busy")==="false"'));
  await evaluate('window.retainedGrid=document.querySelector(".data-grid-scroll");window.retainedGrid.scrollTop=1807;window.retainedGrid.dispatchEvent(new Event("scroll"))');
  await until(() => evaluate(`Boolean(document.querySelector('[data-row-ordinal="70"]'))`));
  await click(`document.querySelector('[data-row-ordinal="70"] [role=gridcell]')`);
  await evaluate('window.retainedGrid.scrollTop=1807;window.retainedGrid.dispatchEvent(new Event("scroll"))'); await settle();
  checkAnchor(await snapshot(), 'ordinary table anchor');
  await click(`document.querySelector('button[aria-label="Dataset Table"]')`);
  await until(() => evaluate(`Boolean(document.querySelector('button[aria-label="Dataset overview"]'))`));
  const profileTransition = await evaluate(`(() => {
    const request = window.receipt.sent.find(message => message.type === 'SET_PROFILE');
    const profile = window.receipt.accepted.find(message => message.type === 'PROFILE_CHANGED' && message.requestId === request?.requestId);
    const rows = window.receipt.accepted.findLast(message => message.type === 'ROWS');
    const rowsRequest = window.receipt.sent.find(message => message.type === 'GET_ROWS' && message.requestId === rows?.requestId);
    return { requested: request?.payload, profile, rows, requestedProjection: rowsRequest?.payload.projection,
      rowsAfterProfile: window.receipt.accepted.indexOf(rows) > window.receipt.accepted.indexOf(profile) };
  })()`);
  assert.deepEqual(profileTransition.requested, { profileId: 'dataset' });
  assert.deepEqual(profileTransition.profile, { type: 'PROFILE_CHANGED', requestId: profileTransition.profile?.requestId,
    profileId: 'dataset', profileVersion: '1', profileEpoch: 2 });
  assert.equal(profileTransition.rowsAfterProfile, true);
  assert.deepEqual(profileTransition.requestedProjection, { conversation: true, dataset: true });
  assert.deepEqual(profileTransition.rows?.projection, profileTransition.requestedProjection);
  assert.deepEqual(profileTransition.rows?.profileIds, ['dataset']);
  await settle(); const collapsed = await snapshot(); checkAnchor(collapsed, 'collapsed overview', 78);
  assert.equal(await evaluate(`document.querySelector('button[aria-label="Dataset overview"]').getAttribute('aria-expanded')`), 'false');
  assert.equal(collapsed.indexHeader, true); assert.equal(collapsed.headerCharts, 3);
  assert.equal(collapsed.overviewHidden, true); assert.equal(collapsed.largeCharts, 0); assert.equal(collapsed.details, 0);
  await capture('dataset-collapsed');
  await click(`document.querySelector('button[aria-label="Dataset overview"]')`);
  const expanded = await snapshot(); checkAnchor(expanded, 'expanded overview', 78); assert.ok(expanded.height < collapsed.height);
  assert.equal(expanded.indexHeader, true); assert.equal(expanded.headerCharts, collapsed.headerCharts);
  assert.equal(expanded.overviewHidden, false); assert.equal(expanded.largeCharts, 3); assert.equal(expanded.details, 1);
  await capture('dataset-expanded');
  assert.equal(expanded.requests, collapsed.requests, 'Expanding the accepted Dataset page must not issue GET_ROWS');
  assert.ok(await evaluate(`Boolean(document.querySelector('button[aria-label="Select exact $.status (string): Ready"]'))`));
  await click('[...document.querySelectorAll(".display-mode-switch button")].find(e=>e.textContent==="Conversation")');
  const conversation = await snapshot(); checkAnchor(conversation, 'conversation switch'); assert.equal(conversation.mode, 'conversation');
  assert.equal(conversation.requests, expanded.requests); assert.ok(conversation.selected.includes('70'));
  await client.send('Emulation.setDeviceMetricsOverride', { width: 980, height: 680, deviceScaleFactor: 1, mobile: false }); await settle();
  checkAnchor(await snapshot(), 'expanded conversation resize');
  await click('[...document.querySelectorAll(".display-mode-switch button")].find(e=>e.textContent==="Table")');
  checkAnchor(await snapshot(), 'table switch after resize', 78);
  for (const expandedState of [true, false]) {
    const now = await evaluate(`document.querySelector('button[aria-label="Dataset overview"]').getAttribute('aria-expanded')==='true'`);
    if (now !== expandedState) await click(`document.querySelector('button[aria-label="Dataset overview"]')`);
    const id = expandedState ? 'expanded-reveal' : 'collapsed-reveal'; const ordinal = expandedState ? '100' : '90';
    const requestsBefore = (await snapshot()).requests;
    const dispatch = await evaluate(`window.reveal(${JSON.stringify(id)},${JSON.stringify(ordinal)})`);
    assert.deepEqual(dispatch, { dispatched: true, valid: true });
    await until(() => evaluate(`window.receipt.sent.some(x=>x.type==='REVEAL_ACK'&&x.requestId===${JSON.stringify(id)}&&x.payload.outcome==='shown')`));
    assert.equal(await evaluate(`(() => { const g=document.querySelector('.data-grid-scroll');const h=g.querySelector('.data-grid-header').getBoundingClientRect();
      const r=g.querySelector('[data-row-ordinal="${ordinal}"]').getBoundingClientRect(); const b=g.getBoundingClientRect();
      return r.top>=h.bottom-1 && r.bottom<=b.bottom+1; })()`), true);
    const trace = await evaluate('window.receipt.trace');
    assert.ok(trace.length < 128, 'The bounded observation trace must not be truncated');
    const admission = trace.find(event => event.phase === 'protocol-admission' && event.message?.requestId === id);
    assert.ok(admission?.valid); assert.equal(admission.accepted, 'REVEAL');
    assert.equal(admission.before.documentId, 'dataset-dom'); assert.equal(admission.before.generation, 'g1');
    assert.equal(admission.before.epoch, admission.message.epoch);
    const target = trace.find(event => event.phase === 'controller-begin-after' && event.target?.requestId === id);
    const seek = trace.find(event => event.phase === 'seek-after' && event.target?.requestId === id);
    assert.equal(target?.target.payload.anchorOrdinal, ordinal); assert.equal(target?.pending, true);
    assert.equal(seek?.index, Number(ordinal));
    const acknowledgments = trace.filter(event => event.phase === 'ack' && event.request.requestId === id);
    assert.equal(acknowledgments.length, 1);
    const ack = acknowledgments[0];
    assert.deepEqual(ack.request, { protocolVersion: 1, direction: 'webview-to-host', delivery: 'reply',
      type: 'REVEAL_ACK', documentId: 'dataset-dom', generation: 'g1', requestId: id,
      payload: { anchorOrdinal: ordinal, outcome: 'shown', renderedOrdinal: ordinal } });
    assert.ok(admission.time <= target.time && target.time <= seek.time && seek.time <= ack.time);
    assert.equal(ack.geometry.selected, ordinal);
    assert.ok(ack.geometry.target.top >= ack.geometry.headerBottom - 1
      && ack.geometry.target.bottom <= ack.geometry.viewport.bottom + 1, 'Target must already be visible when ACK is emitted');
    const after = await snapshot();
    assert.equal(after.requests, requestsBefore, 'Local reveal must not issue GET_ROWS');
    assert.equal(after.sameGrid, true); assert.equal(after.grids, 1); assert.equal(after.virtualizers, 1);
    checkHeader(after, id, 78); assert.deepEqual(after.selected, [ordinal]);
    assert.equal(after.indexHeader, true); assert.equal(after.headerCharts, collapsed.headerCharts);
    assert.equal(after.largeCharts, expandedState ? expanded.largeCharts : 0);
    assert.equal(after.details, expandedState ? 1 : 0);
    checks.push({ label: id, ordinal, ack: 'shown', requests: after.requests, acknowledgedGeometry: ack.geometry });
  }
  assert.deepEqual(await evaluate('window.receipt.errors'), []);
  await writeFile(join(output, 'receipt.json'), JSON.stringify({ revision, checks, browser: await client.send('Browser.getVersion'),
    evidence: 'Mounted real App, WorkspaceSurface, RecordTable and TanStack virtualizer with synthetic bounded Host replies.',
    limitations: 'No VS Code, installed artifact, performance or human acceptance. Native pointer clicks drive presentation; reveal uses a synthetic Host request.',
    profileTransition, trace: await evaluate('window.receipt.trace'), profile }, null, 2));
  console.log(JSON.stringify({ ok: true, checks: checks.map(item => item.label), output }));
} catch (error) {
  const context = client ? await evaluate('({errors:window.receipt?.errors,sent:window.receipt?.sent?.map(x=>x.type),activeReveal:window.receipt?.activeReveal,trace:window.receipt?.trace,body:document.body.innerText.slice(0,3000)})').catch(() => undefined) : undefined;
  await writeFile(join(output, 'failure.json'), JSON.stringify({ revision, checks, failure: String(error.message), context }, null, 2)); throw error;
} finally {
  if (client) { await client.send('Browser.close').catch(() => {}); client.close(); }
  // Keep this exact owned temporary profile with its receipt; no shared browser process is touched.
  if (browser.exitCode === null && browser.signalCode === null) browser.kill();
}
