// Opt-in mounted React + real TanStack geometry check. Requires an admitted browser/build slot.
// node test/webview/waterfall-integration.dom-smoke.mjs <chromium-executable> <fresh-outside-product-output>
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
if (!browserPath || !process.argv[3]) throw new Error('Supply a Chromium executable and fresh output directory outside the product.');
const output = resolve(process.argv[3]);
await assertOutsideTree(product, output, 'Waterfall mounted evidence');
await mkdir(output, { recursive: true });
if ((await readdir(output)).length !== 0) throw new Error('Output must be empty; retain earlier evidence.');
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: product, encoding: 'utf8', windowsHide: true }).trim();
const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: product, encoding: 'utf8', windowsHide: true }).trim();
const identity = await createExecutionIdentity({ rootDirectory: product, buildMode: 'test' });
const selectedPaths = ['src/webview/features/record-query/use-page-waterfall.ts', 'src/webview/features/record-query/use-waterfall-table.ts',
  'src/webview/features/record-query/use-waterfall-preference.ts', 'src/webview/features/record-query/RecordTable.tsx',
  'src/webview/runtime/app-runtime.ts', 'src/webview/startup-handshake.ts', 'src/shared/execution-identity.ts',
  'esbuild.mjs', 'package.json', 'pnpm-lock.yaml', 'tsconfig.json', 'scripts/execution-identity.mjs', 'scripts/react-compiler.mjs',
  'src/webview/features/record-query/PageWaterfall.tsx', 'src/webview/features/record-query/accepted-page.ts',
  'src/webview/features/record-query/use-physical-reveal.ts', 'src/webview/features/record-query/reveal-controller.ts',
  'src/webview/features/record-query/use-reveal-dom.ts',
  'src/webview/features/record-query/RecordQueryBanner.tsx', 'src/webview/features/record-query/conversation-row.tsx',
  'src/webview/styles/scrollbars.css', 'src/webview/styles/workspace-header.css',
  'src/webview/features/workspace/WorkspaceSurface.tsx', 'src/webview/styles/layout.css', 'src/webview/styles/page-waterfall.css',
  'src/webview/state.ts', 'src/webview/App.tsx', 'src/extension/waterfall-preference.ts', 'test/webview/waterfall-integration.dom-smoke.mjs'];
const sourceManifest = await Promise.all(selectedPaths.map(async path => ({ path,
  sha256: createHash('sha256').update(await readFile(join(product, path))).digest('hex') })));
