// Real React mount, TanStack virtualizer, measured scroll layout, and native pointer click.
// node test/webview/record-table.dom-smoke.mjs <chromium-executable> <outside-product-output-directory>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { CdpClient } from '../../scripts/cdp-measurement-lifecycle.mjs';
import { assertOutsideTree } from '../../scripts/path-boundary.mjs';

const product = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const browserPath = process.argv[2];
if (!browserPath || !process.argv[3]) throw new Error('Supply a Chromium executable and an output directory outside the product.');
const output = resolve(process.argv[3]);
await assertOutsideTree(product, output, 'RecordTable DOM evidence');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'jsonlview-record-table-browser-'));
const source = (path) => JSON.stringify(join(product, path).replaceAll('\\', '/'));
const bundled = await build({
  stdin: { resolveDir: product, loader: 'tsx', contents: `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { RecordTable } from ${source('src/webview/features/record-query/RecordTable.tsx')};
    import ${source('src/webview/styles.css')};
    const createRow = index => ({
      ref: { generation: 'g1', ordinal: String(index), byteStart: String(index * 10),
        byteEndExclusive: String(index * 10 + 9), contentByteLength: '9',
        delimiterByteLength: index === 799 ? 0 : 1, parseState: 'valid' },
      cells: [{ columnId: '__ordinal', value: String(index) }, { columnId: 'value', value: 'row-' + index }],
      genericSummary: 'row-' + index,
      conversation: index % 5 === 1 ? { parts: [{ role: 'assistant', label: 'Assistant',
        text: 'Variable-height message ' + 'wrap this bounded preview across several lines. '.repeat(14), path: [] }], truncated: false } : undefined,
    });
    const rows = Array.from({ length: 800 }, (_, index) => createRow(index));
    const columns = [{ id: '__ordinal', label: '#', source: 'system' },
      { id: 'value', label: 'Value', source: 'record' }];
    window.receipt = { selected: [], anchors: [], tails: [], widthChanges: [] };
    function Fixture() {
      const [selectedOrdinal, setSelectedOrdinal] = useState('0');
      const [currentRows, setCurrentRows] = useState(rows);
      const [displayMode, setDisplayMode] = useState('table');
      const [followMode, setFollowMode] = useState(false);
      const [latestSeq, setLatestSeq] = useState('800');
      window.receipt.mode = { displayMode, followMode, latestSeq };
      window.fixture = {
        startConversation: () => setDisplayMode('conversation'),
        startFollowing: () => { setSelectedOrdinal(undefined); setFollowMode(true); },
        appendRow: () => {
          setCurrentRows(previous => [...previous, createRow(previous.length)]);
          setLatestSeq(previous => String(Number(previous) + 1));
        },
      };
      return <div id="record-table-fixture"><div style={{ display: 'flex', flexDirection: 'column', height: '360px', width: '720px' }}><RecordTable sessionId="dom-smoke"
        rows={currentRows} columns={columns} displayMode={displayMode} selectedOrdinal={selectedOrdinal} loading={false}
        followMode={followMode} viewportMode={followMode ? 'following' : 'reading'} latestGeneration="g1" latestSeq={latestSeq}
        onSelect={ref => { window.receipt.selected.push(ref.ordinal); setSelectedOrdinal(ref.ordinal); }}
        onViewportAnchor={ref => { window.receipt.anchors.push(ref.ordinal); }}
        onTailVisible={ref => { window.receipt.tails.push(ref.ordinal); }}
        columnWidths={{ value: 420 }} onColumnWidthChange={(id, width) => { window.receipt.widthChanges.push({ id, width }); }}
        onColumnOrderChange={() => {}} /></div></div>;
    }
    createRoot(document.getElementById('root')).render(<Fixture />);
  ` },
  bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  tsconfig: join(product, 'tsconfig.json'), outfile: join(output, 'fixture.js'), metafile: true,
});
await writeFile(join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}</style><link rel="stylesheet" href="fixture.css"></head><body><div id="root"></div><script src="fixture.js"></script></body></html>');

