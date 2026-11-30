// Bounded production Layout/CSS smoke; synthetic contents, not VS Code Host acceptance.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { CdpClient } from '../../scripts/cdp-measurement-lifecycle.mjs';
import { assertOutsideTree } from '../../scripts/path-boundary.mjs';

const product = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const [browserPath, evidencePath] = process.argv.slice(2);
if (!browserPath || !evidencePath) throw new Error('Supply Chromium and a fresh outside-product evidence directory.');
const output = resolve(evidencePath);
await assertOutsideTree(product, output, 'Sessions pane DOM evidence');
await mkdir(output);
const source = path => JSON.stringify(join(product, path).replaceAll('\\', '/'));
const bundled = await build({
  stdin: { resolveDir: product, loader: 'tsx', contents: [
    "import React, {useState} from 'react';",
    "import {createRoot} from 'react-dom/client';",
    'import {SessionsWorkbenchLayout} from ' + source('src/webview/sessions-workbench.tsx') + ';',
    'window.paneReceipt={widths:[],selection:"retained-session"};',
    'function Fixture(){const [left,setLeft]=useState(true);const [right,setRight]=useState(true);',
    'return <SessionsWorkbenchLayout leftOpen={left} rightOpen={right}',
    'onToggleLeft={()=>setLeft(value=>!value)} onToggleRight={()=>setRight(value=>!value)}',
    'initialLeftPaneWidth={272} onLeftPaneWidthChange={width=>window.paneReceipt.widths.push(width)}',
    'sessions={<button id="synthetic-session">Selected session</button>}',
    'center={<button id="synthetic-reader">Reader center</button>}',
    'detail={<section aria-label="Selected session metadata">Synthetic session metadata</section>}/>;}',
    'createRoot(document.getElementById("fixture-root")).render(<Fixture/>);',
  ].join('\n') },
  bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', metafile: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  tsconfig: join(product, 'tsconfig.json'), outfile: join(output, 'fixture.js'),
});
const inputs = [...new Set([...Object.keys(bundled.metafile.inputs)
  .filter(path => !path.startsWith('<') && !path.includes('node_modules')),
  'test/webview/sessions-workbench-pane.dom-smoke.mjs'])].sort();
const sourceManifest = await Promise.all(inputs.map(async path => ({
  path: path.replaceAll('\\', '/'),
  sha256: createHash('sha256').update(await readFile(join(product, path))).digest('hex'),
})));
const productRevision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: product, encoding: 'utf8' }).trim();
await writeFile(join(output, 'source-manifest.json'), JSON.stringify({ productRevision, sourceManifest }, null, 2));
await writeFile(join(output, 'index.html'), '<!doctype html><html><head><meta charset="utf-8">'
  + '<style>html,body,#fixture-root{height:100%;margin:0}body{font:13px system-ui}'
  + ':root{--vscode-editor-background:#fff;--vscode-editor-foreground:#20242c;--vscode-sideBar-background:#f5f6f8;'
  + '--vscode-sideBar-foreground:#20242c;--vscode-panel-border:#d6d9de;--vscode-focusBorder:#005fb8}</style>'
  + '<link rel="stylesheet" href="fixture.css"></head><body><div id="fixture-root"></div><script src="fixture.js"></script></body></html>');

const profile = await mkdtemp(join(tmpdir(), 'jsonlview-pane-browser-'));
const browser = spawn(browserPath, ['--headless=new', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', '--user-data-dir=' + profile, 'about:blank'],
{ windowsHide: true, stdio: 'ignore' });
let client;
const until = async read => {
  const deadline = performance.now() + 10_000;
  while (performance.now() < deadline) {
    try { const result = await read(); if (result) return result; } catch {}
    await new Promise(done => setTimeout(done, 25));
  }
  throw new Error('Timed out waiting for pane DOM.');
};
const evaluate = async expression => {
  const result = await client.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  return result.result.value;
};
const paint = () => evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(done))))');
const viewport = async width => {
  await client.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
  await paint();
};
const click = async selector => {
  const point = await evaluate('(()=>{const e=document.querySelector(' + JSON.stringify(selector)
    + ');const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()');
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
  await paint();
};
const snapshot = () => evaluate('(()=>{'
  + 'const box=e=>{if(!e)return null;const r=e.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,left:r.left,right:r.right};};'
  + 'const hit=e=>{if(!e)return false;const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.left>=0&&r.right<=innerWidth&&e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));};'
  + 'const pane=id=>{const e=document.getElementById(id);const close=e.querySelector(".sessions-workbench-pane-heading button");return{visible:!e.hidden,inert:e.inert,rect:box(e),close:box(close),closeHit:hit(close)};};'
  + 'const shell=document.querySelector(".sessions-workbench");const separator=document.querySelector(".studio-left-splitter");'
  + 'return{width:innerWidth,left:pane("sessions-workbench-left"),right:pane("sessions-workbench-detail"),'
  + 'leftExpanded:document.querySelector(".navigator-action").getAttribute("aria-expanded"),rightExpanded:document.querySelector(".detail-layout-action").getAttribute("aria-expanded"),'
  + 'separator:box(separator),separatorHit:hit(separator),preferred:Number(shell.dataset.leftPreferredWidth),'
  + 'selection:window.paneReceipt.selection,widths:window.paneReceipt.widths,focus:document.activeElement?.id};})()');