await writeFile(join(output, 'source-manifest.json'), JSON.stringify({ revision, tree, executionIdentity: identity, files: sourceManifest }, null, 2));
const source = path => JSON.stringify(join(product, path).replaceAll('\\', '/'));
await build({ stdin: { resolveDir: product, loader: 'tsx', contents: `
  import React, { useLayoutEffect, useReducer, useRef, useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import { usePageWaterfall } from ${source('src/webview/features/record-query/use-page-waterfall.ts')};
  import { usePhysicalReveal } from ${source('src/webview/features/record-query/use-physical-reveal.ts')};
  import { GRID_HEADER_HEIGHT, GRID_ROW_HEIGHT } from ${source('src/webview/features/record-query/viewport-anchor.ts')};
  import { RecordTable } from ${source('src/webview/features/record-query/RecordTable.tsx')};
  import { PageWaterfall } from ${source('src/webview/features/record-query/PageWaterfall.tsx')};
  import { RecordQueryBanner } from ${source('src/webview/features/record-query/RecordQueryBanner.tsx')};
  import { createInitialState, workspaceReducer } from ${source('src/webview/state.ts')};
  import { VsCodeMessageClient } from ${source('src/webview/protocol-client.ts')};
  import { createAppMessageObservers } from ${source('src/webview/runtime/app-runtime.ts')};
  import { createStudioReaderRuntime } from ${source('src/webview/features/studio-reader/runtime.ts')};
  import { WaterfallPreferenceOwner } from ${source('src/extension/waterfall-preference.ts')};
  import { keyPath } from ${source('src/shared/types.ts')};
  import ${source('src/webview/styles.css')};
  window.receipt = { sent: [], writes: [], scrolls: [], profileReads: 0, errors: [] };
  window.addEventListener('error', () => window.receipt.errors.push('window-error'));
  window.addEventListener('unhandledrejection', () => window.receipt.errors.push('unhandled-rejection'));
  const realScroll = Element.prototype.scrollTo;
  Element.prototype.scrollTo = function(...args) {
    if (this.classList.contains('data-grid-scroll')) window.receipt.scrolls.push({ panel: this.closest('[data-fixture-panel]')?.dataset.fixturePanel, top: args[0]?.top });
    return realScroll.apply(this, args);
  };
  const storage = { get: () => { try { return JSON.parse(sessionStorage.getItem('waterfall-seed')); } catch { return undefined; } },
    update: async (_key, value) => { if (window.failSave) throw new Error('synthetic failure');
      sessionStorage.setItem('waterfall-seed', JSON.stringify(value)); window.receipt.writes.push(value); } };
  const owner = new WaterfallPreferenceOwner(storage);
  const columns = [{ id: '__ordinal', label: '#', source: 'system' }];
  function rows(offset = 0, generation = 'g1', conversation = false) {
    return Array.from({ length: 120 }, (_, index) => {
      const ordinal = index + offset;
      const point = { version: 1, scope: 'event', measurement: { kind: 'point', clock: 'unix', atUnixNs: String(BigInt(index + 1) * 1000000000n), role: 'event' },
        evidence: [{ metric: 'at', path: keyPath('timestamp'), unit: 'unix-ns' }] };
      const profile = { profileId: 'codex-rollout', eventKind: index === 42 ? 'tool_call' : index === 48 ? 'tool_result' : 'message',
        summary: 'Synthetic event', confidence: 'source', evidence: [{ field: 'toolCallId', path: keyPath('payload', 'call_id') }],
        ...(index === 42 || index === 48 ? { sessionId: 'synthetic', turnId: 'turn', toolCallId: 'call' } : {}), timing: point };
      const row = { ref: { generation, ordinal: String(ordinal), byteStart: String(ordinal * 3), byteEndExclusive: String(ordinal * 3 + 2),
        contentByteLength: '2', delimiterByteLength: 1, parseState: 'valid' }, cells: [], genericSummary: 'Synthetic event' };
      if (conversation) row.conversation = { parts: [{ role: 'assistant', label: 'Assistant', text: 'Synthetic reply', path: keyPath('message') }], truncated: false };
      Object.defineProperty(row, 'profile', { get: () => { window.receipt.profileReads++; return profile; } });
      return row;
    });
  }
  function summary(documentId, generation = 'g1', epoch = 1) { return { snapshot: { documentId, generation, epoch, uri: 'file:///synthetic.jsonl', scheme: 'file',
    sizeBytes: '360', mtimeMs: 0, prefixFingerprint: 'synthetic', observedAt: '2026-01-01T00:00:00Z' }, profileId: 'codex-rollout',
    profileVersion: '1', profileEpoch: 1, profileSuggestions: [], indexedBytes: '360', indexedRecords: '120', validRecords: '120', problemRecords: '0', indexingComplete: true }; }
  window.readExpandedReveal = (id = 'native', ordinal = '42') => {
    const panel = window.panels[id], root = document.querySelector('[data-fixture-panel="' + id + '"]');
    const bounds = element => element ? element.getBoundingClientRect().toJSON() : null;
    const viewport = element => {
      if (!element) return null;
      const rect = bounds(element), top = rect.top + element.clientTop, left = rect.left + element.clientLeft;
      return { top, left, bottom: top + element.clientHeight, right: left + element.clientWidth,
        width: element.clientWidth, height: element.clientHeight };
    };
    const intersection = (...rects) => {
      if (rects.some(rect => !rect)) return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
      const top = Math.max(...rects.map(rect => rect.top)), left = Math.max(...rects.map(rect => rect.left));
      const right = Math.max(left, Math.min(...rects.map(rect => rect.right)));
      const bottom = Math.max(top, Math.min(...rects.map(rect => rect.bottom)));
      return { top, bottom, left, right, width: right - left, height: bottom - top };
    };
    const grid = root.querySelector('.data-grid-scroll'), header = grid.querySelector('.data-grid-header');
    const row = grid.querySelector('[data-row-ordinal="' + ordinal + '"][data-row-generation="' + panel.state.summary.snapshot.generation + '"]');
    const overview = root.querySelector('.page-waterfall'), body = root.querySelector('.waterfall-body');
    const heading = root.querySelector('.waterfall-heading'), expand = root.querySelector('.waterfall-expand');
    const plot = root.querySelector('.waterfall-svg'), control = root.querySelector('.waterfall-toolbar input, .waterfall-toolbar button');
    const pane = viewport(root), region = viewport(root.querySelector('.record-page-body'));
    const chart = bounds(overview), bodyViewport = viewport(body);
    const snapshot = panel.state.summary.snapshot;
    return { pane, region, ordinaryRowHeight: GRID_ROW_HEIGHT, banner: bounds(root.querySelector('.query-limit-banner')), grid: { ...bounds(grid),
        clientHeight: grid.clientHeight, clientWidth: grid.clientWidth, scrollWidth: grid.scrollWidth },
      gridViewport: viewport(grid), clippedGrid: intersection(viewport(grid), region, pane), header: bounds(header), row: bounds(row),
      chartHeight: chart.height, heading: bounds(heading), expand: bounds(expand),
      chartChromeHeight: bounds(heading).height + overview.offsetHeight - overview.clientHeight,
      headingVisible: intersection(bounds(heading), chart, region, pane), expandVisible: intersection(bounds(expand), chart, region, pane),
      body: bodyViewport && { ...bodyViewport, scrollHeight: body.scrollHeight, scrollTop: body.scrollTop },
      plot: bounds(plot), plotVisible: intersection(bounds(plot), bodyViewport, chart, region, pane),
      control: bounds(control), controlVisible: intersection(bounds(control), bodyViewport, chart, region, pane),
      expanded: panel.binding.view.expanded, canInteract: panel.binding.view.canInteract, svg: !!plot,
      hidden: document.hidden, scrollTop: grid.scrollTop, scrollLeft: grid.scrollLeft,
      modelKey: panel.binding.view.model?.modelKey, scope: panel.binding.view.model?.scope,
      revision: panel.state.acceptedRowsRevision, pageRefs: panel.state.rows.map(row => row.ref),
      session: { documentId: snapshot.documentId, generation: snapshot.generation, epoch: snapshot.epoch },
      selectedRef: panel.state.selectedRef, targetRef: panel.state.rows.find(row => row.ref.ordinal === ordinal).ref,
      rowsRequests: window.receipt.sent.filter(value => value.type === 'GET_ROWS').length,
      writes: window.receipt.writes.length,
      recordScrolls: window.receipt.scrolls.filter(value => value.panel === id).length };
  };
  function makePanel(id, studio) {
    const events = new EventTarget();
    const address = { generation: 'a'.repeat(32), attachmentId: studio ? '11111111-1111-4111-8111-111111111111' : '22222222-2222-4222-8222-222222222222', navigationRevision: 1 };
    const session = { documentId: id, generation: 'g1', epoch: 1 };
    const publish = (type, payload, requestId = '') => {
      const message = { protocolVersion: 1, direction: 'host-to-webview', delivery: type === 'REVEAL' ? 'request' : requestId ? 'reply' : 'broadcast', type,
        ...client.session, requestId, payload };
      events.dispatchEvent(new MessageEvent('message', { data: studio
        ? { ...address, type: 'STUDIO_READER_MESSAGE', protocolVersion: 1, payload: message } : message }));
    };
    const post = envelope => {
      const request = studio ? envelope.payload : envelope;
      window.receipt.sent.push({ panel: id, type: request.type, ref: request.payload?.ref, requestId: request.requestId,
        ...(request.type === 'REVEAL_ACK' ? { payload: request.payload,
          session: { documentId: request.documentId, generation: request.generation, epoch: request.epoch },
          geometry: window.readExpandedReveal(id, request.payload.anchorOrdinal) } : {}) });
      if (request.type === 'SET_WATERFALL_PREFERENCE') void owner.set(request.payload).then(value => publish('WATERFALL_PREFERENCE', value, request.requestId));
    };
    const runtime = studio ? createStudioReaderRuntime({ ...address, type: 'STUDIO_READER_ATTACHED', protocolVersion: 1,
      source: { uri: 'file:///synthetic.jsonl', ...session, pageSize: 120, waterfallPreference: owner.read() } }, post, events,
      { sessionsVisible: true, leftPaneControls: 'sessions-workbench-left', onToggleSessions() {} })
      : { session, startupId: id, pageSize: 120, waterfallPreference: owner.read(), api: { getState() {}, setState() {}, postMessage: post },
          subscribe: listener => { events.addEventListener('message', listener); return () => events.removeEventListener('message', listener); } };
    const client = new VsCodeMessageClient(runtime.api, runtime.session);
    const preferenceMessages = createAppMessageObservers(client);
    const unsubscribe = owner.subscribe(value => publish('WATERFALL_PREFERENCE', value));
    const initialRows = rows();
    const deliver = (type, payload) => ({ protocolVersion: 1, direction: 'host-to-webview', delivery: 'reply', ...client.session, requestId: 'seed', type, payload });
    const rowPage = data => ({ rows: data, columns, anchorOrdinal: data[0]?.ref.ordinal ?? '0', hasBefore: false, hasAfter: false, indexedRecords: '120', totalRecords: '120' });
    let initial = workspaceReducer(createInitialState(), { type: 'MESSAGE_RECEIVED', message: deliver('OPENED', summary(id)) });
    initial = workspaceReducer(initial, { type: 'MESSAGE_RECEIVED', message: deliver('ROWS', rowPage(initialRows)) });
    return function Panel() {
      const [state, dispatch] = useReducer(workspaceReducer, initial);
      const stateRef = useRef(state); stateRef.current = state;
      const [active, setActive] = useState(true); const [reveal, setReveal] = useState(false);
      const [geometryCase, setGeometryCase] = useState({ banner: false, wide: false });
      const physical = usePhysicalReveal({ getSession: () => client.session,
        isLocal: message => stateRef.current.rows.some(row => row.ref.generation === message.generation && row.ref.ordinal === message.payload.anchorOrdinal),
        load: () => undefined, // This geometry scenario uses an already accepted local page; App tests cover paging.
        acknowledge: (message, payload) => client.acknowledgeReveal(message, payload) }, active, true);
      const binding = usePageWaterfall({ state, runtime, client, active,
        revealPending: reveal || physical.revealController.pending || physical.queuedReveal !== undefined || physical.revealTarget !== undefined,
        observeMessage: preferenceMessages.observe,
        onEnterReading: () => dispatch({ type: 'SET_VIEWPORT_MODE', mode: 'reading' }),
        onInspect: ref => { dispatch({ type: 'SELECT_ROW', ref }); client.send('GET_DETAIL', { ref }); } });
      useLayoutEffect(() => runtime.subscribe(preferenceMessages.forward(message => {
        if (message.type !== 'REVEAL') return;
        dispatch({ type: 'SET_VIEWPORT_MODE', mode: 'reading' });
        dispatch({ type: 'SELECT_ROW', ordinal: message.payload.anchorOrdinal });
        physical.queueReveal(message);
      })), []);
      useLayoutEffect(() => () => { unsubscribe(); runtime.dispose?.(); }, []);
      window.panels[id] = { binding, state, setActive, setReveal, setGeometryCase,
        setDisplayMode: mode => dispatch({ type: 'SET_DISPLAY_MODE', mode }),
        select: ordinal => { dispatch({ type: 'SET_FOLLOW_MODE', enabled: false }); dispatch({ type: 'SELECT_ROW', ordinal }); },
        physicalReveal: (ordinal, requestId) => publish('REVEAL', { sourceId: id, generation: client.session.generation,
          nativeId: 'fixture-local-physical', anchorOrdinal: ordinal }, requestId),
        following: () => { dispatch({ type: 'SET_FOLLOW_MODE', enabled: true }); dispatch({ type: 'SET_VIEWPORT_MODE', mode: 'following' }); },
        replace: (offset = 0, generation = client.session.generation, epoch = client.session.epoch, conversation = false) => {
          client.setSession({ documentId: id, generation, epoch });
          dispatch({ type: 'MESSAGE_RECEIVED', message: deliver('OPENED', summary(id, generation, epoch)) });
          dispatch({ type: 'MESSAGE_RECEIVED', message: deliver('ROWS', rowPage(rows(offset, generation, conversation))) });
        }, publish };
      return <div data-fixture-panel={id} className="workspace-tab-panel"
        style={{ display: 'flex', flex: '0 0 690px', flexDirection: 'column', width: 690, height: 630, minHeight: 0, gap: 0 }}>
        {geometryCase.banner ? <RecordQueryBanner scan={{ examinedRecords: '120', examinedBytes: '360',
          cursorOrdinal: '119', direction: 'forward', truncatedReason: 'hydration_limit' }}
          sort={{ columnId: '__ordinal', direction: 'asc' }} pageIdentity={String(state.acceptedRowsRevision)} /> : null}
        <div className="record-page-body has-page-waterfall"
          style={{ '--record-table-min-height': (2 * GRID_HEADER_HEIGHT + GRID_ROW_HEIGHT) + 'px' }}>
          <PageWaterfall {...binding.view} /><RecordTable sessionId={id} rows={state.rows} columns={columns} loading={false}
            displayMode={state.displayMode}
            selectedOrdinal={state.selectedOrdinal} selectedRef={state.selectedRef} waterfall={binding.table}
            revealTarget={physical.revealTarget} onRevealRendered={physical.onRevealRendered}
            onSelect={ref => dispatch({ type: 'SELECT_ROW', ref })} columnWidths={geometryCase.wide ? { __ordinal: 900 } : {}} onColumnWidthChange={() => {}} onColumnOrderChange={() => {}}
            followMode={state.followMode} viewportMode={state.viewportMode} latestGeneration={state.summary?.snapshot.generation} latestSeq={state.latestSeq} />
        </div>
      </div>;
    };
  }
  window.panels = {};
  const Native = makePanel('native', false); const Studio = makePanel('studio', true);
  createRoot(document.getElementById('root')).render(<><Native /><Studio /></>);
` }, bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [createExecutionIdentityPlugin({ identity })],
  tsconfig: join(product, 'tsconfig.json'), outfile: join(output, 'fixture.js') });