const browser = spawn(browserPath, ['--headless=new', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`, 'about:blank'],
{ windowsHide: true, stdio: 'ignore' });
let client;
const pause = () => new Promise((done) => setTimeout(done, 25));
const until = async (read, timeout = 10_000) => {
  const deadline = performance.now() + timeout;
  let lastError;
  while (performance.now() < deadline) {
    try { const value = await read(); if (value) return value; } catch (error) { lastError = error; }
    await pause();
  }
  throw new Error('Timed out waiting for browser state', { cause: lastError });
};
const evaluate = async (expression) => {
  const result = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.result?.description ?? result.exceptionDetails.text);
  return result.result.value;
};
const click = async (expression) => {
  const point = await evaluate(`(() => { const e = (${expression}); if (!e) throw new Error('Missing click target');
    const r=e.getBoundingClientRect(); return { x:r.x+r.width/2, y:r.y+r.height/2 }; })()`);
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
};
try {
  const activePort = await until(async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
  const targets = await (await fetch(`http://127.0.0.1:${activePort}/json/list`)).json();
  client = new CdpClient(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await client.open();
  await client.send('Page.navigate', { url: pathToFileURL(join(output, 'index.html')).href });
  await until(() => evaluate('Boolean(document.querySelector(".data-grid-scroll[role=grid] .virtual-space"))'));

  const initial = await evaluate(`(() => { const grid=document.querySelector('.data-grid-scroll');
    const rows=[...grid.querySelectorAll('[data-row-ordinal]')];
    return { viewportHeight:grid.clientHeight, totalHeight:grid.querySelector('.virtual-space').getBoundingClientRect().height,
      rowCount:Number(grid.getAttribute('aria-rowcount')), mountedRows:rows.length,
      firstOrdinal:rows[0]?.dataset.rowOrdinal, firstHeight:rows[0]?.getBoundingClientRect().height }; })()`);
  assert.equal(initial.viewportHeight, 360);
  assert.equal(initial.rowCount, 801);
  assert.ok(initial.totalHeight >= 24_000);
  assert.ok(initial.mountedRows < 80, `expected virtualized rows, observed ${initial.mountedRows}`);
  assert.equal(initial.firstOrdinal, '0');
  assert.ok(initial.firstHeight >= 29 && initial.firstHeight <= 31);

  await evaluate(`(() => { const grid=document.querySelector('.data-grid-scroll'); grid.scrollTop=21_000;
    grid.dispatchEvent(new Event('scroll')); })()`);
  await until(() => evaluate(`Boolean(document.querySelector('[data-row-ordinal="700"]'))`));
  const farRow = await evaluate(`(() => { const row=document.querySelector('[data-row-ordinal="700"]');
    return { index:row.getAttribute('aria-rowindex'), top:row.getBoundingClientRect().top,
      transform:getComputedStyle(row).transform }; })()`);
  assert.equal(farRow.index, '702');
  assert.ok(Number.isFinite(farRow.top));
  await click(`document.querySelector('[data-row-ordinal="700"] [role="gridcell"]')`);
  await until(() => evaluate('window.receipt.selected.at(-1) === "700"'));
  assert.equal(await evaluate(`document.querySelector('[data-row-ordinal="700"]').getAttribute('aria-selected')`), 'true');

  await evaluate(`(() => { const grid=document.querySelector('.data-grid-scroll'); grid.scrollTop=21_007;
    grid.dispatchEvent(new Event('scroll')); })()`);
  // Establish the physical reading anchor through the real input owner before hiding.
  await click(`document.querySelector('[data-row-ordinal="700"] [role="gridcell"]')`);
  await until(() => evaluate('window.receipt.anchors.at(-1) === "700"'));
  const snapshot = () => evaluate(`(() => { const grid=document.querySelector('.data-grid-scroll');
    const viewport=grid.getBoundingClientRect();
    const first=[...grid.querySelectorAll('[data-row-ordinal]')].map(row => ({ row, box:row.getBoundingClientRect() }))
      .filter(({box}) => box.bottom > viewport.top+30 && box.top < viewport.bottom).sort((a,b) => a.box.top-b.box.top)[0];
    return { retained:grid===window.retainedGrid, scrollTop:grid.scrollTop, clientWidth:grid.clientWidth,
      clientHeight:grid.clientHeight, scrollHeight:grid.scrollHeight, firstOrdinal:first?.row.dataset.rowOrdinal,
      offset:first ? Math.round((viewport.top+30-first.box.top)*100)/100 : null,
      reportedWidths:[...grid.querySelectorAll('.column-resizer')].map(node => Number(node.getAttribute('aria-valuenow'))),
      actualWidths:[...grid.querySelectorAll('[data-column-id]')].map(node => node.getBoundingClientRect().width),
      anchors:window.receipt.anchors.slice(window.anchorStart), tails:window.receipt.tails, scrollCalls:window.receipt.scrollCalls,
      inputs:window.receipt.hiddenInputs, widthChanges:window.receipt.widthChanges }; })()`);
  await evaluate(`(() => { const grid=document.querySelector('.data-grid-scroll');
    const header=grid.querySelector('.data-grid-header');
    window.retainedGrid=grid; window.anchorStart=window.receipt.anchors.length;
    window.receipt.scrollCalls=[]; window.receipt.resizeEvents=[]; window.receipt.hiddenInputs=0;
    const nativeScrollTo=grid.scrollTo;
    grid.scrollTo=function(...args) { window.receipt.scrollCalls.push({ hidden:!!grid.closest('[hidden]'), top:args[0]?.top });
      return nativeScrollTo.apply(this,args); };
    for (const type of ['pointerdown','wheel','keydown']) document.addEventListener(type,()=>window.receipt.hiddenInputs++,true);
    window.hiddenObserver=new ResizeObserver(entries => { for (const entry of entries) {
      const node=entry.target; window.receipt.resizeEvents.push({ target:node===grid ? 'grid' : 'header',
        width:node.clientWidth, height:node.clientHeight, scrollHeight:node.scrollHeight });
    } });
    window.hiddenObserver.observe(grid); window.hiddenObserver.observe(header); })()`);
  const beforeHide = await snapshot();
  assert.equal(beforeHide.firstOrdinal, '700');
  assert.equal(beforeHide.offset, 7);
  assert.equal(beforeHide.reportedWidths[1], 420);
  await evaluate('document.getElementById("record-table-fixture").hidden=true');
  await until(() => evaluate(`window.receipt.resizeEvents.some(e => e.target==='grid' && e.width===0 && e.height===0 && e.scrollHeight===0)
    && window.receipt.resizeEvents.some(e => e.target==='header' && e.width===0 && e.height===0)`));
  await evaluate('new Promise(done => requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done))))');
  const whileHidden = await snapshot();
  await evaluate('document.getElementById("record-table-fixture").hidden=false');
  await until(() => evaluate('document.querySelector(".data-grid-scroll").clientHeight === 360'));
  await evaluate('new Promise(done => requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done))))');
  const afterReveal = await snapshot();
  const resizeEvents = await evaluate('window.hiddenObserver.disconnect(); window.receipt.resizeEvents');
  const hiddenCycle = { beforeHide, whileHidden, afterReveal, resizeEvents };
  await writeFile(join(output, 'hidden-cycle.json'), JSON.stringify(hiddenCycle, null, 2));
  assert.equal(whileHidden.retained, true);
  assert.deepEqual(whileHidden.anchors, [], 'hidden zero geometry must not report a first-row anchor');
  assert.deepEqual(whileHidden.tails, []);
  assert.deepEqual(whileHidden.reportedWidths, beforeHide.reportedWidths, 'hidden header measurement must preserve widths');
  assert.equal(afterReveal.retained, true);
  assert.equal(afterReveal.scrollTop, beforeHide.scrollTop);
  assert.equal(afterReveal.firstOrdinal, beforeHide.firstOrdinal);
  assert.equal(afterReveal.offset, beforeHide.offset);
  assert.equal(afterReveal.anchors.at(-1), beforeHide.firstOrdinal);
  assert.ok(afterReveal.anchors.every(ordinal => ordinal === beforeHide.firstOrdinal));
  assert.deepEqual(afterReveal.reportedWidths, beforeHide.reportedWidths);
  assert.deepEqual(afterReveal.actualWidths, beforeHide.actualWidths);
  assert.deepEqual(afterReveal.widthChanges, []);
  assert.deepEqual(afterReveal.scrollCalls, []);
  assert.equal(afterReveal.inputs, 0);

  await evaluate('window.fixture.startConversation()');
  await evaluate(`(() => { const grid=document.querySelector('.data-grid-scroll'); grid.scrollTop=0;
    grid.dispatchEvent(new Event('scroll')); })()`);
  await until(() => evaluate(`document.querySelector('.data-grid-scroll').getAttribute('data-display-mode') === 'conversation'
    && document.querySelector('[data-row-ordinal="1"]')?.getBoundingClientRect().height >= 130`));
  const variableHeights = await evaluate(`(() => { const grid=document.querySelector('.data-grid-scroll');
    const rows=[...grid.querySelectorAll('[data-row-ordinal]')];
    return { totalHeight:grid.scrollHeight, measured:rows.slice(0, 10).map(row => ({ ordinal:row.dataset.rowOrdinal, height:row.getBoundingClientRect().height })) }; })()`);
  assert.ok(variableHeights.totalHeight >= 30_000);
  assert.ok(variableHeights.measured.some(row => row.height >= 130), 'conversation rows should exercise tall items');
  assert.ok(variableHeights.measured.some(row => row.height >= 40 && row.height <= 44), 'event rows should exercise short items');

  await evaluate(`(() => { const grid=document.querySelector('.data-grid-scroll'); grid.scrollTop=(grid.scrollHeight-grid.clientHeight)*0.875;
    grid.dispatchEvent(new Event('scroll')); })()`);
  await until(() => evaluate(`Boolean(document.querySelector('[data-row-ordinal="700"]'))`));
  const variableFarRow = await evaluate(`(() => { const row=document.querySelector('[data-row-ordinal="700"]');
    return { index:row.getAttribute('aria-rowindex'), top:row.getBoundingClientRect().top }; })()`);
  assert.equal(variableFarRow.index, '702');
  assert.ok(Number.isFinite(variableFarRow.top));
  const selectionsBeforeConversationClick = await evaluate('window.receipt.selected.length');
  await click(`document.querySelector('[data-row-ordinal="700"] [role="gridcell"]')`);
  const conversationSelection = await until(() => evaluate(
    `window.receipt.selected.length > ${selectionsBeforeConversationClick} && window.receipt.selected.at(-1)`,
  ));
  assert.equal(conversationSelection, '700');

  await evaluate('window.fixture.startFollowing()');
  await until(() => evaluate('window.receipt.mode.followMode === true'));
  await until(() => evaluate(`(() => { const grid=document.querySelector('.data-grid-scroll');
    return grid.scrollTop+grid.clientHeight >= grid.scrollHeight-2; })()`));
  await until(() => evaluate('window.receipt.tails.at(-1) === "799"'));
  await evaluate('window.fixture.appendRow()');
  await until(() => evaluate('window.receipt.tails.at(-1) === "800" && Boolean(document.querySelector(`[data-row-ordinal="800"]`))'));
  const followToTail = await evaluate(`(() => { const grid=document.querySelector('.data-grid-scroll');
    return { lastOrdinal:[...grid.querySelectorAll('[data-row-ordinal]')].at(-1)?.dataset.rowOrdinal,
      scrollTop:grid.scrollTop, clientHeight:grid.clientHeight, scrollHeight:grid.scrollHeight, tails:window.receipt.tails.slice(-2) }; })()`);
  assert.equal(followToTail.lastOrdinal, '800');
  assert.ok(followToTail.scrollTop + followToTail.clientHeight >= followToTail.scrollHeight - 2);
  const productRevision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: product, encoding: 'utf8', windowsHide: true }).trim();
  const sourcePaths = [...new Set([
    ...Object.keys(bundled.metafile.inputs)
      .filter((path) => path.replaceAll('\\', '/').startsWith('src/'))
      .map((path) => path.replaceAll('\\', '/')),
    'test/webview/record-table.dom-smoke.mjs',
    'pnpm-lock.yaml',
  ])].sort();
  const sourceManifest = await Promise.all(sourcePaths.map(async (path) => ({
    path,
    sha256: createHash('sha256').update(await readFile(join(product, path))).digest('hex'),
  })));
  const sourceManifestSha256 = createHash('sha256').update(JSON.stringify(sourceManifest)).digest('hex');
  const fixtureArtifacts = await Promise.all(['fixture.js', 'fixture.css'].map(async (path) => ({
    path,
    sha256: createHash('sha256').update(await readFile(join(output, path))).digest('hex'),
  })));
  const receipt = { productRevision, sourceManifestSha256, sourceManifest, fixtureArtifacts, initial, farRow, hiddenCycle,
    variableHeights, variableFarRow, followToTail, selectedOrdinal: conversationSelection, browser: await client.send('Browser.getVersion'),
    scope: 'real React DOM mount with @tanstack/react-virtual; synthetic rows; not a VS Code host acceptance' };
  await writeFile(join(output, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`);
  console.log(JSON.stringify(receipt));
} catch (error) {
  if (client) {
    const diagnostic = await evaluate(`({ selected:window.receipt?.selected, mode:window.receipt?.mode, tails:window.receipt?.tails,
      grid:document.querySelector('.data-grid-scroll')?.outerHTML.slice(0,3000) })`).catch(() => undefined);
    if (diagnostic !== undefined) {
      await writeFile(join(output, 'failure.json'), JSON.stringify(diagnostic, null, 2)).catch(() => {});
    }
  }
  throw error;
} finally {
  if (client) { await client.send('Browser.close').catch(() => {}); client.close(); }
  if (browser.exitCode === null) await Promise.race([
    new Promise((done) => browser.once('exit', done)), new Promise((done) => setTimeout(done, 3000)),
  ]);
  if (browser.exitCode === null) browser.kill();
  if (!resolve(profile).startsWith(`${resolve(tmpdir())}${sep}jsonlview-record-table-browser-`)) throw new Error('Unexpected browser profile path');
  await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
}