const states = {};
try {
  const port = await until(async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
  const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  client = new CdpClient(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
  await client.open();
  await client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await client.send('Page.navigate', { url: pathToFileURL(join(output, 'index.html')).href });
  await until(() => evaluate('Boolean(document.querySelector(".sessions-workbench"))'));
  await paint();
  states.wideInitial = await snapshot();
  assert.ok(states.wideInitial.left.closeHit && states.wideInitial.right.closeHit && states.wideInitial.separatorHit);
  await viewport(360);
  states.narrowInitial = await snapshot();
  await writeFile(join(output, 'narrow-initial.json'), JSON.stringify(states.narrowInitial, null, 2));
  assert.equal(states.narrowInitial.left.closeHit, true, 'narrow left close must receive its own center hit');
  assert.equal(states.narrowInitial.left.visible, true);
  assert.equal(states.narrowInitial.right.visible, false);
  assert.equal(states.narrowInitial.right.inert, true);
  assert.equal(states.narrowInitial.leftExpanded, 'true');
  assert.equal(states.narrowInitial.rightExpanded, 'false');
  assert.equal(states.narrowInitial.separatorHit, true);
  assert.equal(states.narrowInitial.preferred, 272);
  assert.deepEqual(states.narrowInitial.widths, []);

  await click('.sessions-workbench-header .detail-layout-action');
  states.narrowRight = await snapshot();
  assert.equal(states.narrowRight.left.visible, false);
  assert.equal(states.narrowRight.left.inert, true);
  assert.equal(states.narrowRight.right.visible, true);
  assert.equal(states.narrowRight.right.closeHit, true);
  assert.equal(states.narrowRight.separator, null);
  await click('#sessions-workbench-detail .sessions-workbench-pane-heading button');
  states.narrowClosed = await snapshot();
  assert.equal(states.narrowClosed.left.visible || states.narrowClosed.right.visible, false);
  assert.notEqual(states.narrowClosed.focus, 'synthetic-reader');
  await click('.sessions-workbench-header .navigator-action');
  states.narrowLeftAgain = await snapshot();
  assert.equal(states.narrowLeftAgain.left.closeHit && states.narrowLeftAgain.separatorHit, true);
  const sash = states.narrowLeftAgain.separator;
  const point = { x: sash.x + sash.width / 2, y: sash.y + Math.min(150, sash.height / 2) };
  await client.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x - 20, y: point.y, buttons: 1 });
  await client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x - 20, y: point.y, button: 'left', clickCount: 1 });
  await paint();
  states.narrowDragged = await snapshot();
  assert.ok(states.narrowDragged.widths.length > 0, 'the visible narrow sash must accept a real drag');
  assert.equal(states.narrowDragged.preferred, 252);

  await viewport(1280);
  await click('.sessions-workbench-header .detail-layout-action');
  states.wideAgain = await snapshot();
  assert.equal(states.wideAgain.left.visible && states.wideAgain.right.visible, true);
  assert.ok(states.wideAgain.left.closeHit && states.wideAgain.right.closeHit && states.wideAgain.separatorHit);
  assert.equal(states.wideAgain.preferred, 252);
  assert.equal(states.wideAgain.selection, 'retained-session');
  const receipt = { productRevision, states, browser: await client.send('Browser.getVersion'),
    scope: 'real production SessionsWorkbenchLayout and CSS, controlled parent state and synthetic contents; not full App or installed Host acceptance' };
  await writeFile(join(output, 'receipt.json'), JSON.stringify(receipt, null, 2));
  console.log(JSON.stringify({ productRevision, narrowLeftHit: true, narrowDrag: true, wideBothHit: true }));
} catch (error) {
  await writeFile(join(output, 'failure.json'), JSON.stringify({ error: error.message, states }, null, 2));
  if (client) {
    const result = await client.send('Page.captureScreenshot', { format: 'png' }).catch(() => undefined);
    if (result) await writeFile(join(output, 'failure.png'), Buffer.from(result.data, 'base64'));
  }
  throw error;
} finally {
  if (client) { await client.send('Browser.close').catch(() => {}); client.close(); }
  if (browser.exitCode === null) await Promise.race([
    new Promise(done => browser.once('exit', done)), new Promise(done => setTimeout(done, 3000)),
  ]);
  if (browser.exitCode === null) browser.kill();
  if (!resolve(profile).startsWith(resolve(tmpdir()) + sep + 'jsonlview-pane-browser-')) throw new Error('Unexpected browser profile path.');
  await rm(profile, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
}