await writeFile(join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><style>html,body{margin:0}#root{display:flex;gap:8px}</style></head><body><div id="root"></div><script src="fixture.js"></script></body></html>');
const profile = await mkdtemp(join(tmpdir(), 'jsonlview-waterfall-mounted-'));
await assertOutsideTree(product, profile, 'Owned mounted browser profile');
const browser = spawn(browserPath, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
  '--remote-debugging-address=127.0.0.1', '--window-size=1440,900', `--user-data-dir=${profile}`, 'about:blank'],
{ windowsHide: true, stdio: 'ignore' });
let client;
const checks = [];
const diagnostics = { pageErrors: [], consoleErrors: [], initialReadiness: null, lastWaitError: null,
  lastAction: null, lastCheck: null, lastEvaluation: null, followRange: [], expandedReveal: [], failureContext: null };
const boundedText = value => String(value ?? '').slice(0, 1024);
const captureBrowserErrors = event => {
  try {
    const { method, params } = JSON.parse(String(event.data));
    if (method === 'Runtime.exceptionThrown' && diagnostics.pageErrors.length < 10) {
      const details = params.exceptionDetails;
      diagnostics.pageErrors.push(boundedText(details.exception?.description ?? details.text));
    } else if (method === 'Runtime.consoleAPICalled' && params.type === 'error' && diagnostics.consoleErrors.length < 10) {
      diagnostics.consoleErrors.push(boundedText(params.args.slice(0, 5)
        .map(argument => boundedText(argument.value ?? argument.description ?? argument.type)).join(' ')));
    }
  } catch { /* Diagnostic events must not interrupt the fixture. */ }
};
const until = async read => {
  const deadline = performance.now() + 10000;
  diagnostics.lastWaitError = null;
  while (performance.now() < deadline) { const value = await read().catch(error => {
    diagnostics.lastWaitError = boundedText(error?.message ?? error); return undefined;
  }); if (value) return value;
    await new Promise(done => setTimeout(done, 25)); }
  throw new Error('Mounted waterfall condition timed out.');
};
const evaluate = async expression => {
  diagnostics.lastEvaluation = boundedText(expression);
  const reply = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (reply.exceptionDetails) throw new Error(`Mounted fixture evaluation failed: ${boundedText(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text)}`);
  return reply.result.value;
};
const paint = () => evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))');
const act = async expression => { diagnostics.lastAction = boundedText(expression); await evaluate(expression); await paint(); };
const check = (name, condition) => {
  diagnostics.lastCheck = { name: boundedText(name), condition };
  assert.ok(condition, name); checks.push({ name, passed: true });
};
const readDiagnosticContext = () => evaluate(`(() => {
  const text = value => value === undefined ? null : String(value).slice(0, 512);
  const panel = id => {
    const value = window.panels?.[id];
    if (!value) return null;
    const { state, binding } = value, { view, table } = binding, model = view.model;
    const grid = document.querySelector('[data-fixture-panel="' + id + '"] .data-grid-scroll');
    return {
      viewportMode: state.viewportMode, followMode: state.followMode, rows: state.rows.length,
      selectedOrdinal: text(state.selectedRef?.ordinal), generation: text(state.summary?.snapshot.generation),
      acceptedRowsRevision: state.acceptedRowsRevision, expanded: view.expanded, notice: text(view.preferenceNotice),
      model: model ? { key: text(model.modelKey), requestedMode: model.requestedMode, effectiveMode: model.effectiveMode,
        domain: { start: model.domain.start, end: model.domain.end }, nodes: model.nodes.length, spans: model.spans.length } : null,
      range: view.interaction.committedBrush?.range ?? null,
      hits: table.focus ? { count: table.focus.inside.size, sample: [...table.focus.inside].slice(0, 8).map(text),
        outside: table.focus.knownOutside.size, unknown: table.focus.unknown.size } : null,
      intent: table.scrollIntent ? { id: table.scrollIntent.id, reason: table.scrollIntent.reason,
        targetOrdinal: text(table.scrollIntent.targetRef.ordinal), align: table.scrollIntent.align } : null,
      grid: grid ? { scrollTop: grid.scrollTop, clientHeight: grid.clientHeight, scrollHeight: grid.scrollHeight,
        mountedRows: grid.querySelectorAll('[data-row-ordinal]').length } : null,
      visibleSpans: { count: view.visibleSpanIds.size, sample: [...view.visibleSpanIds].slice(0, 8).map(text) }
    };
  };
  const receipt = window.receipt, sent = receipt?.sent ?? [];
  const rowsRequests = sent.filter(value => value.type === 'GET_ROWS');
  const nativeScrolls = (receipt?.scrolls ?? []).filter(value => value.panel === 'native');
  const native = panel('native');
  return { native, studio: panel('studio'), documentHidden: document.hidden,
    getRows: { total: rowsRequests.length, native: rowsRequests.filter(value => value.panel === 'native').length,
      studio: rowsRequests.filter(value => value.panel === 'studio').length },
    nativeScrolls: { count: nativeScrolls.length, topValues: nativeScrolls.slice(-16).map(value => value.top ?? null) },
    operands: { reading: native?.viewportMode === 'reading', noGetRows: rowsRequests.length === 0,
      atMostOneNativeScroll: nativeScrolls.length <= 1 },
    receipt: { sent: sent.length, writes: receipt?.writes.length ?? null, profileReads: receipt?.profileReads ?? null,
      scriptErrors: receipt?.errors.length ?? null }
  };
})()`);
const recordFollowContext = async (stage, requestedRange = null) => {
  const context = await readDiagnosticContext().catch(error => ({ error: boundedText(error?.message ?? error) }));
  const previous = diagnostics.followRange.at(-1);
  const getRowsDelta = context.getRows && previous?.getRows
    ? Object.fromEntries(Object.entries(context.getRows).map(([panel, count]) => [panel, count - previous.getRows[panel]])) : null;
  diagnostics.followRange.push({ stage, requestedRange, ...context, getRowsDelta });
};
const readExpandedReveal = () => evaluate(`({ ...window.readExpandedReveal(),
  acks: window.receipt.sent.filter(value => value.panel === 'native' && value.type === 'REVEAL_ACK')
    .map(({ requestId, payload, session }) => ({ requestId, payload, session })) })`);
try {
  const port = await until(async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  client = new CdpClient(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  client.socket.addEventListener('message', captureBrowserErrors);
  await client.open();
  await client.send('Runtime.enable');
  await client.send('Page.navigate', { url: pathToFileURL(join(output, 'index.html')).href });
  await until(async () => {
    diagnostics.initialReadiness = await evaluate(`({
      readyState: document.readyState,
      nativeBinding: Boolean(window.panels?.native?.binding), studioBinding: Boolean(window.panels?.studio?.binding),
      gridRows: document.querySelectorAll('.data-grid-row').length,
      nativeGridRows: document.querySelectorAll('[data-fixture-panel="native"] .data-grid-row').length,
      studioGridRows: document.querySelectorAll('[data-fixture-panel="studio"] .data-grid-row').length,
      nativeStateRows: window.panels?.native?.state?.rows?.length ?? null,
      studioStateRows: window.panels?.studio?.state?.rows?.length ?? null
    })`);
    return diagnostics.initialReadiness.nativeBinding && diagnostics.initialReadiness.gridRows > 0;
  });
  await paint();
  check('first use in both shells is a compact collapsed handle without profile/model reads or SVG', await evaluate(`
    window.receipt.profileReads===0 && document.querySelectorAll('.waterfall-svg').length===0 &&
    [...document.querySelectorAll('.page-waterfall')].every(e=>e.getBoundingClientRect().height===20) && window.receipt.sent.length===0`));
  const expand = await evaluate(`(()=>{const r=document.querySelector('[data-fixture-panel="native"] .waterfall-expand').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...expand, button: 'left', clickCount: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...expand, button: 'left', clickCount: 1 });
  await until(() => evaluate('window.panels.native.binding.view.model && window.panels.studio.binding.view.model'));
  await paint();
  check('explicit native expansion saves once and broadcasts into the real Studio runtime without loop writes', await evaluate(`
    window.receipt.writes.length===1 && window.receipt.sent.filter(x=>x.type==='SET_WATERFALL_PREFERENCE').length===1 && window.receipt.profileReads>0`));
  check('the real page projection retains a paired call and result', await evaluate(`window.panels.native.binding.view.model.spans.some(s=>s.kind==='tool-pair'&&s.primaryRef.ordinal==='42'&&s.partnerRef.ordinal==='48')`));
  await act(`window.beforePausedPeerWrites=window.receipt.writes.length;window.beforePausedPeerRequests=window.receipt.sent.length;
    window.pausedExpand=window.panels.native.binding.view.onExpandedChange;window.panels.native.setActive(false)`);
  await act('window.panels.studio.binding.view.onExpandedChange(false)');
  await until(() => evaluate('!window.panels.studio.binding.view.expanded&&!window.panels.studio.binding.view.preferenceNotice'));
  await act('window.pausedExpand(true)');
  check('paused native activity still observes a peer saved choice without modelling or accepting local actions', await evaluate(`
    !window.panels.native.binding.view.expanded && window.panels.native.binding.view.model===null &&
    window.receipt.writes.length===window.beforePausedPeerWrites+1 &&
    window.receipt.sent.slice(window.beforePausedPeerRequests).every(x=>x.type==='SET_WATERFALL_PREFERENCE')`));
  await act('window.panels.native.setActive(true)');
  check('resuming native activity retains the peer saved choice without a restore write or data request', await evaluate(`
    !window.panels.native.binding.view.expanded && window.panels.native.binding.view.model===null &&
    window.receipt.writes.length===window.beforePausedPeerWrites+1 &&
    window.receipt.sent.slice(window.beforePausedPeerRequests).every(x=>x.type==='SET_WATERFALL_PREFERENCE')`));
  await act('window.panels.studio.binding.view.onExpandedChange(true)');
  await until(() => evaluate('window.panels.native.binding.view.model&&window.panels.studio.binding.view.model'));
  await act(`window.panels.native.binding.view.onModeChange('sequence')`);
  await act(`window.receipt.scrolls=[];window.panels.native.binding.view.onBrush({modelKey:window.panels.native.binding.view.model.modelKey,range:{start:40.1,end:45.9}},'commit')`);
  check('one committed range enters reading and produces at most one physical scroll without data requests', await evaluate(`
    window.panels.native.state.viewportMode==='reading' && window.receipt.scrolls.filter(x=>x.panel==='native').length<=1 &&
    !window.receipt.sent.some(x=>x.type==='GET_ROWS'||x.type==='GET_DETAIL') && window.panels.native.binding.table.focus.inside.size===6`));
  await act(`window.oldActions=window.panels.native.binding.view;window.panels.native.replace(200)`);
  const newRevision = await evaluate('window.panels.native.state.acceptedRowsRevision');
  await act(`window.panels.native.binding.view.onBrush({modelKey:window.panels.native.binding.view.model.modelKey,range:{start:2.1,end:3.9}},'commit')`);
  await act(`window.oldActions.onBrush(null,'commit');window.oldActions.onActivateRecord(window.oldActions.model.modelKey,window.oldActions.model.nodes[0].ref)`);
  check('same-generation replacement retires old callbacks without clearing the new range or reading detail', await evaluate(`
    window.panels.native.state.acceptedRowsRevision===${newRevision} && window.panels.native.binding.view.interaction.committedBrush!==null &&
    !window.receipt.sent.some(x=>x.type==='GET_DETAIL')`));
  await act(`window.panels.native.replace(0)`);
  await act(`window.receipt.scrolls=[];window.panels.native.binding.view.onActivateRecord(window.panels.native.binding.view.model.modelKey,window.panels.native.state.rows[42].ref)`);
  check('explicit chart activation uses the complete ref and coalesces the ordinary selection scroll', await evaluate(`
    window.panels.native.state.selectedRef.ordinal==='42' && window.panels.native.state.viewportMode==='reading' &&
    window.receipt.sent.filter(x=>x.type==='GET_DETAIL').length===1 && window.receipt.sent.find(x=>x.type==='GET_DETAIL').ref.byteStart==='126' &&
    window.receipt.scrolls.filter(x=>x.panel==='native').length<=1`));
  await act(`window.panels.native.binding.view.onActivateRecord(window.panels.native.binding.view.model.modelKey,window.panels.native.state.rows[48].ref)`);
  check('the partner result retains its independent full physical identity', await evaluate(`
    window.panels.native.state.selectedRef.ordinal==='48' && window.receipt.sent.filter(x=>x.type==='GET_DETAIL').at(-1).ref.byteStart==='144'`));
  await act(`window.panels.native.following()`);
  check('chart activation regression starts while following with a different selected record', await evaluate(`(()=>{
    const panel=window.panels.native,grid=document.querySelector('[data-fixture-panel="native"] .data-grid-scroll');
    const target=grid.querySelector('[data-row-ordinal="42"]');
    return panel.state.followMode && panel.state.viewportMode==='following' && panel.state.selectedRef.ordinal==='48' &&
      panel.binding.view.model.scope.generation===panel.state.summary.snapshot.generation &&
      (!target || target.getBoundingClientRect().bottom<=grid.getBoundingClientRect().top+grid.querySelector('.data-grid-header').getBoundingClientRect().height);
  })()`));
  await act(`window.followActivationBefore={ref:window.panels.native.state.rows[42].ref,
    modelKey:window.panels.native.binding.view.model.modelKey,
    rows:window.receipt.sent.filter(x=>x.type==='GET_ROWS').length,details:window.receipt.sent.filter(x=>x.type==='GET_DETAIL').length};
    window.receipt.scrolls=[];window.panels.native.binding.view.onActivateRecord(window.followActivationBefore.modelKey,window.followActivationBefore.ref)`);
  check('activating a complete chart record while following pauses with one scroll and no rows request', await evaluate(`(()=>{
    const panel=window.panels.native,before=window.followActivationBefore,details=window.receipt.sent.filter(x=>x.type==='GET_DETAIL');
    const sameRef=ref=>ref && ['generation','ordinal','byteStart','byteEndExclusive','contentByteLength','delimiterByteLength','parseState']
      .every(key=>ref[key]===before.ref[key]);
    return panel.state.followMode && panel.state.viewportMode==='reading' && panel.binding.view.model.modelKey===before.modelKey &&
      sameRef(panel.state.selectedRef) && details.length===before.details+1 && sameRef(details.at(-1).ref) &&
      window.receipt.sent.filter(x=>x.type==='GET_ROWS').length===before.rows && window.receipt.scrolls.filter(x=>x.panel==='native').length===1;
  })()`));
  await act(`window.panels.native.binding.view.onActivateRecord(window.panels.native.binding.view.model.modelKey,window.panels.native.state.rows[48].ref)`);
  await recordFollowContext('before-follow');
  await act(`window.panels.native.following()`);
  await recordFollowContext('after-follow');
  await act(`window.receipt.scrolls=[];window.panels.native.binding.view.onBrush({modelKey:window.panels.native.binding.view.model.modelKey,range:{start:10.1,end:12.9}},'commit')`);
  await recordFollowContext('post-brush', { start: 10.1, end: 12.9 });
  check('an explicit range pauses following without introducing a rows request', await evaluate(`
    window.panels.native.state.viewportMode==='reading' && !window.receipt.sent.some(x=>x.type==='GET_ROWS') &&
    window.receipt.scrolls.filter(x=>x.panel==='native').length<=1`));
  check('real geometric visible spans exclude overscan and pinned offscreen DOM rows', await evaluate(`(()=>{
    const panel=document.querySelector('[data-fixture-panel="native"]'),grid=panel.querySelector('.data-grid-scroll');
    const top=grid.getBoundingClientRect().top+grid.querySelector('.data-grid-header').getBoundingClientRect().height;
    const bottom=grid.getBoundingClientRect().top+grid.clientHeight;
    const mounted=[...grid.querySelectorAll('[data-row-ordinal]')];
    const visible=new Set(mounted.filter(e=>{const r=e.getBoundingClientRect();return r.bottom>top&&r.top<bottom}).map(e=>e.dataset.rowOrdinal));
    const binding=window.panels.native.binding;
    const expected=binding.view.model.spans.filter(s=>visible.has(s.primaryRef.ordinal)).map(s=>s.id).sort();
    return mounted.length>visible.size && JSON.stringify(expected)===JSON.stringify([...binding.view.visibleSpanIds].sort());
  })()`));
  await act(`document.querySelector('[data-fixture-panel="native"]').style.height='500px'`);
  check('resize keeps current complete selection and range without data requests', await evaluate(`
    window.panels.native.state.selectedRef.ordinal==='48' && window.panels.native.binding.view.interaction.committedBrush!==null &&
    !window.receipt.sent.some(x=>x.type==='GET_ROWS')`));
  await act(`window.beforeReveal=window.receipt.sent.length;window.beforeRevealActions=window.panels.native.binding.view;window.panels.native.setReveal(true)`);
  await act(`window.beforeRevealActions.onActivateRecord(window.beforeRevealActions.model.modelKey,window.beforeRevealActions.model.nodes[0].ref)`);
  check('Host reveal suspension rejects retired chart actions without duplicate requests', await evaluate(`
    window.panels.native.binding.view.model!==null && !window.panels.native.binding.view.canInteract &&
    document.querySelector('[data-fixture-panel="native"] .waterfall-svg')!==null && window.receipt.sent.length===window.beforeReveal`));
  await act(`window.panels.native.setReveal(false);window.hiddenForTest=true;Object.defineProperty(document,'hidden',{configurable:true,get:()=>window.hiddenForTest});document.dispatchEvent(new Event('visibilitychange'))`);
  check('document-hidden lifecycle releases the model', await evaluate('window.panels.native.binding.view.model===null'));
  await act(`window.hiddenForTest=false;document.dispatchEvent(new Event('visibilitychange'));window.panels.native.replace(0,'g2',2)`);
  await act(`window.beforeRevealActions.onActivateRecord(window.beforeRevealActions.model.modelKey,window.beforeRevealActions.model.nodes[0].ref)`);
  check('source generation and epoch replacement reject retired complete refs', await evaluate(`
    window.panels.native.binding.view.model.scope.generation==='g2' && window.receipt.sent.length===window.beforeReveal`));
  await act('window.panels.native.setReveal(false);window.panels.native.setActive(false)');
  check('inactive reader releases its chart model', await evaluate('window.panels.native.binding.view.model===null'));
  await act('window.panels.native.setActive(true)');
  await act(`window.panels.native.binding.view.onExpandedChange(false)`);
  await until(() => evaluate('!window.panels.studio.binding.view.expanded'));
  const reads = await evaluate('window.receipt.profileReads');
  await act(`window.panels.native.replace(400);window.dispatchEvent(new Event('resize'))`);
  check('collapsed replacement/resize does no chart work', await evaluate(`window.receipt.profileReads===${reads} && document.querySelectorAll('.waterfall-svg').length===0`));
  const revealCases = [
    { id: '630', label: '630px', height: 630 },
    { id: '180', label: '180px', height: 180 },
    { id: '500', label: '500px', height: 500 },
    { id: '200', label: '200px', height: 200 },
    { id: '200-banner-wide', label: '200px with a query banner and horizontal scrollbar', height: 200, banner: true, wide: true },
    { id: '200-banner-card', label: '200px with a query banner and tall conversation row', height: 200, banner: true, conversation: true },
  ];
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const gridInsidePane = value => value.gridViewport.top >= Math.max(value.region.top, value.pane.top) - 0.5
    && value.gridViewport.bottom <= Math.min(value.region.bottom, value.pane.bottom) + 0.5
    && value.gridViewport.left >= Math.max(value.region.left, value.pane.left) - 0.5
    && value.gridViewport.right <= Math.min(value.region.right, value.pane.right) + 0.5
    && value.grid.top >= Math.max(value.region.top, value.pane.top) - 0.5
    && value.grid.bottom <= Math.min(value.region.bottom, value.pane.bottom) + 0.5;
  const visibleReveal = value => !value.hidden && value.row?.width > 0 && value.row.height > 0
    && value.clippedGrid.width > 0 && value.clippedGrid.bottom > Math.max(value.clippedGrid.top, value.header.bottom)
    && value.row.bottom > Math.max(value.clippedGrid.top, value.header.bottom)
    && value.row.top < value.clippedGrid.bottom && value.row.right > value.clippedGrid.left
    && value.row.left < value.clippedGrid.right;
  const fullReveal = value => visibleReveal(value)
    && value.row.top >= Math.max(value.clippedGrid.top, value.header.bottom) - 0.5
    && value.row.bottom <= value.clippedGrid.bottom + 0.5;
  const reachableHeading = value => value.expandVisible.width >= value.expand.width - 0.5
    && value.expandVisible.height >= value.expand.height - 0.5;
  for (const scenario of revealCases) {
    const requestId = `fixture-local-reveal-${scenario.id}`;
    await act(`document.querySelector('[data-fixture-panel="native"]').style.height='${scenario.height}px';
      window.panels.native.setGeometryCase(${JSON.stringify({ banner: !!scenario.banner, wide: !!scenario.wide })});
      window.panels.native.setDisplayMode('${scenario.conversation ? 'conversation' : 'table'}');
      window.panels.native.replace(0,undefined,undefined,${!!scenario.conversation})`);
    const collapsedReveal = await readExpandedReveal();
    await evaluate(`window.panels.native.physicalReveal('42','${requestId}');window.panels.native.binding.view.onExpandedChange(true)`);
    // post() records the original ACK synchronously, before any polling/paint can hide an allocation change.
    const ack = await until(() => evaluate(`window.receipt.sent.find(value=>value.panel==='native'&&value.type==='REVEAL_ACK'&&value.requestId==='${requestId}')`));
    await paint();
    const shownReveal = await readExpandedReveal(), atAck = ack.geometry;
    const probe = { scenario, collapsed: collapsedReveal, ack, afterTwoFrames: shownReveal };
    diagnostics.expandedReveal.push(probe);
    const unchangedPage = value => value.revision === collapsedReveal.revision && same(value.session, collapsedReveal.session)
      && same(value.pageRefs, collapsedReveal.pageRefs) && same(value.targetRef, collapsedReveal.targetRef)
      && same(value.selectedRef, value.targetRef) && value.rowsRequests === collapsedReveal.rowsRequests;
    check(`expanding the accepted-page chart preserves the physical reveal ACK without a data request at ${scenario.label}`,
      collapsedReveal.chartHeight === 20 && collapsedReveal.heading.height === 20 && collapsedReveal.expand.height === 20 && reachableHeading(collapsedReveal)
      && ack.requestId === requestId && ack.payload.outcome === 'shown' && ack.payload.anchorOrdinal === '42'
      && ack.payload.renderedOrdinal === '42' && same(ack.session, collapsedReveal.session)
      && shownReveal.acks.length === collapsedReveal.acks.length + 1
      && shownReveal.acks.filter(value => value.requestId === requestId).length === 1
      && unchangedPage(atAck) && unchangedPage(shownReveal) && same(atAck.scope, shownReveal.scope)
      && atAck.scope.documentId === atAck.session.documentId && atAck.scope.generation === atAck.session.generation
      && atAck.scope.acceptedRowsRevision === atAck.revision
      && Math.abs(atAck.pane.width - 690) < 0.5 && Math.abs(atAck.pane.height - scenario.height) < 0.5
      && atAck.expanded && atAck.chartHeight > 20 && atAck.chartHeight <= atAck.region.height / 2 + 0.5
      && atAck.svg && atAck.plot.width > 0 && atAck.plot.height > 0 && atAck.body.height > 0
      && atAck.grid.clientHeight >= atAck.header.height + atAck.ordinaryRowHeight
      && (!scenario.banner || atAck.banner.height >= 32)
      && (!scenario.wide || (atAck.grid.scrollWidth > atAck.grid.clientWidth && atAck.grid.height > atAck.grid.clientHeight))
      && (!scenario.conversation || atAck.row.height === 132)
      && gridInsidePane(atAck) && gridInsidePane(shownReveal) && visibleReveal(atAck) && visibleReveal(shownReveal)
      && (scenario.conversation || scenario.wide || (fullReveal(atAck) && fullReveal(shownReveal)))
      && reachableHeading(atAck) && reachableHeading(shownReveal)
      && shownReveal.canInteract && atAck.modelKey === shownReveal.modelKey
      && Math.abs(atAck.chartHeight - shownReveal.chartHeight) < 0.5
      && Math.abs(atAck.grid.clientHeight - shownReveal.grid.clientHeight) < 0.5);
    await act(`document.querySelector('[data-fixture-panel="native"] .waterfall-body').scrollTop=0`);
    const controlsReveal = await readExpandedReveal();
    await act(`(()=>{const root=document.querySelector('[data-fixture-panel="native"]');
      const body=root.querySelector('.waterfall-body'),plot=root.querySelector('.waterfall-svg');
      body.scrollTop+=plot.getBoundingClientRect().top-body.getBoundingClientRect().top})()`);
    const stableReveal = await readExpandedReveal();
    await act('window.panels.native.binding.view.onExpandedChange(false)');
    await until(() => evaluate('!window.panels.studio.binding.view.expanded'));
    const collapsedAgain = await readExpandedReveal();
    Object.assign(probe, { controls: controlsReveal, plot: stableReveal, collapsedAgain });
    const stable = value => unchangedPage(value) && gridInsidePane(value) && visibleReveal(value) && reachableHeading(value)
      && value.modelKey === atAck.modelKey && Math.abs(value.row.top - atAck.row.top) < 0.5
      && Math.abs(value.row.bottom - atAck.row.bottom) < 0.5 && Math.abs(value.row.left - atAck.row.left) < 0.5
      && Math.abs(value.row.right - atAck.row.right) < 0.5 && value.scrollTop === atAck.scrollTop
      && value.scrollLeft === atAck.scrollLeft && value.recordScrolls === atAck.recordScrolls;
    check(`the physical target remains stably visible after the expanded chart changes grid height at ${scenario.label}`,
      stable(shownReveal) && stable(controlsReveal) && stable(stableReveal)
      && controlsReveal.controlVisible.width >= controlsReveal.control.width - 0.5
      && controlsReveal.controlVisible.height >= controlsReveal.control.height - 0.5
      && stableReveal.plotVisible.width > 0 && stableReveal.plotVisible.height > 0
      && (!scenario.conversation || !fullReveal(shownReveal))
      && atAck.writes === collapsedReveal.writes + 1 && shownReveal.writes === atAck.writes
      && controlsReveal.writes === atAck.writes && stableReveal.writes === atAck.writes
      && collapsedAgain.chartHeight === 20 && collapsedAgain.heading.height === 20 && collapsedAgain.expand.height === 20 && reachableHeading(collapsedAgain)
      && collapsedAgain.acks.length === shownReveal.acks.length && collapsedAgain.rowsRequests === shownReveal.rowsRequests
      && collapsedAgain.writes === stableReveal.writes + 1);
  }
  await act(`document.querySelector('[data-fixture-panel="native"]').style.height='80px';
    window.panels.native.setGeometryCase({banner:false,wide:false});
    window.panels.native.setDisplayMode('table');window.panels.native.replace(0)`);
  const eightyBefore = await readExpandedReveal(), eightyRequestId = 'fixture-local-reveal-80';
  await evaluate(`window.panels.native.physicalReveal('42','${eightyRequestId}');window.panels.native.binding.view.onExpandedChange(true)`);
  const eightyAck = await until(() => evaluate(`window.receipt.sent.find(value=>value.panel==='native'&&value.type==='REVEAL_ACK'&&value.requestId==='${eightyRequestId}')`));
  await paint();
  const eightyShown = await readExpandedReveal(), eightyAtAck = eightyAck.geometry;
  const eightyProbe = { scenario: '80px pane with an impossible 90px reservation',
    collapsed: eightyBefore, ack: eightyAck, afterTwoFrames: eightyShown };
  diagnostics.expandedReveal.push(eightyProbe);
  const eightyPage = value => value.revision === eightyBefore.revision && same(value.session, eightyBefore.session)
    && same(value.pageRefs, eightyBefore.pageRefs) && same(value.targetRef, eightyBefore.targetRef)
    && same(value.selectedRef, value.targetRef) && value.rowsRequests === eightyBefore.rowsRequests;
  await act('window.panels.native.binding.view.onExpandedChange(false)');
  await until(() => evaluate('!window.panels.studio.binding.view.expanded'));
  const eightyCollapsed = await readExpandedReveal();
  eightyProbe.collapsedAgain = eightyCollapsed;
  check('an actual 80px pane keeps its yielded grid inside the pane at the original ACK and after two frames',
    eightyAck.requestId === eightyRequestId && eightyAck.payload.outcome === 'shown'
    && eightyAck.payload.anchorOrdinal === '42' && eightyAck.payload.renderedOrdinal === '42'
    && same(eightyAck.session, eightyBefore.session) && eightyShown.acks.length === eightyBefore.acks.length + 1
    && eightyShown.acks.filter(value => value.requestId === eightyRequestId).length === 1
    && eightyPage(eightyAtAck) && eightyPage(eightyShown) && same(eightyAtAck.scope, eightyShown.scope)
    && eightyAtAck.scope.documentId === eightyAtAck.session.documentId && eightyAtAck.scope.generation === eightyAtAck.session.generation
    && eightyAtAck.scope.acceptedRowsRevision === eightyAtAck.revision && eightyAtAck.modelKey === eightyShown.modelKey
    && Math.abs(eightyAtAck.pane.height - 80) < 0.5 && Math.abs(eightyAtAck.pane.width - 690) < 0.5
    && eightyAtAck.expanded && eightyAtAck.chartHeight >= eightyAtAck.chartChromeHeight && eightyShown.canInteract
    && eightyAtAck.grid.clientHeight < 90 && eightyShown.grid.clientHeight < 90
    && gridInsidePane(eightyAtAck) && gridInsidePane(eightyShown) && visibleReveal(eightyAtAck) && visibleReveal(eightyShown)
    && !fullReveal(eightyAtAck) && !fullReveal(eightyShown) && reachableHeading(eightyAtAck) && reachableHeading(eightyShown)
    && Math.abs(eightyAtAck.chartHeight - eightyShown.chartHeight) < 0.5
    && Math.abs(eightyAtAck.grid.clientHeight - eightyShown.grid.clientHeight) < 0.5
    && Math.abs(eightyAtAck.row.top - eightyShown.row.top) < 0.5 && Math.abs(eightyAtAck.row.bottom - eightyShown.row.bottom) < 0.5
    && eightyAtAck.scrollTop === eightyShown.scrollTop && eightyAtAck.scrollLeft === eightyShown.scrollLeft
    && eightyAtAck.recordScrolls === eightyShown.recordScrolls
    && eightyAtAck.writes === eightyBefore.writes + 1 && eightyShown.writes === eightyAtAck.writes
    && eightyCollapsed.chartHeight === 20 && eightyCollapsed.heading.height === 20 && eightyCollapsed.expand.height === 20
    && reachableHeading(eightyCollapsed) && eightyCollapsed.acks.length === eightyShown.acks.length
    && eightyCollapsed.rowsRequests === eightyShown.rowsRequests && eightyCollapsed.writes === eightyShown.writes + 1);
  await act(`document.querySelector('[data-fixture-panel="native"]').style.height='200px';
    window.panels.native.setGeometryCase({banner:true,wide:true});
    window.panels.native.setDisplayMode('table');window.panels.native.replace(0)`);
  const compactBefore = await readExpandedReveal();
  const chartChromeHeight = diagnostics.expandedReveal.at(-1).afterTwoFrames.chartChromeHeight;
  const scrollbarHeight = compactBefore.grid.height - compactBefore.grid.clientHeight;
  const compactHeight = compactBefore.banner.height + chartChromeHeight + compactBefore.header.height + scrollbarHeight / 2;
  await act(`document.querySelector('[data-fixture-panel="native"]').style.height='${compactHeight}px';
    window.panels.native.binding.view.onExpandedChange(true)`);
  const compactExpanded = await readExpandedReveal();
  const compactRequestId = 'fixture-scrollbar-only-reveal';
  await evaluate(`window.panels.native.physicalReveal('42','${compactRequestId}')`);
  await evaluate('new Promise(done=>setTimeout(done,100))');
  await paint();
  const compactBlocked = await readExpandedReveal();
  const compactProbe = { scenario: 'scrollbar-only gap, then the same request at 180px',
    compactHeight, scrollbarHeight, before: compactBefore, expanded: compactExpanded, blocked: compactBlocked };
  diagnostics.expandedReveal.push(compactProbe);
  const compactPage = value => value.revision === compactBefore.revision && same(value.session, compactBefore.session)
    && same(value.pageRefs, compactBefore.pageRefs) && same(value.targetRef, compactBefore.targetRef)
    && same(value.selectedRef, value.targetRef) && value.rowsRequests === compactBefore.rowsRequests;
  check('a scrollbar-only gap below the sticky header does not acknowledge a physically clipped target',
    !compactBlocked.hidden && typeof compactBlocked.modelKey === 'string'
    && scrollbarHeight > 0 && compactBlocked.grid.scrollWidth > compactBlocked.grid.clientWidth
    && compactBlocked.grid.height > compactBlocked.header.height
    && compactBlocked.grid.clientHeight < compactBlocked.header.height
    && compactBlocked.row?.bottom > compactBlocked.header.bottom && compactBlocked.row.top < compactBlocked.grid.bottom
    && compactBlocked.clippedGrid.bottom <= compactBlocked.header.bottom && !visibleReveal(compactBlocked)
    && gridInsidePane(compactExpanded) && gridInsidePane(compactBlocked)
    && compactPage(compactBlocked) && compactBlocked.modelKey === compactExpanded.modelKey
    && same(compactBlocked.scope, compactExpanded.scope)
    && compactBlocked.expanded && !compactBlocked.canInteract
    && compactBlocked.acks.length === compactBefore.acks.length && compactBlocked.writes === compactBefore.writes + 1);
  await act(`document.querySelector('[data-fixture-panel="native"]').style.height='180px'`);
  const compactAck = await until(() => evaluate(`window.receipt.sent.find(value=>value.panel==='native'&&value.type==='REVEAL_ACK'&&value.requestId==='${compactRequestId}')`));
  await paint();
  const compactShown = await readExpandedReveal(), compactAtAck = compactAck.geometry;
  Object.assign(compactProbe, { ack: compactAck, afterTwoFrames: compactShown });
  await act('window.panels.native.binding.view.onExpandedChange(false)');
  await until(() => evaluate('!window.panels.studio.binding.view.expanded'));
  const compactCollapsed = await readExpandedReveal();
  compactProbe.collapsedAgain = compactCollapsed;
  check('restoring pane space settles that original reveal with visible client overlap and no page or preference replacement',
    compactAck.requestId === compactRequestId && compactAck.payload.outcome === 'shown'
    && compactAck.payload.anchorOrdinal === '42' && compactAck.payload.renderedOrdinal === '42'
    && same(compactAck.session, compactBefore.session)
    && compactShown.acks.length === compactBefore.acks.length + 1
    && compactShown.acks.filter(value => value.requestId === compactRequestId).length === 1
    && compactPage(compactAtAck) && compactPage(compactShown) && same(compactAtAck.scope, compactShown.scope)
    && compactAtAck.scope.documentId === compactAtAck.session.documentId && compactAtAck.scope.generation === compactAtAck.session.generation
    && compactAtAck.scope.acceptedRowsRevision === compactAtAck.revision
    && compactAtAck.expanded && compactShown.canInteract && compactAtAck.modelKey === compactExpanded.modelKey
    && compactAtAck.modelKey === compactShown.modelKey && same(compactAtAck.scope, compactExpanded.scope)
    && Math.abs(compactAtAck.pane.height - 180) < 0.5 && Math.abs(compactAtAck.pane.width - 690) < 0.5
    && gridInsidePane(compactAtAck) && gridInsidePane(compactShown) && visibleReveal(compactAtAck) && visibleReveal(compactShown)
    && reachableHeading(compactAtAck) && reachableHeading(compactShown)
    && Math.abs(compactAtAck.chartHeight - compactShown.chartHeight) < 0.5
    && Math.abs(compactAtAck.grid.clientHeight - compactShown.grid.clientHeight) < 0.5
    && Math.abs(compactAtAck.row.top - compactShown.row.top) < 0.5 && Math.abs(compactAtAck.row.bottom - compactShown.row.bottom) < 0.5
    && compactAtAck.scrollTop === compactShown.scrollTop && compactAtAck.scrollLeft === compactShown.scrollLeft
    && compactAtAck.recordScrolls === compactShown.recordScrolls
    && compactAtAck.writes === compactBefore.writes + 1 && compactShown.writes === compactAtAck.writes
    && compactCollapsed.chartHeight === 20 && compactCollapsed.heading.height === 20 && compactCollapsed.expand.height === 20
    && reachableHeading(compactCollapsed) && compactCollapsed.acks.length === compactShown.acks.length
    && compactCollapsed.rowsRequests === compactShown.rowsRequests && compactCollapsed.writes === compactShown.writes + 1);
  await act(`document.querySelector('[data-fixture-panel="native"]').style.height='${compactHeight}px';
    window.panels.native.binding.view.onExpandedChange(true)`);
  const expiredBefore = await readExpandedReveal(), expiredRequestId = 'fixture-exhausted-reveal';
  await evaluate(`window.panels.native.physicalReveal('42','${expiredRequestId}')`);
  // Exhaust the real production 120 x 25ms observer; do not alter its clock or budget.
  await evaluate('new Promise(done=>setTimeout(done,3300))');
  const expiredBlocked = await readExpandedReveal();
  await act(`document.querySelector('[data-fixture-panel="native"]').style.height='180px'`);
  await evaluate('new Promise(done=>setTimeout(done,100))');
  await paint();
  const expiredRecovered = await readExpandedReveal();
  check('an exhausted reveal never acknowledges or restarts on a dimension-only recovery',
    !visibleReveal(expiredBlocked) && expiredBlocked.acks.length === expiredBefore.acks.length
    && expiredRecovered.acks.length === expiredBefore.acks.length
    && expiredRecovered.revision === expiredBefore.revision && same(expiredRecovered.session, expiredBefore.session)
    && same(expiredRecovered.pageRefs, expiredBefore.pageRefs) && expiredRecovered.rowsRequests === expiredBefore.rowsRequests
    && expiredRecovered.writes === expiredBefore.writes);
  await act('window.panels.native.following()');
  const tailAfterExpiry = await evaluate("window.readExpandedReveal('native','119')");
  check('ordinary tail maintenance regains the same page after observation exhaustion',
    visibleReveal(tailAfterExpiry) && same(tailAfterExpiry.session, expiredBefore.session)
    && tailAfterExpiry.revision === expiredBefore.revision && same(tailAfterExpiry.pageRefs, expiredBefore.pageRefs)
    && tailAfterExpiry.rowsRequests === expiredBefore.rowsRequests && tailAfterExpiry.writes === expiredBefore.writes
    && tailAfterExpiry.scrollTop > expiredRecovered.scrollTop
    && await evaluate(`window.receipt.sent.every(value=>value.type!=='REVEAL_ACK'||value.requestId!=='${expiredRequestId}')`));
  await act('window.panels.native.select("24")');
  const selectedAfterExpiry = await evaluate("window.readExpandedReveal('native','24')");
  check('ordinary selection scrolling also resumes without acknowledging the expired target',
    visibleReveal(selectedAfterExpiry) && selectedAfterExpiry.selectedRef.ordinal === '24'
    && selectedAfterExpiry.rowsRequests === expiredBefore.rowsRequests
    && await evaluate(`window.receipt.sent.every(value=>value.type!=='REVEAL_ACK'||value.requestId!=='${expiredRequestId}')`));
  diagnostics.expandedReveal.push({ scenario: 'finite observation exhaustion and normal scroll handback',
    before: expiredBefore, blocked: expiredBlocked, recovered: expiredRecovered, tail: tailAfterExpiry, selection: selectedAfterExpiry });
  await act(`window.panels.native.binding.view.onExpandedChange(false)`);
  await until(() => evaluate('!window.panels.studio.binding.view.expanded'));
  await act('window.failSave=true;window.panels.studio.binding.view.onExpandedChange(true)');
  await until(() => evaluate('window.panels.studio.binding.view.preferenceNotice?.includes("not saved")'));
  check('failed Studio choice stays local and does not overwrite the saved native choice', await evaluate(`
    window.panels.studio.binding.view.expanded && !window.panels.native.binding.view.expanded && JSON.parse(sessionStorage.getItem('waterfall-seed')).expanded===false`));
  await client.send('Page.reload');
  await until(() => evaluate('window.panels?.native?.binding && window.panels?.studio?.binding'));
  check('extension-owner reconstruction restores the last valid saved choice in both new panels', await evaluate(`
    !window.panels.native.binding.view.expanded && !window.panels.studio.binding.view.expanded && window.receipt.writes.length===0 && window.receipt.profileReads===0`));
  check('mounted synthetic checks have no script errors', await evaluate('window.receipt.errors.length===0'));
  await writeFile(join(output, 'receipt.json'), JSON.stringify({ revision, tree, checks, diagnostics,
    evidence: 'mounted React/hooks/reducer/real virtualizer + actual preference owner; synthetic Memento and Host transport, both runtime shells',
    limitations: 'No VS Code host, installed artifact, performance claim or human acceptance. Fixture callback actions are distinguished from native pointer expansion.',
    browser: await client.send('Browser.getVersion') }, null, 2));
} catch (error) {
  const lastEvaluation = diagnostics.lastEvaluation;
  diagnostics.failureContext = await readDiagnosticContext().catch(contextError => ({ error: boundedText(contextError?.message ?? contextError) }));
  diagnostics.lastEvaluation = lastEvaluation;
  await writeFile(join(output, 'failure.json'), JSON.stringify({ revision, tree, checks, failure: String(error.message), diagnostics }, null, 2));
  throw error;
} finally {
  if (client) {
    client.socket.removeEventListener('message', captureBrowserErrors);
    await client.send('Browser.close').catch(() => {}); client.close();
  }
  // Retain the exact owned temporary profile for lifecycle diagnosis; no recursive process/file cleanup.
  if (browser.exitCode === null && browser.signalCode === null) browser.kill();
}
