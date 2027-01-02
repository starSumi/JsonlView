import { readFileSync } from 'node:fs';
import React, { type ComponentType, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_TABLE_COLUMNS, PROTOCOL_VERSION, keyPath, type ColumnSpec, type DocumentSummary,
  type ExtensionMessage, type ProblemRef, type RowPage, type WebviewRequest } from '../../src/shared/types';
import { ColumnChooser, DatasetTableControls, PageWaterfall, RecordPager, RecordQueryControls, RecordTable, TopQueryStudio } from '../../src/webview/features/record-query';
import { RunQueryAction } from '../../src/webview/features/record-query/RunQueryAction';
import { DatasetColumnOverview } from '../../src/webview/widgets/insights-panel';
import * as waterfallModel from '../../src/webview/features/record-query/waterfall-model';
import * as datasetColumnAnalysis from '../../src/webview/dataset-column-analysis';
import * as datasetTablePresentation from '../../src/webview/features/record-query/dataset-table';
import { nativeAppRuntime } from '../../src/webview/runtime/app-runtime';
import { getColumnText, recordColumnForPath } from '../../src/webview/format';
import type { PersistedWorkspaceState } from '../../src/webview/state';
import { WorkspaceHeader } from '../../src/webview/workspace-header';
import { DatasetInsights } from '../../src/webview/dataset-insights';
import { BfclInsights, InsightsPanel, InsightsView, type InsightsPanelProps } from '../../src/webview/widgets/insights-panel';
import { InsightsToolbar } from '../../src/webview/insights-toolbar';
import { WorkspaceSurface, type WorkspaceSurfaceProps } from '../../src/webview/features/workspace/WorkspaceSurface';
import { summarizeDatasetRecord } from '../../src/profiles/dataset-analysis';
import { summarizeBfclV3Record } from '../../src/profiles/datasets/bfcl-v3';
import { DetailDrawer } from '../../src/webview/widgets/detail-drawer';
import { AppShell, type StudioDrawers, StudioReaderSourceContext, StudioSourceContext } from '../../src/webview/features/app-shell';
import { AppWorkspaceHeader } from '../../src/webview/features/app-shell/AppWorkspaceHeader';
import type { StudioSessionsDrawerProps } from '../../src/webview/features/app-shell/StudioSessionsDrawer';
import type { AppProps } from '../../src/webview/App';
import { createStudioReaderRuntime } from '../../src/webview/features/studio-reader/runtime';
import { StudioReader } from '../../src/webview/features/studio-reader/StudioReader';
import type { StudioReaderAttached } from '../../src/shared/contracts/studio-reader';
import type { StudioInspectorActions, StudioReaderToolsPresentation } from '../../src/webview/features/studio-reader/presentation';
import { useStudioReaderTools } from '../../src/webview/features/app-shell/use-studio-reader-tools';
import { StudioReaderToolsSurface } from '../../src/webview/features/studio-reader/StudioReaderToolsSurface';
import { type StudioReaderDiagnostics, StudioReaderSourceFeedback } from '../../src/webview/features/app-shell/StudioReaderDiagnostics';
import type { StudioWorkspaceRoute } from '../../src/webview/features/app-shell/studio-workspace-state';
import type { StudioNavigationBootstrap } from '../../src/shared/contracts/studio-sessions';
import { isStartupStageReceipt, type StartupStageReceipt } from '../../src/shared/contracts/errors';

const accessibilityStyles = readFileSync(
  new URL('../../src/webview/styles/accessibility.css', import.meta.url),
  'utf8',
);

type Effect = { deps?: readonly unknown[] | undefined; cleanup?: (() => void) | undefined };
const hooks = vi.hoisted(() => ({
  cursor: 0, dirty: false, slots: [] as unknown[], layoutEffects: [] as Array<() => void>, effects: [] as Array<() => void>,
}));
const bodyClasses = new Set<string>();
const documentListeners = new Map<string, Set<EventListener>>();
let detailBoundary: { contains(target: Node): boolean; parentElement?: unknown } | undefined;
let detailToggleBoundary: { contains(target: Node): boolean } | undefined;

// The repository uses a Node test environment. This bounded hook host commits
// the real App, effects, reducer and controller without adding a DOM dependency.
// Child components are inspected at App's actual presentation boundary.
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  const same = (left?: readonly unknown[], right?: readonly unknown[]): boolean =>
    left !== undefined && right !== undefined && left.length === right.length
      && left.every((value, index) => Object.is(value, right[index]));
  const useState = <Value,>(initial: Value | (() => Value)) => {
    const index = hooks.cursor++;
    if (!(index in hooks.slots)) hooks.slots[index] = typeof initial === 'function' ? (initial as () => Value)() : initial;
    return [hooks.slots[index], (next: Value | ((value: Value) => Value)) => {
      const previous = hooks.slots[index] as Value;
      const value = typeof next === 'function' ? (next as (value: Value) => Value)(previous) : next;
      if (!Object.is(previous, value)) { hooks.slots[index] = value; hooks.dirty = true; }
    }] as const;
  };
  const useReducer = (reducer: (state: unknown, action: unknown) => unknown, initial: unknown,
    initialize: (value: unknown) => unknown) => {
    const [state, setState] = useState(() => initialize(initial));
    const dispatch = useMemo(() => (action: unknown) => setState((previous: unknown) => reducer(previous, action)), []);
    return [state, dispatch];
  };
  const useRef = <Value,>(initial: Value) => {
    const index = hooks.cursor++;
    hooks.slots[index] ??= { current: initial };
    return hooks.slots[index] as { current: Value };
  };
  const useMemo = <Value,>(factory: () => Value, deps?: readonly unknown[]) => {
    const index = hooks.cursor++;
    const prior = hooks.slots[index] as { value: Value; deps?: readonly unknown[] } | undefined;
    if (prior === undefined || !same(prior.deps, deps)) hooks.slots[index] = { value: factory(), deps };
    return (hooks.slots[index] as { value: Value }).value;
  };
  const useEffect = (setup: () => (() => void) | undefined, deps?: readonly unknown[]) => {
    const index = hooks.cursor++;
    const previous = hooks.slots[index] as Effect | undefined;
    if (previous !== undefined && same(previous.deps, deps)) return;
    const effect: Effect = { deps };
    hooks.slots[index] = effect;
    hooks.effects.push(() => { previous?.cleanup?.(); effect.cleanup = setup() || undefined; });
  };
  const useLayoutEffect = (setup: () => (() => void) | undefined, deps?: readonly unknown[]) => {
    const index = hooks.cursor++;
    const previous = hooks.slots[index] as Effect | undefined;
    if (previous !== undefined && same(previous.deps, deps)) return;
    const effect: Effect = { deps };
    hooks.slots[index] = effect;
    hooks.layoutEffects.push(() => { previous?.cleanup?.(); effect.cleanup = setup() || undefined; });
  };
  const useEffectEvent = <Args extends readonly unknown[], Result>(callback: (...args: Args) => Result): ((...args: Args) => Result) => {
    const ref = useRef<(...args: Args) => Result>(callback);
    ref.current = callback;
    return useMemo(() => (...args: Args) => ref.current(...args), []);
  };
  const replacements = { useState, useReducer, useRef, useMemo, useEffect, useLayoutEffect, useEffectEvent,
    useCallback: <Value,>(callback: Value, deps: readonly unknown[]) => useMemo(() => callback, deps) };
  return { ...react, ...replacements, default: { ...react, ...replacements } };
});

const sent: WebviewRequest[] = [];
const startupStages: StartupStageReceipt[] = [];
let persisted: PersistedWorkspaceState | undefined;
let tree: ReactElement;
let renderedWorkspaceSurfaceProps: WorkspaceSurfaceProps | undefined;
let App: (props?: AppProps) => React.JSX.Element;
let appProps: AppProps = {};
let browser: EventTarget;
let observeShellRender: (() => void) | undefined;

class StudioElement {
  readonly isConnected = true;
  readonly focus = vi.fn();
  readonly matchingSelectors = new Set<string>();
  readonly attributes = new Map<string, string>();
  parentElement: StudioElement | null = null;
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null; }
  contains(target: unknown): boolean { return target === this; }
  closest(selectors: string): StudioElement | null {
    return selectors.split(',').some((selector) => this.matchingSelectors.has(selector.trim())) ? this : this.parentElement?.closest(selectors) ?? null;
  }
}

beforeAll(async () => {
  vi.stubGlobal('Element', StudioElement);
  vi.stubGlobal('HTMLElement', StudioElement);
  vi.stubGlobal('Node', StudioElement);
  vi.stubGlobal('document', { body: {
    dataset: { documentId: 'doc', generation: 'bootstrap', pageSize: '20', startupId: 'app-column-projection' },
    classList: { add: (name: string) => bodyClasses.add(name), remove: (name: string) => bodyClasses.delete(name) },
  },
  getElementById: (id: string) => id === 'record-detail' ? detailBoundary ?? null : null,
  querySelector: (selector: string) => selector === '[data-detail-toggle]' ? detailToggleBoundary ?? null : null,
  addEventListener: (type: string, listener: EventListener) => {
    const listeners = documentListeners.get(type) ?? new Set<EventListener>();
    listeners.add(listener); documentListeners.set(type, listeners);
  },
  removeEventListener: (type: string, listener: EventListener) => documentListeners.get(type)?.delete(listener) });
  browser = Object.assign(new EventTarget(), { innerWidth: 1400,
    setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
    __jsonlViewVscodeApi: { getState: () => persisted, setState: vi.fn((value: PersistedWorkspaceState) => { persisted = value; }),
      postMessage: (message: unknown) => {
        if (isStartupStageReceipt(message)) startupStages.push(message);
        else sent.push(message as WebviewRequest);
      } },
  });
  vi.stubGlobal('window', browser);
  ({ App } = await import('../../src/webview/App'));
});

beforeEach(() => {
  vi.useFakeTimers();
  hooks.slots = []; hooks.layoutEffects = []; hooks.effects = []; hooks.cursor = 0;
  documentListeners.clear(); detailBoundary = undefined; detailToggleBoundary = undefined;
  renderedWorkspaceSurfaceProps = undefined;
  bodyClasses.clear();
  Object.assign(browser, { innerWidth: 1400 });
  sent.length = 0; startupStages.length = 0; persisted = undefined;
  observeShellRender = undefined;
  appProps = {};
  document.body.dataset.generation = 'bootstrap';
  document.body.dataset.startupId = 'app-column-projection';
  delete document.body.dataset.sessionNavigation;
  delete document.body.dataset.nativeDocumentActivation;
  delete document.body.dataset.studioReaderGeneration;
  delete document.body.dataset.waterfallPreference;
  Object.assign(document, { activeElement: undefined, visibilityState: undefined, hidden: false });
});
afterEach(() => {
  for (const slot of hooks.slots) (slot as Effect | undefined)?.cleanup?.();
  hooks.layoutEffects = [];
  hooks.effects = [];
  vi.useRealTimers();
});
afterAll(() => { vi.unstubAllGlobals(); });

function commit(render: () => ReactElement = () => App(appProps)): void {
  let renders = 0;
  do {
    if (++renders > 25) throw new Error('Hook effects did not settle');
    hooks.cursor = 0; hooks.dirty = false;
    tree = expandInsightsPanel(render()) as ReactElement;
    observeShellRender?.();
    for (const run of hooks.layoutEffects.splice(0)) run();
    for (const run of hooks.effects.splice(0)) run();
  } while (hooks.dirty);
}

// Expand the real, hook-free presentation components so the existing assertions
// continue inspecting its rendered controls and status region, not a props stub.
function expandInsightsPanel(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expandInsightsPanel);
  if (!React.isValidElement<{ children?: ReactNode }>(node)) return node;
  if (node.type === AppWorkspaceHeader) {
    return expandInsightsPanel(AppWorkspaceHeader(node.props as React.ComponentProps<typeof AppWorkspaceHeader>));
  }
  if (node.type === DatasetTableControls) {
    return expandInsightsPanel(DatasetTableControls(node.props as React.ComponentProps<typeof DatasetTableControls>));
  }
  if (node.type === StudioReaderSourceContext) {
    return expandInsightsPanel(StudioReaderSourceContext(node.props as React.ComponentProps<typeof StudioReaderSourceContext>));
  }
  if (node.type === WorkspaceSurface) {
    renderedWorkspaceSurfaceProps = node.props as WorkspaceSurfaceProps;
    return expandInsightsPanel(WorkspaceSurface(node.props as WorkspaceSurfaceProps));
  }
  if (node.type === InsightsPanel) {
    return expandInsightsPanel(InsightsPanel(node.props as InsightsPanelProps));
  }
  if (node.props.children === undefined) return node;
  return React.cloneElement(node, { children: expandInsightsPanel(node.props.children) });
}

function props<Props,>(component: ComponentType<Props>): Props {
  const expandPresentation = (node: ReactNode): ReactNode =>
    React.isValidElement(node) && node.type === WorkspaceSurface
      ? WorkspaceSurface(node.props as WorkspaceSurfaceProps)
      : node;
  const find = (node: ReactNode): Props | undefined => {
    node = expandPresentation(node);
    if (Array.isArray(node)) {
      for (const child of node) { const found = find(child); if (found !== undefined) return found; }
    } else if (React.isValidElement<{ children?: ReactNode }>(node)) {
      if (node.type === component) return node.props as Props;
      const foundInChildren = find(node.props.children);
      if (foundInChildren !== undefined) return foundInChildren;
      const slots = node.props as { secondary?: ReactNode; queryContent?: ReactNode };
      return find(slots.secondary) ?? find(slots.queryContent);
    }
    return undefined;
  };
  const found = find(tree);
  if (found === undefined) throw new Error('App child missing');
  return found;
}

function componentCount(node: ReactNode, component: React.ElementType): number {
  if (React.isValidElement(node) && node.type === WorkspaceSurface) {
    return componentCount(WorkspaceSurface(node.props as WorkspaceSurfaceProps), component);
  }
  if (Array.isArray(node)) return node.reduce((count, child) => count + componentCount(child, component), 0);
  if (!React.isValidElement<{ children?: ReactNode; secondary?: ReactNode; queryContent?: ReactNode }>(node)) return 0;
  const own = node.type === component ? 1 : 0;
  return own + componentCount(node.props.children, component) + componentCount(node.props.secondary, component)
    + componentCount(node.props.queryContent, component);
}

function elementByClassName(className: string): ReactElement | undefined {
  const find = (node: ReactNode): ReactElement | undefined => {
    if (React.isValidElement(node) && node.type === WorkspaceSurface) {
      return find(WorkspaceSurface(node.props as WorkspaceSurfaceProps));
    }
    if (Array.isArray(node)) {
      for (const child of node) { const found = find(child); if (found !== undefined) return found; }
    } else if (React.isValidElement<{ children?: ReactNode; className?: string; secondary?: ReactNode }>(node)) {
      if (node.props.className?.split(' ').includes(className)) return node;
      const found = find(node.props.children);
      if (found !== undefined) return found;
      return find(node.props.secondary);
    }
    return undefined;
  };
  return find(tree);
}

interface TestButtonProps {
  children?: ReactNode;
  disabled?: boolean;
  onClick?: () => void;
}

function buttonWithin(node: ReactNode, label: string): ReactElement<TestButtonProps> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = buttonWithin(child, label);
      if (found !== undefined) return found;
    }
  } else if (React.isValidElement<TestButtonProps>(node)) {
    if (node.type === 'button' && React.Children.toArray(node.props.children)
      .filter(child => typeof child === 'string').join('').trim() === label) return node;
    return buttonWithin(node.props.children, label);
  }
  return undefined;
}

function last<Type extends WebviewRequest['type']>(type: Type): Extract<WebviewRequest, { type: Type }> {
  const request = [...sent].reverse().find((candidate) => candidate.type === type);
  if (request === undefined) throw new Error(`Missing ${type}`);
  return request as Extract<WebviewRequest, { type: Type }>;
}
function cancels(requestId: string): boolean {
  return sent.some((message) => message.type === 'CANCEL' && message.payload.targetRequestId === requestId);
}
function deliver<Type extends ExtensionMessage['type']>(type: Type,
  payload: Extract<ExtensionMessage, { type: Type }>['payload'], request: WebviewRequest,
  generation = 'g1', commitAfter = true): void {
  const message = { protocolVersion: PROTOCOL_VERSION, type, documentId: 'doc', generation,
    requestId: request.requestId, delivery: type === 'REVEAL' ? 'request' : 'reply', payload };
  browser.dispatchEvent(new MessageEvent('message', { data: message }));
  if (commitAfter) commit();
}
function deliverBroadcast(type: string, payload: unknown, commitAfter = true): void {
  browser.dispatchEvent(new MessageEvent('message', { data: { protocolVersion: PROTOCOL_VERSION, type,
    documentId: 'doc', generation: 'g1', requestId: '', direction: 'host-to-webview', delivery: 'broadcast', payload } }));
  if (commitAfter) commit();
}
const recordColumn = (name: string): ColumnSpec => recordColumnForPath(keyPath(name))!;
const status = recordColumn('status');
const prompt = recordColumn('prompt');
const extra = recordColumn('extra');
const summary: DocumentSummary = {
  snapshot: { documentId: 'doc', generation: 'g1', uri: 'file:///synthetic.jsonl', scheme: 'file', sizeBytes: '9000',
    mtimeMs: 1, prefixFingerprint: 'synthetic', observedAt: '2026-10-15T00:00:00Z' },
  profileId: 'generic', profileSuggestions: [], indexedBytes: '9000', indexedRecords: '80',
  indexingComplete: true, validRecords: '80', problemRecords: '0',
};
function page(columns: ColumnSpec[], start = 0, descending = false): RowPage {
  return { columns, rows: Array.from({ length: 20 }, (_, index) => {
    const ordinal = String(descending ? start - index : start + index);
    return { ref: { generation: 'g1', ordinal, byteStart: String(Number(ordinal) * 100),
      byteEndExclusive: String(Number(ordinal) * 100 + 99), contentByteLength: '99', delimiterByteLength: 1,
      parseState: 'valid' }, genericSummary: `keep ${ordinal}`,
      cells: columns.map((column) => ({ columnId: column.id, kind: 'string', value: `${column.label} ${ordinal}` })) };
  }), anchorOrdinal: String(descending ? start - 19 : start + 19), hasBefore: start > 0,
  hasAfter: true, indexedRecords: '80', totalRecords: '80' };
}
function boot(columns: ColumnSpec[] = [status, prompt]): void {
  commit();
  deliver('OPENED', summary, last('READY'));
  deliver('ROWS', page(columns), last('GET_ROWS'));
}
const rowRequests = (): WebviewRequest[] => sent.filter((request) => request.type === 'GET_ROWS');
function sessionDrawer(): StudioSessionsDrawerProps {
  const sessions = props(AppShell).sessionsContent;
  if (!React.isValidElement<StudioSessionsDrawerProps>(sessions)) throw new Error('Expected a Sessions drawer');
  return sessions.props;
}
const catalogRequests = () => sent.filter(request => request.type === 'SESSIONS_REQUEST' && request.payload.type === 'list');

function ReaderToolsHookHost(...args: Parameters<typeof useStudioReaderTools>) {
  return useStudioReaderTools(...args);
}

it('reconciles an inactive reader without executing automatic rows or follow restoration', () => {
  persisted = { followMode: true };
  commit(); const ready = last('READY');
  expect(ready.payload.restoredState).toMatchObject({ followMode: true });
  appProps = { readerActive: false }; commit();
  const before = sent.length;
  deliver('OPENED', { ...summary, profileId: 'generic', profileVersion: 'changed' }, ready);
  deliverBroadcast('INDEX_PROGRESS', { ...summary, profileVersion: 'changed', indexedBytes: '10000', indexedRecords: '90', indexingComplete: false });
  expect(startupStages).toMatchObject([{ stage: 'opened-accepted', documentId: 'doc', generation: 'g1', startupId: 'app-column-projection' }]);
  expect(sent.slice(before).filter(request => request.type !== 'CANCEL')).toEqual([]);
  expect(renderedWorkspaceSurfaceProps!.state.summary?.profileVersion).toBe('changed');
  appProps = { readerActive: true }; commit();
});

it('resumes a retained reader once per activation and reports startup in commit order', () => {
  const readerRuntime = nativeAppRuntime();
  const readyCount = () => sent.filter((request) => request.type === 'READY').length;
  appProps = { readerRuntime };
  commit();
  expect(readyCount()).toBe(1);
  deliver('OPENED', summary, last('READY'));
  deliver('ROWS', page([status, prompt]), last('GET_ROWS'), 'g1', false);
  expect(startupStages.map(({ stage }) => stage)).toEqual(['opened-accepted']);
  commit();
  expect(startupStages.map(({ stage }) => stage)).toEqual(['opened-accepted', 'page-committed']);

  for (const expected of [2, 3]) {
    appProps = { readerRuntime, readerActive: false };
    commit();
    expect(readyCount()).toBe(expected - 1);
    appProps = { readerRuntime, readerActive: true };
    commit();
    expect(readyCount()).toBe(expected);
    deliver('OPENED', summary, last('READY'));
    vi.advanceTimersByTime(10_000);
    commit();
    expect(readyCount()).toBe(expected);
    expect(startupStages.map(({ stage }) => stage)).toEqual(['opened-accepted', 'page-committed']);
  }
});

it('keeps reader tool host refs stable and fences replacement before late cleanup', () => {
  const make = (revision: number): StudioReaderAttached => ({ type: 'STUDIO_READER_ATTACHED', protocolVersion: 1,
    generation: 'a'.repeat(32), attachmentId: '00000000-0000-4000-8000-' + String(revision).padStart(12, '0'), navigationRevision: revision,
    source: { documentId: `document-${revision}`, generation: `source-${revision}`, uri: 'file:///synthetic.jsonl', pageSize: 20 } });
  let reader = make(1); const current = { current: reader as StudioReaderAttached | undefined }; const navigate = vi.fn();
  const render = () => { hooks.cursor = 0; hooks.dirty = false; return ReaderToolsHookHost(reader, current, true, 'mcp', navigate); };
  const first = render(); const oldRef = first.mcp.props.ref as (node: HTMLDivElement | null) => void;
  const a = {} as HTMLDivElement; oldRef(a);
  for (let index = 0; index < 30; index++) {
    const next = render();
    expect(next.mcp.props.ref).toBe(oldRef); expect(next.presentation.mcpHost).toBe(a);
    oldRef(a); expect(hooks.dirty).toBe(false);
  }
  reader = make(2); current.current = reader;
  expect(first.presentation.isCurrent()).toBe(false);
  first.presentation.openMcp(); expect(navigate).not.toHaveBeenCalled();
  const replacing = render(); expect(replacing.presentation.mcpHost).toBeNull();
  const b = {} as HTMLDivElement; (replacing.mcp.props.ref as (node: HTMLDivElement | null) => void)(b);
  render(); oldRef(null); expect(hooks.dirty).toBe(false);
  expect(render().presentation.mcpHost).toBe(b);
  current.current = undefined;
  expect(render().presentation.mcpHost).toBeNull();
});

it('rejects retired diagnostic callbacks before clipboard effects and after awaited copying', async () => {
  let current = true;
  const originalNavigator = globalThis.navigator;
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  appProps = { studioTools: { mcpHost: null, diagnosticsHost: null, route: 'diagnostics',
    isCurrent: () => current, canUse: tool => current && tool === 'diagnostics', openMcp: vi.fn() } };
  commit();
  const surface = props(StudioReaderToolsSurface);
  const diagnose = (surface.diagnostics as ReactElement<React.ComponentProps<typeof StudioReaderDiagnostics>>).props.onDiagnose;
  const error = { code: 'SYNTHETIC', message: 'Synthetic diagnostic', recoverable: true };
  current = false;
  await diagnose(error, 'copy'); expect(writeText).not.toHaveBeenCalled();
  current = true;
  let finish!: () => void;
  writeText.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const pending = diagnose(error, 'explain');
  expect(writeText).toHaveBeenCalledOnce(); current = false; finish(); await pending;
  expect(sent.filter(request => request.type === 'DIAGNOSE_ERROR')).toEqual([]);
  vi.stubGlobal('navigator', originalNavigator);
});

describe('embedded Query diagnostic actions', () => {
  let runtime: ReturnType<typeof createStudioReaderRuntime> | undefined;
  let originalNavigator: Navigator;
  const writeText = vi.fn<(_: string) => Promise<void>>();
  beforeEach(() => {
    originalNavigator = globalThis.navigator;
    writeText.mockReset().mockResolvedValue();
    vi.stubGlobal('navigator', { clipboard: { writeText } });
  });
  afterEach(() => { runtime?.dispose(); runtime = undefined; vi.stubGlobal('navigator', originalNavigator); });

  function openFailedQuery() {
    const attached: StudioReaderAttached = { type: 'STUDIO_READER_ATTACHED', protocolVersion: 1, generation: 'a'.repeat(32),
      attachmentId: '00000000-0000-4000-8000-000000000127', navigationRevision: 1,
      source: { documentId: 'doc', generation: 'g1', epoch: 0, uri: summary.snapshot.uri, pageSize: 20 } };
    const current = { current: attached as StudioReaderAttached | undefined };
    let active = true;
    let route: StudioWorkspaceRoute = 'sessions';
    let tools: StudioReaderToolsPresentation;
    const dataActive = () => active && route === 'sessions';
    runtime = createStudioReaderRuntime(attached, wire => {
      const payload = (wire as { payload: unknown }).payload;
      if (!isStartupStageReceipt(payload)) sent.push(payload as WebviewRequest);
    }, browser, { sessionsVisible: true, leftPaneControls: 'sessions-workbench-left', onToggleSessions() {} },
    () => active && tools.isCurrent(), () => dataActive() ? 'reader' : tools.route ?? 'paused');
    const readerRuntime = runtime;
    // Commit the real parent tools hook and App together, retaining their hook
    // slots across outer-route changes just as the embedded reader does.
    const render = () => {
      tools = ReaderToolsHookHost(attached, current, active, route, next => { route = next; }).presentation;
      return App({ readerRuntime, readerActive: dataActive(), studioTools: tools });
    };
    const flush = () => commit(render);
    const receive = (type: ExtensionMessage['type'], payload: unknown, request: WebviewRequest) => {
      browser.dispatchEvent(new MessageEvent('message', { data: { type: 'STUDIO_READER_MESSAGE', protocolVersion: 1,
        generation: attached.generation, attachmentId: attached.attachmentId, navigationRevision: attached.navigationRevision,
        payload: { protocolVersion: 1, direction: 'host-to-webview', type, documentId: 'doc', generation: 'g1', epoch: 0,
          requestId: request.requestId, delivery: 'reply', payload } } }));
      flush();
    };
    const feedback = () => {
      const node = props(TopQueryStudio).sourceFeedback;
      if (!React.isValidElement<React.ComponentProps<typeof StudioReaderSourceFeedback>>(node)
        || node.type !== StudioReaderSourceFeedback) throw new Error('Query feedback missing');
      return node.props;
    };
    flush();
    receive('OPENED', { ...summary, snapshot: { ...summary.snapshot, epoch: 0 } }, last('READY'));
    receive('ROWS', page([status, prompt]), last('GET_ROWS'));
    props(AppShell).onOpenQuery(); flush();
    props(TopQueryStudio).queryControls.onSearchChange('embedded diagnostic');
    props(TopQueryStudio).onRun(); flush();
    receive('ERROR', { code: 'REQUEST_FAILED', message: 'Synthetic embedded Query failure', recoverable: true }, last('GET_ROWS'));
    expect(tools!.isCurrent()).toBe(true);
    expect(tools!.canUse('diagnostics')).toBe(false);
    expect(props(TopQueryStudio)).toMatchObject({ open: true, suspended: false, pending: false });
    expect(feedback().error?.code).toBe('REQUEST_FAILED');
    return {
      attached, flush, feedback,
      click(action: 'copy' | 'explain') {
        const source = feedback();
        let pending: Promise<void> | undefined;
        const rendered = StudioReaderSourceFeedback({ ...source,
          onDiagnose: (...args) => { pending = source.onDiagnose(...args); return pending; } });
        buttonWithin(rendered, action === 'copy' ? 'Copy context' : 'Explain with VS Code Chat')!.props.onClick!();
        if (!pending) throw new Error('Diagnostic action missing');
        return pending;
      },
      diagnostics() {
        route = 'diagnostics'; flush();
        expect(tools.canUse('diagnostics')).toBe(true);
        const surface = props(StudioReaderToolsSurface);
        return (surface.diagnostics as ReactElement<React.ComponentProps<typeof StudioReaderDiagnostics>>).props;
      },
      leave(reason: 'closed' | 'hidden' | 'inactive' | 'other-route' | 'retired') {
        if (reason === 'closed') props(TopQueryStudio).onClose();
        else if (reason === 'hidden') props(AppShell).workspace!.activate('collections');
        else if (reason === 'inactive') active = false;
        else if (reason === 'other-route') route = 'operations';
        else current.current = { ...attached, attachmentId: '00000000-0000-4000-8000-000000000128', navigationRevision: 2 };
        flush();
      },
    };
  }

  it.each(['copy', 'explain'] as const)('delivers %s from the active Query while the outer reader route is sessions', async action => {
    const reader = openFailedQuery();
    await reader.click(action); reader.flush();
    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText.mock.calls[0]![0]).toContain('Synthetic embedded Query failure');
    expect(sent.filter(request => request.type === 'DIAGNOSE_ERROR')).toEqual([expect.objectContaining({
      type: 'DIAGNOSE_ERROR', documentId: 'doc', generation: 'g1', epoch: 0,
      payload: { code: 'REQUEST_FAILED', message: 'Synthetic embedded Query failure', action },
    })]);
    expect(reader.feedback().status).toContain(action === 'copy' ? 'Diagnostic context copied.' : 'Diagnostic prompt copied.');
  });

  it.each(['copy', 'explain'] as const)('preserves %s from the dedicated diagnostics route while reader data is paused', async action => {
    const reader = openFailedQuery();
    const diagnostics = reader.diagnostics();
    await diagnostics.onDiagnose(diagnostics.error!, action); reader.flush();
    expect(writeText).toHaveBeenCalledOnce();
    expect(last('DIAGNOSE_ERROR').payload.action).toBe(action);
  });

  it.each(['closed', 'hidden', 'inactive', 'other-route', 'retired'] as const)('rejects %s Query actions before clipboard work', async reason => {
    const reader = openFailedQuery();
    reader.leave(reason);
    await reader.click('copy'); reader.flush();
    expect(writeText).not.toHaveBeenCalled();
    expect(sent.filter(request => request.type === 'DIAGNOSE_ERROR')).toEqual([]);
    expect(reader.feedback().status).toBeUndefined();
  });

  it.each(['closed', 'hidden', 'inactive', 'other-route', 'retired'] as const)('rejects %s Query completion after awaited copying', async reason => {
    const reader = openFailedQuery();
    let finish!: () => void;
    writeText.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const pending = reader.click('explain');
    expect(writeText).toHaveBeenCalledOnce();
    reader.leave(reason); finish(); await pending; reader.flush();
    expect(sent.filter(request => request.type === 'DIAGNOSE_ERROR')).toEqual([]);
    expect(reader.feedback().status).toBeUndefined();
  });
});

function chooseWorkspaceTab(label: string): void {
  const visit = (node: ReactNode): boolean => {
    if (Array.isArray(node)) return node.some(visit);
    if (!React.isValidElement<{ children?: ReactNode; onClick?: () => void; role?: string }>(node)) return false;
    if (node.type === 'button' && node.props.role === 'tab'
      && React.Children.toArray(node.props.children).some((child) =>
        React.isValidElement<{ className?: string; children?: ReactNode }>(child)
          && child.props.className === 'workspace-tab-label' && child.props.children === label)) {
      node.props.onClick?.(); return true;
    }
    return visit(node.props.children);
  };
  expect(visit(props(WorkspaceHeader).navigation)).toBe(true);
  commit();
}

it('keeps Problems tab entry counts separate from generation-wide observed records', () => {
  const navigation = () => renderToStaticMarkup(<>{props(WorkspaceHeader).navigation}</>);
  commit();
  deliver('OPENED', { ...summary, problemRecords: '7' }, last('READY'));
  expect(navigation()).toContain('aria-label="Problems"');

  deliver('ROWS', page([status, prompt]), last('GET_ROWS'));
  expect(navigation()).toContain('Problems, 0 entries on the current row page');
  expect(props(WorkspaceHeader).problemRecords).toBe('7');

  chooseWorkspaceTab('Problems');
  const problemRef = page([status, prompt]).rows[0]!.ref;
  const problem: ProblemRef = { code: 'INVALID_JSON', message: 'Malformed record', severity: 'error', ref: problemRef };
  deliver('PROBLEMS', { items: [problem], anchorOrdinal: '0', hasBefore: false, hasAfter: true,
    indexedRecords: '80', observedProblemRecords: '8', complete: false,
    scan: { examinedRecords: '20', examinedBytes: '1000', cursorOrdinal: '19', direction: 'forward' } }, last('GET_PROBLEMS'));

  expect(navigation()).toContain('Problems, 1 entry on the current scan page');
  expect(props(WorkspaceHeader).problemRecords).toBe('8');
});

it('bounds the initial and continuation Problems requests for a 500-row viewport', () => {
  const previousPageSize = document.body.dataset.pageSize;
  document.body.dataset.pageSize = '500';
  try {
    commit();
    deliver('OPENED', summary, last('READY'));
    expect(last('GET_ROWS').payload.limit).toBe(500);
    chooseWorkspaceTab('Problems');
    const first = last('GET_PROBLEMS');
    expect(first.payload).toEqual({ limit: 200 });
    deliver('PROBLEMS', { items: [], anchorOrdinal: '0', hasBefore: false, hasAfter: true,
      indexedRecords: '500', observedProblemRecords: '0', complete: false,
      scan: { examinedRecords: '200', examinedBytes: '1000', cursorOrdinal: '199', direction: 'forward' } }, first);

    renderedWorkspaceSurfaceProps!.onContinueProblems();
    expect(last('GET_PROBLEMS').requestId).not.toBe(first.requestId);
    expect(last('GET_PROBLEMS').payload).toEqual({ limit: 200, anchorOrdinal: '199', direction: 'forward' });
  } finally {
    document.body.dataset.pageSize = previousPageSize;
  }
});

const visibleValues = (): string[] => {
  const table = props(RecordTable);
  return table.columns.map((column) => getColumnText(table.rows[0]!, column.id));
};

describe('Dataset Table shared wiring', () => {
  beforeEach(() => { document.body.dataset.startupId = 'dataset-wiring-test'; });
  afterEach(() => { delete document.body.dataset.startupId; vi.restoreAllMocks(); });
  const overview = () => props(DatasetColumnOverview);
  const enable = () => {
    const profileEpoch = (renderedWorkspaceSurfaceProps!.state.summary?.profileEpoch ?? -1) + 1;
    buttonWithin(elementByClassName('dataset-table-controls'), 'Dataset Table')!.props.onClick!(); commit();
    const request = last('SET_PROFILE');
    deliver('PROFILE_CHANGED', { profileId: request.payload.profileId, profileVersion: '1', profileEpoch,
      columns: [status, prompt] }, request);
  };
  const datasetPage = (start = 0): RowPage => {
    const result = page([status, prompt], start);
    const values = ['Ready', 'ready', '1', 1, true] as const;
    result.projection = { conversation: true, dataset: true };
    result.rows = result.rows.map((row, index) => ({ ...row,
      ref: { ...row.ref, byteEndExclusive: String(BigInt(row.ref.byteStart) + 99n) },
      cells: [{ columnId: status.id, kind: typeof values[index % values.length] as 'string' | 'number' | 'boolean', value: values[index % values.length]! },
        row.cells[1]!],
      dataset: summarizeDatasetRecord({ question: 'question', answer: 'answer' }),
      conversation: { parts: [{ role: 'user', label: 'user', text: 'bounded question', path: keyPath('question') }], truncated: false },
    }));
    return result;
  };
  const bootDataset = () => {
    boot(); enable();
    deliver('ROWS', datasetPage(), last('GET_ROWS'));
    props(RecordPager).onNext(); commit();
    deliver('ROWS', datasetPage(20), last('GET_ROWS'));
  };

  it('routes the legacy Generic entry through SET_PROFILE before admitting one Dataset overview', () => {
    const build = vi.spyOn(waterfallModel, 'buildPageWaterfall');
    commit(); deliver('OPENED', summary, last('READY'));
    expect(renderedWorkspaceSurfaceProps?.datasetTable).toMatchObject({ eligible: true, enabled: false });
    const initial = last('GET_ROWS'); expect(initial.payload.projection).toEqual({ conversation: false, dataset: false });
    buttonWithin(elementByClassName('dataset-table-controls'), 'Dataset Table')!.props.onClick!(); commit();
    const profile = last('SET_PROFILE'); expect(profile.payload.profileId).toBe('dataset');
    expect(rowRequests()).toHaveLength(1);
    expect(componentCount(tree, DatasetColumnOverview)).toBe(0);
    deliver('PROFILE_CHANGED', { profileId: 'dataset', profileVersion: '1', profileEpoch: 0, columns: [status, prompt] }, profile);
    const refresh = last('GET_ROWS');
    expect(rowRequests()).toHaveLength(2);
    expect(refresh.payload.projection).toEqual({ conversation: true, dataset: true });
    expect(componentCount(tree, DatasetColumnOverview)).toBe(0);
    deliver('ROWS', { ...page([status, prompt]), projection: initial.payload.projection! }, initial);
    expect(renderedWorkspaceSurfaceProps!.state.acceptedRowsRevision).toBe(0);
    deliver('ROWS', datasetPage(), refresh);
    expect(overview()).toMatchObject({ expanded: false });
    expect(overview().summary).toBeUndefined();
    expect(overview().distributions).toHaveLength(2);
    expect(props(RecordTable).datasetColumns?.distributions).toBe(overview().distributions);
    const requests = rowRequests().length;
    overview().onToggle(true); commit();
    expect(overview().summary).toMatchObject({ scope: 'visible-page', scenes: { qa: 20 } });
    expect(overview().columnCoverage).toMatchObject({ requestedRecords: 20, sampledRecords: 20, sampledColumns: 2 });
    expect(rowRequests()).toHaveLength(requests);
    expect(build).not.toHaveBeenCalled();
  });

  it('selects the zero-score Dataset option for ordinary unknown-scene records and remembers explicit disclosure across pages', () => {
    const build = vi.spyOn(waterfallModel, 'buildPageWaterfall');
    const profileSelect = () => props('select' as unknown as ComponentType<{
      children: ReactElement<{ value: string; children: string }>[];
      disabled: boolean;
      onChange: (event: { target: { value: string } }) => void;
    }>);
    commit(); deliver('OPENED', { ...summary,
      profileSuggestions: [{ id: 'dataset', displayName: 'Dataset', score: 0, reasons: [] }] }, last('READY'));
    expect(profileSelect().children.map(option => ({ id: option.props.value, displayName: option.props.children })))
      .toContainEqual({ id: 'dataset', displayName: 'Dataset' });
    expect(elementByClassName('profile-suggestion')).toBeUndefined();
    expect(profileSelect().disabled).toBe(false);
    deliver('ROWS', page([status, prompt]), last('GET_ROWS'));
    profileSelect().onChange({ target: { value: 'dataset' } }); commit();
    expect(last('SET_PROFILE').payload.profileId).toBe('dataset');
    deliver('PROFILE_CHANGED', { profileId: 'dataset', profileVersion: '1', profileEpoch: 1, columns: [status, prompt] }, last('SET_PROFILE'));
    const ordinaryPage = (start = 0) => {
      const rows = datasetPage(start);
      rows.rows = rows.rows.map(row => ({ ...row, dataset: summarizeDatasetRecord({ score: 12, group: 'ordinary' }) }));
      return rows;
    };
    deliver('ROWS', ordinaryPage(), last('GET_ROWS'));
    expect(renderedWorkspaceSurfaceProps!.datasetTable?.enabled).toBe(true);
    expect(overview().expanded).toBe(false);
    expect(overview().summary).toBeUndefined();
    const headerDistributions = overview().distributions;
    expect(headerDistributions).toHaveLength(2);
    expect(props(RecordTable).datasetColumns?.distributions).toBe(headerDistributions);
    const reads = rowRequests().length;
    overview().onToggle(true); commit();
    expect(rowRequests()).toHaveLength(reads);
    expect(overview().distributions).toBe(headerDistributions);
    expect(last('SET_WATERFALL_PREFERENCE').payload).toEqual({ version: 1, expanded: true });
    expect(overview().summary).toBeUndefined();
    expect(overview().columnCoverage).toMatchObject({ requestedRecords: 20, sampledRecords: 20, sampledColumns: 2 });
    expect(overview().distributions?.find(column => column.columnId === status.id)?.numeric?.count).toBe(4);
    expect(overview().distributions?.find(column => column.columnId === prompt.id)?.textLength?.count).toBe(20);
    expect(props(RecordTable).datasetColumns?.distributions).toBe(overview().distributions);
    expect(props(RecordTable).datasetColumns?.onSelectCategory).toBe(overview().onSelectCategory);
    expect(build).not.toHaveBeenCalled();
    deliver('WATERFALL_PREFERENCE', { preference: { version: 1, expanded: true }, revision: 1, persistence: 'saved' }, last('SET_WATERFALL_PREFERENCE'));
    const retired = overview();
    props(RecordPager).onNext(); commit();
    deliver('ROWS', ordinaryPage(20), last('GET_ROWS'));
    expect(overview().expanded).toBe(true);
    expect(overview().columnCoverage?.sampledRecords).toBe(20);
    const currentReads = rowRequests().length;
    retired.onToggle(false); retired.onSelectCategory(status.path!, 'Ready'); commit();
    expect(overview().expanded).toBe(true);
    expect(rowRequests()).toHaveLength(currentReads);
    expect(sent.filter(request => request.type === 'SET_WATERFALL_PREFERENCE')).toHaveLength(1);
    overview().onToggle(false); commit();
    expect(overview().distributions).toHaveLength(2);
    expect(overview().summary).toBeUndefined();
    expect(props(RecordTable).datasetColumns?.distributions).toBe(overview().distributions);
    expect(rowRequests()).toHaveLength(currentReads);
  });

  it('keeps the accepted Dataset page available while indexing continues without another read', () => {
    commit(); deliver('OPENED', { ...summary, indexingComplete: false }, last('READY'));
    const initial = last('GET_ROWS'); enable();
    deliver('ROWS', { ...page([status, prompt]), projection: initial.payload.projection! }, initial);
    const refresh = last('GET_ROWS');
    expect(refresh.payload.projection).toEqual({ conversation: true, dataset: true });
    deliver('ROWS', datasetPage(), refresh);
    const current = renderedWorkspaceSurfaceProps!.state;
    expect(current).toMatchObject({ phase: 'loading', acceptedRowsRevision: 1,
      acceptedRowsIdentity: { documentId: 'doc', generation: 'g1', profileId: 'dataset' } });
    expect(current.pending.rows).toBeUndefined();
    expect(current.page!.projection).toEqual({ conversation: true, dataset: true });
    expect(overview().summary).toBeUndefined();
    overview().onToggle(true); commit();
    expect(overview().expanded).toBe(true);
    expect(overview().summary?.scope).toBe('visible-page');
    expect(rowRequests()).toHaveLength(2);
  });

  it('shares column analysis across disclosure, keeps semantic details lazy and skips hidden Dataset pages', () => {
    const analyze = vi.spyOn(datasetColumnAnalysis, 'analyzeDatasetColumns');
    const summarize = vi.spyOn(datasetTablePresentation, 'datasetTableSummary');
    bootDataset();
    expect(analyze).toHaveBeenCalledTimes(2); // bootDataset accepts two distinct pages.
    expect(analyze.mock.calls.map(([rows]) => rows[0]?.ref.ordinal)).toEqual(['0', '20']);
    expect(summarize).not.toHaveBeenCalled();
    const distributions = overview().distributions;
    expect(props(RecordTable).datasetColumns?.distributions).toBe(distributions);
    overview().onToggle(true); commit();
    expect(analyze).toHaveBeenCalledTimes(2);
    expect(summarize).toHaveBeenCalled();
    expect(overview().distributions).toBe(distributions);
    const old = overview();
    const reads = rowRequests().length;
    const calls = analyze.mock.calls.length;
    Object.assign(document, { hidden: true });
    for (const listener of documentListeners.get('visibilitychange') ?? []) listener(new Event('visibilitychange'));
    commit();
    const sentBefore = sent.length;
    old.onSelectCategory(status.path!, 'Ready'); old.onToggle(false); old.onOpenInsights(); commit();
    expect(sent).toHaveLength(sentBefore);
    deliverBroadcast('INDEX_PROGRESS', { ...summary, profileId: 'dataset', profileVersion: '1', profileEpoch: 0 });
    expect(analyze).toHaveBeenCalledTimes(calls);
    expect(rowRequests()).toHaveLength(reads);
    Object.assign(document, { hidden: false });
    for (const listener of documentListeners.get('visibilitychange') ?? []) listener(new Event('visibilitychange'));
    commit();
    expect(overview().expanded).toBe(true);
    overview().onToggle(false); commit();
    const collapsedCalls = analyze.mock.calls.length;
    const collapsedSummaries = summarize.mock.calls.length;
    deliverBroadcast('INDEX_PROGRESS', { ...summary, profileId: 'dataset', profileVersion: '1', profileEpoch: 0 });
    expect(analyze).toHaveBeenCalledTimes(collapsedCalls);
    expect(summarize).toHaveBeenCalledTimes(collapsedSummaries);
    expect(overview().distributions).toBeDefined();
    expect(props(RecordTable).datasetColumns?.distributions).toBe(overview().distributions);
    expect(overview().summary).toBeUndefined();
    expect(rowRequests()).toHaveLength(reads);
  });

  it.each([1, '1', true, 'Ready'] as const)('filters exact collapsed header category %s once and retires it when a page read starts', value => {
    bootDataset();
    expect(overview().expanded).toBe(false);
    const header = props(RecordTable).datasetColumns!;
    expect(header.distributions?.find(column => column.columnId === status.id)?.categories
      .some(category => category.exact && category.value === value)).toBe(true);
    const reads = rowRequests().length;
    header.onSelectCategory(status.path!, value); commit();
    expect(rowRequests()).toHaveLength(reads + 1);
    expect(last('GET_ROWS').payload.predicate).toEqual({ op: 'compare', path: status.path, cmp: 'eq', value });
    expect(props(RecordTable).datasetColumns).toBeUndefined();
    header.onSelectCategory(status.path!, value); commit();
    expect(rowRequests()).toHaveLength(reads + 1);
  });

  it('retires expanded category actions before a collapse commits and never revives them on the same page', () => {
    bootDataset(); overview().onToggle(true); commit();
    const retired = overview(); const before = renderedWorkspaceSurfaceProps!.state;
    const reads = rowRequests().length;
    retired.onToggle(false);
    retired.onSelectCategory(status.path!, 'Ready');
    expect(rowRequests()).toHaveLength(reads);
    commit();
    expect(overview().expanded).toBe(false);
    expect(renderedWorkspaceSurfaceProps!.state.filters).toEqual(before.filters);
    overview().onToggle(true); commit();
    const current = overview();
    expect(current.expanded).toBe(true);
    expect(renderedWorkspaceSurfaceProps!.state.acceptedRowsRevision).toBe(before.acceptedRowsRevision);
    const writes = sent.filter(request => request.type === 'SET_WATERFALL_PREFERENCE').length;
    retired.onSelectCategory(status.path!, '1'); retired.onToggle(false); retired.onOpenInsights(); commit();
    expect(rowRequests()).toHaveLength(reads);
    expect(sent.filter(request => request.type === 'SET_WATERFALL_PREFERENCE')).toHaveLength(writes);
    expect(renderedWorkspaceSurfaceProps!.state.activeTab).toBe('table');
    expect(overview().expanded).toBe(true);
    current.onSelectCategory(status.path!, '1'); commit();
    expect(rowRequests()).toHaveLength(reads + 1);
    expect(last('GET_ROWS').payload.predicate).toEqual({ op: 'compare', path: status.path, cmp: 'eq', value: '1' });
  });

  it('keeps hidden Dataset callbacks retired after the same accepted page becomes visible again', () => {
    bootDataset(); overview().onToggle(true); commit();
    const retired = overview(); const revision = renderedWorkspaceSurfaceProps!.state.acceptedRowsRevision;
    for (const hidden of [true, false]) {
      Object.assign(document, { hidden });
      for (const listener of documentListeners.get('visibilitychange') ?? []) listener(new Event('visibilitychange'));
      commit();
    }
    expect(renderedWorkspaceSurfaceProps!.state.acceptedRowsRevision).toBe(revision);
    const current = overview(); const reads = rowRequests().length;
    retired.onSelectCategory(status.path!, 'Ready'); retired.onToggle(false); retired.onOpenInsights(); commit();
    expect(rowRequests()).toHaveLength(reads);
    expect(overview().expanded).toBe(true);
    expect(renderedWorkspaceSurfaceProps!.state.activeTab).toBe('table');
    current.onSelectCategory(status.path!, true); commit();
    expect(rowRequests()).toHaveLength(reads + 1);
    expect(last('GET_ROWS').payload.predicate).toEqual({ op: 'compare', path: status.path, cmp: 'eq', value: true });
  });

  it('does not revive expanded Dataset actions after a pending page is cancelled without replacing accepted rows', () => {
    bootDataset(); overview().onToggle(true); commit();
    const retired = overview(); const before = renderedWorkspaceSurfaceProps!.state;
    const reads = rowRequests().length;
    props(RecordPager).onNext(); commit();
    const running = last('GET_ROWS');
    expect(componentCount(tree, DatasetColumnOverview)).toBe(0);
    props(TopQueryStudio).onCancel(); commit();
    expect(last('CANCEL').payload.targetRequestId).toBe(running.requestId);
    expect(renderedWorkspaceSurfaceProps!.state.acceptedRowsRevision).toBe(before.acceptedRowsRevision);
    expect(renderedWorkspaceSurfaceProps!.state.rows).toBe(before.rows);
    const current = overview();
    retired.onSelectCategory(status.path!, 'Ready'); retired.onToggle(false); retired.onOpenInsights(); commit();
    expect(rowRequests()).toHaveLength(reads + 1);
    expect(overview().expanded).toBe(true);
    expect(renderedWorkspaceSurfaceProps!.state.activeTab).toBe('table');
    current.onSelectCategory(status.path!, 1); commit();
    expect(rowRequests()).toHaveLength(reads + 2);
    expect(last('GET_ROWS').payload.predicate).toEqual({ op: 'compare', path: status.path, cmp: 'eq', value: 1 });
  });

  it('retires an action synchronously when pending admission rejects it before a cancellation commit', () => {
    bootDataset(); overview().onToggle(true); commit();
    const retired = overview(); const reads = rowRequests().length;
    props(RecordPager).onNext();
    const running = last('GET_ROWS');
    retired.onSelectCategory(status.path!, 'Ready');
    expect(rowRequests()).toHaveLength(reads + 1);
    props(TopQueryStudio).onCancel();
    retired.onSelectCategory(status.path!, '1');
    expect(rowRequests()).toHaveLength(reads + 1);
    commit();
    expect(last('CANCEL').payload.targetRequestId).toBe(running.requestId);
    const current = overview();
    retired.onSelectCategory(status.path!, true);
    current.onSelectCategory(status.path!, 'Ready'); commit();
    expect(rowRequests()).toHaveLength(reads + 2);
    expect(last('GET_ROWS').payload.predicate).toEqual({ op: 'compare', path: status.path, cmp: 'eq', value: 'Ready' });
  });

  it('retires Dataset actions when start and cancel are batched without an intervening render or stale action', () => {
    bootDataset(); overview().onToggle(true); commit();
    const retired = overview(); const before = renderedWorkspaceSurfaceProps!.state;
    const reads = rowRequests().length;
    props(RecordPager).onNext();
    const running = last('GET_ROWS');
    props(TopQueryStudio).onCancel();
    const sentBefore = sent.length;
    retired.onSelectCategory(status.path!, 'Ready'); retired.onToggle(false); retired.onOpenInsights();
    expect(sent).toHaveLength(sentBefore);
    commit();
    expect(cancels(running.requestId)).toBe(true);
    expect(renderedWorkspaceSurfaceProps!.state.acceptedRowsRevision).toBe(before.acceptedRowsRevision);
    expect(renderedWorkspaceSurfaceProps!.state.rows).toBe(before.rows);
    expect(renderedWorkspaceSurfaceProps!.state.filters).toEqual(before.filters);
    expect(renderedWorkspaceSurfaceProps!.state.activeTab).toBe('table');
    expect(overview().expanded).toBe(true);
    const current = overview();
    retired.onSelectCategory(status.path!, 1);
    current.onSelectCategory(status.path!, true); commit();
    expect(rowRequests()).toHaveLength(reads + 2);
    expect(last('GET_ROWS').payload.predicate).toEqual({ op: 'compare', path: status.path, cmp: 'eq', value: true });
  });

  it('retains accepted identity and current actions after an unrelated recoverable schema error', () => {
    bootDataset(); const before = renderedWorkspaceSurfaceProps!.state;
    const requests = rowRequests().length; const currentOverview = overview();
    deliver('ERROR', { code: 'REQUEST_FAILED', message: 'Synthetic schema failure', recoverable: true }, last('GET_SCHEMA'));
    const current = renderedWorkspaceSurfaceProps!.state;
    expect(current.phase).toBe('degraded');
    expect(current.acceptedRowsIdentity).toBe(before.acceptedRowsIdentity);
    expect(current.acceptedRowsRevision).toBe(before.acceptedRowsRevision);
    expect(current.pending.rows).toBeUndefined();
    expect(current.page!.projection).toEqual({ conversation: true, dataset: true });
    currentOverview.onToggle(true); commit();
    expect(overview().expanded).toBe(true);
    expect(rowRequests()).toHaveLength(requests);
    overview().onSelectCategory(status.path!, 'Ready'); commit();
    expect(rowRequests()).toHaveLength(requests + 1);
    expect(last('GET_ROWS').payload).toMatchObject({ projection: { conversation: true, dataset: true },
      predicate: { op: 'compare', path: status.path, cmp: 'eq', value: 'Ready' } });
    expect(componentCount(tree, DatasetColumnOverview)).toBe(0);
    currentOverview.onOpenInsights(); currentOverview.onToggle(true); commit();
    expect(renderedWorkspaceSurfaceProps!.state.activeTab).toBe('table');
    expect(rowRequests()).toHaveLength(requests + 1);
  });

  it.each(['broadcast', 'explicit'] as const)('retires Dataset Conversation atomically for a %s profile change', delivery => {
    bootDataset(); overview().onToggle(true); commit();
    const oldOverview = overview(); const oldControls = renderedWorkspaceSurfaceProps!.datasetTable!;
    oldControls.onDisplayModeChange('conversation'); commit();
    const before = renderedWorkspaceSurfaceProps!.state;
    const requests = rowRequests().length; const oldRowsRequest = last('GET_ROWS');
    const change = { profileId: 'codex-rollout', profileEpoch: 1, columns: [status, prompt] };
    if (delivery === 'broadcast') deliverBroadcast('PROFILE_CHANGED', change, false);
    else {
      props('select' as unknown as ComponentType<{ onChange: (event: { target: { value: string } }) => void }>)
        .onChange({ target: { value: 'codex-rollout' } }); commit();
      expect(renderedWorkspaceSurfaceProps!.state.pending.profile).toBeDefined();
      deliver('PROFILE_CHANGED', change, last('SET_PROFILE'), 'g1', false);
    }
    const refresh = last('GET_ROWS');
    expect(rowRequests()).toHaveLength(requests + 1);
    expect(refresh.payload.projection).toEqual({ conversation: false, dataset: false });
    oldOverview.onSelectCategory(status.path!, 'Ready'); oldOverview.onOpenInsights();
    oldControls.onDisplayModeChange('conversation'); oldControls.onEnabledChange(true); commit();
    expect(renderedWorkspaceSurfaceProps!.state.displayMode).toBe('table');
    expect(elementByClassName('dataset-table-controls')).toBeUndefined();
    expect(componentCount(tree, DatasetColumnOverview)).toBe(0);
    deliver('ROWS', datasetPage(), oldRowsRequest);
    expect(renderedWorkspaceSurfaceProps!.state.acceptedRowsRevision).toBe(before.acceptedRowsRevision);
    deliver('ROWS', { ...page([status, prompt], 20), projection: refresh.payload.projection! }, refresh);
    expect(renderedWorkspaceSurfaceProps!.state).toMatchObject({ displayMode: 'table', activeTab: 'table',
      acceptedRowsRevision: before.acceptedRowsRevision + 1,
      acceptedRowsIdentity: { documentId: 'doc', generation: 'g1', profileId: 'codex-rollout', profileEpoch: 1 } });
    expect(props(RecordTable).displayMode).toBe('table');
    expect(rowRequests()).toHaveLength(requests + 1);
    oldOverview.onToggle(true); oldControls.onEnabledChange(true); commit();
    expect(rowRequests()).toHaveLength(requests + 1);
    expect(componentCount(tree, DatasetColumnOverview)).toBe(0);
  });

  it('resets Dataset Conversation before a replacement reader/document issues its first query', () => {
    bootDataset(); const oldOverview = overview(); const oldControls = renderedWorkspaceSurfaceProps!.datasetTable!;
    oldControls.onDisplayModeChange('conversation'); commit();
    const requests = rowRequests().length;
    appProps = { readerRuntime: { ...nativeAppRuntime(), startupId: 'replacement-reader',
      session: { documentId: 'replacement-document', generation: 'g2' } } };
    commit();
    expect(renderedWorkspaceSurfaceProps!.state.displayMode).toBe('table');
    expect(renderedWorkspaceSurfaceProps!.datasetTable?.enabled).toBe(false);
    const nextSummary = { ...summary, snapshot: { ...summary.snapshot, documentId: 'replacement-document', generation: 'g2' } };
    browser.dispatchEvent(new MessageEvent('message', { data: { protocolVersion: PROTOCOL_VERSION, type: 'OPENED',
      documentId: 'replacement-document', generation: 'g2', delivery: 'reply', requestId: last('READY').requestId, payload: nextSummary } }));
    const refresh = last('GET_ROWS');
    expect(refresh.payload.projection).toEqual({ conversation: false, dataset: false });
    oldControls.onEnabledChange(true); oldControls.onDisplayModeChange('conversation');
    oldOverview.onToggle(true); oldOverview.onOpenInsights(); commit();
    expect(renderedWorkspaceSurfaceProps!.state).toMatchObject({ displayMode: 'table', activeTab: 'table' });
    expect(renderedWorkspaceSurfaceProps!.datasetTable?.enabled).toBe(false);
    expect(componentCount(tree, DatasetColumnOverview)).toBe(0);
    expect(rowRequests()).toHaveLength(requests + 1);
    const nextPage = { ...page([status, prompt]), projection: refresh.payload.projection! };
    nextPage.rows = nextPage.rows.map(row => ({ ...row, ref: { ...row.ref, generation: 'g2' } }));
    browser.dispatchEvent(new MessageEvent('message', { data: { protocolVersion: PROTOCOL_VERSION, type: 'ROWS',
      documentId: 'replacement-document', generation: 'g2', delivery: 'reply', requestId: refresh.requestId, payload: nextPage } }));
    commit();
    expect(renderedWorkspaceSurfaceProps!.state.acceptedRowsIdentity).toMatchObject({
      documentId: 'replacement-document', generation: 'g2', profileId: 'generic' });
    expect(rowRequests()).toHaveLength(requests + 1);
  });

  it('does not revive retired Dataset controls after a Generic profile round trip', () => {
    bootDataset(); const retired = renderedWorkspaceSurfaceProps!.datasetTable!; const oldOverview = overview();
    const requests = rowRequests().length;
    for (const [profileId, profileEpoch] of [['codex-rollout', 1], ['generic', 2]] as const) {
      deliverBroadcast('PROFILE_CHANGED', { profileId, profileEpoch, columns: [status, prompt] });
      const request = last('GET_ROWS');
      expect(request.payload.projection).toEqual({ conversation: false, dataset: false });
      deliver('ROWS', { ...page([status, prompt], 20), projection: request.payload.projection! }, request);
    }
    retired.onEnabledChange(true); retired.onDisplayModeChange('conversation'); oldOverview.onOpenInsights(); commit();
    expect(renderedWorkspaceSurfaceProps!.datasetTable?.enabled).toBe(false);
    expect(renderedWorkspaceSurfaceProps!.state).toMatchObject({ displayMode: 'table', activeTab: 'table' });
    expect(rowRequests()).toHaveLength(requests + 2);
    enable();
    expect(rowRequests()).toHaveLength(requests + 3);
    expect(last('GET_ROWS').payload.projection).toEqual({ conversation: true, dataset: true });
    deliver('ROWS', datasetPage(), last('GET_ROWS'));
    retired.onDisplayModeChange('conversation'); oldOverview.onToggle(true); commit();
    expect(renderedWorkspaceSurfaceProps!.state.displayMode).toBe('table');
    expect(overview().expanded).toBe(false);
  });

  it('keeps Dataset and neutral Generic out of the Agent builder without changing the saved disclosure', () => {
    const build = vi.spyOn(waterfallModel, 'buildPageWaterfall');
    commit(); deliver('OPENED', summary, last('READY'));
    deliver('ROWS', datasetPage(), last('GET_ROWS'));
    deliverBroadcast('WATERFALL_PREFERENCE', { preference: { version: 1, expanded: true }, revision: 1, persistence: 'saved' });
    expect(build).not.toHaveBeenCalled();
    expect(renderedWorkspaceSurfaceProps?.waterfall?.view.model).toBeNull();
    enable();
    expect(renderedWorkspaceSurfaceProps?.waterfall?.view.model).toBeNull();
    expect(build).not.toHaveBeenCalled();
    expect(sent.filter(request => request.type === 'SET_WATERFALL_PREFERENCE')).toEqual([]);
    deliver('ROWS', datasetPage(), last('GET_ROWS'));
    expect(overview().expanded).toBe(true);
    enable();
    deliver('ROWS', page([status, prompt]), last('GET_ROWS'));
    expect(build).not.toHaveBeenCalled();
    expect(renderedWorkspaceSurfaceProps?.waterfall?.view.expanded).toBe(true);
  });

  it('keeps non-dataset profiles on their ordinary Table and waterfall policy', () => {
    const build = vi.spyOn(waterfallModel, 'buildPageWaterfall');
    commit(); deliver('OPENED', { ...summary, profileId: 'codex-rollout' }, last('READY'));
    deliver('ROWS', page([status]), last('GET_ROWS'));
    deliverBroadcast('WATERFALL_PREFERENCE', { preference: { version: 1, expanded: true }, revision: 1, persistence: 'saved' });
    expect(elementByClassName('dataset-table-controls')).toBeUndefined();
    expect(last('GET_ROWS').payload.projection).toEqual({ conversation: false, dataset: false });
    expect(build).toHaveBeenCalled();
    expect(componentCount(tree, DatasetColumnOverview)).toBe(0);
  });

  it('applies typed exact categories once and rejects estimates and callbacks retired by a replacement page', () => {
    bootDataset(); overview().onToggle(true); commit();
    const old = overview(); const requests = rowRequests().length;
    old.onSelectCategory(prompt.path!, '$.prompt 20');
    expect(rowRequests()).toHaveLength(requests);
    expect(old.distributions?.find(column => column.columnId === status.id)?.categories)
      .toEqual(expect.arrayContaining([expect.objectContaining({ value: '1', exact: true, path: status.path })]));
    old.onSelectCategory(status.path!, '1');
    const filterRequest = last('GET_ROWS');
    expect(filterRequest.payload.predicate).toEqual({ op: 'compare', path: status.path, cmp: 'eq', value: '1' });
    old.onSelectCategory(status.path!, 1);
    expect(rowRequests()).toHaveLength(requests + 1);
    commit(); expect(componentCount(tree, DatasetColumnOverview)).toBe(0);
    expect(renderedWorkspaceSurfaceProps?.state.filters).toEqual([{ columnId: status.id, source: 'record', path: status.path, operator: 'eq', value: '1' }]);
    deliver('ROWS', datasetPage(20), filterRequest);
    expect(overview().expanded).toBe(true);
    old.onSelectCategory(status.path!, true); old.onOpenInsights(); old.onToggle(false); commit();
    expect(rowRequests()).toHaveLength(requests + 1);
    expect(renderedWorkspaceSurfaceProps?.state.activeTab).toBe('table');
    expect(overview().expanded).toBe(true);
  });

  it('shares physical selection through Conversation and routes issue inspection to existing Insights', () => {
    bootDataset();
    const selected = props(RecordTable).rows[5]!.ref;
    props(RecordTable).onSelect(selected); commit();
    const requests = rowRequests().length;
    buttonWithin(elementByClassName('dataset-table-controls'), 'Conversation')!.props.onClick!(); commit();
    expect(props(RecordTable)).toMatchObject({ displayMode: 'conversation', selectedRef: selected });
    buttonWithin(elementByClassName('dataset-table-controls'), 'Table')!.props.onClick!(); commit();
    expect(props(RecordTable)).toMatchObject({ displayMode: 'table', selectedRef: selected });
    expect(rowRequests()).toHaveLength(requests);
    overview().onOpenInsights(); commit();
    expect(renderedWorkspaceSurfaceProps?.state.activeTab).toBe('insights');
    expect(renderedWorkspaceSurfaceProps?.state.filters).toEqual([]);
    expect(rowRequests()).toHaveLength(requests);
  });

  it('retires observations across profile refresh and requests both scenes for the replacement owner', () => {
    bootDataset(); const old = overview();
    deliverBroadcast('PROFILE_CHANGED', { profileId: 'dataset', profileVersion: '1', profileEpoch: 1, columns: [status, prompt] });
    expect(last('GET_ROWS').payload.projection).toEqual({ conversation: true, dataset: true });
    expect(componentCount(tree, DatasetColumnOverview)).toBe(0);
    const requests = rowRequests().length;
    old.onOpenInsights(); old.onToggle(true); commit();
    expect(renderedWorkspaceSurfaceProps?.state.activeTab).toBe('table');
    expect(rowRequests()).toHaveLength(requests);
    deliver('ROWS', datasetPage(20), last('GET_ROWS'));
    expect(overview().expanded).toBe(false);
    deliverBroadcast('SOURCE_INVALIDATED', { reason: 'append' });
    expect(componentCount(tree, DatasetColumnOverview)).toBe(0);
  });

  it('keeps failed projection refresh bounded and retries through the same rows owner', () => {
    commit(); deliver('OPENED', summary, last('READY'));
    const initial = last('GET_ROWS'); deliver('ROWS', { ...page([status]), projection: initial.payload.projection! }, initial);
    enable(); const failed = last('GET_ROWS');
    deliver('ERROR', { code: 'REQUEST_FAILED', message: 'Synthetic dataset projection failure', recoverable: true }, failed);
    const requests = rowRequests().length; commit(); commit();
    expect(rowRequests()).toHaveLength(requests);
    expect(componentCount(tree, DatasetColumnOverview)).toBe(0);
    buttonWithin(elementByClassName('dataset-table-status'), 'Retry dataset projections')!.props.onClick!(); commit();
    expect(last('GET_ROWS').requestId).not.toBe(failed.requestId);
    expect(last('GET_ROWS').payload.projection).toEqual({ conversation: true, dataset: true });
    deliver('ROWS', datasetPage(), last('GET_ROWS'));
    expect(overview().expanded).toBe(false);
  });
});

it('switches Text to Query DSL, exposes invalid literals, and runs the corrected draft', () => {
  const owner = { startupId: 'query-startup', documentId: 'doc', generation: 'g1', epoch: 1 };
  const onRun = vi.fn();
  const onDraftChanged = vi.fn();
  const noop = () => {};
  const studio: React.ComponentProps<typeof TopQueryStudio> = {
    placement: 'docked', open: true, pinned: true, size: { width: 640, height: 430 }, maximized: false,
    queryMode: 'text', draftOwner: owner, history: [], pending: false, disabled: false,
    queryControls: {
      query: '', searchDisabled: false, sortDirection: 'asc', descendingDisabled: false,
      descendingDisabledReason: '', onSortDirectionChange: noop, onSearchSubmit: noop,
      onSearchChange: noop, onSearchClear: noop, filterActive: false, filterableColumns: [],
      filterColumnId: '', filterOperator: 'contains', filterOperators: [], filterValue: '', filterCaseSensitive: false,
      onFilterColumnChange: noop, onFilterOperatorChange: noop, onFilterValueChange: noop,
      onFilterCaseSensitiveChange: noop, onFilterSubmit: noop, onFilterClear: noop,
    },
    onToggle: noop, onTogglePin: noop, onSizeChange: noop, onToggleMaximize: noop, onClose: noop,
    onCancel: noop, onHistorySelect: noop, onDraftChanged, onRun,
  };
  const render = () => commit(() => TopQueryStudio(studio));
  const editTextLiteral = (value: string) => {
    const input = elementByClassName('query-studio-slot') as ReactElement<React.InputHTMLAttributes<HTMLInputElement>>;
    expect(input.props['aria-label']).toBe('text literal value');
    input.props.onChange?.({ target: { value } } as React.ChangeEvent<HTMLInputElement>);
    render();
  };

  render();
  expect(buttonWithin(tree, 'Text')?.props).toMatchObject({ 'aria-pressed': true });
  buttonWithin(tree, 'Query DSL')!.props.onClick!(); render();
  expect(buttonWithin(tree, 'Query DSL')?.props).toMatchObject({ 'aria-pressed': true });
  expect(elementByClassName('query-studio-editor')).toBeDefined();
  expect(buttonWithin(tree, 'SQL')?.props).toMatchObject({ disabled: true });
  expect(onRun).not.toHaveBeenCalled();

  editTextLiteral('');
  expect(props(RunQueryAction).disabled).toBe(true);
  expect(elementByClassName('query-studio-validation')?.props).toMatchObject({ role: 'alert' });
  props(RunQueryAction).onRun();
  expect(onRun).not.toHaveBeenCalled();

  editTextLiteral('recovered "draft"');
  expect(elementByClassName('query-studio-validation')).toBeUndefined();
  expect(props(RunQueryAction).disabled).toBe(false);
  props(RunQueryAction).onRun();
  expect(onRun).toHaveBeenCalledExactlyOnceWith('text("recovered \\"draft\\"")\nand $.role == "assistant"', 'template', owner);
  expect(onDraftChanged).toHaveBeenCalledTimes(3);
});

it('keeps history staged through suspension and resets it on an applied query or owner change', () => {
  const owner = { startupId: 'query-startup', documentId: 'doc', generation: 'g1', epoch: 1 };
  const entry = { id: 'history-1', label: 'Saved query', query: 'saved draft', queryMode: 'text' as const, filters: [] };
  const onDraftChanged = vi.fn();
  const onHistoryDraftSelect = vi.fn();
  const onRun = vi.fn();
  const onSearchSubmit = vi.fn();
  const noop = () => {};
  let studio: React.ComponentProps<typeof TopQueryStudio> = {
    placement: 'docked', open: true, pinned: true, size: { width: 640, height: 430 }, maximized: false,
    draftOwner: owner, history: [entry], pending: false, disabled: false,
    queryControls: {
      query: 'initial applied query', searchDisabled: false, sortDirection: 'asc', descendingDisabled: false,
      descendingDisabledReason: '', onSortDirectionChange: noop, onSearchSubmit,
      onSearchChange: noop, onSearchClear: noop, filterActive: false, filterableColumns: [],
      filterColumnId: '', filterOperator: 'contains', filterOperators: [], filterValue: '', filterCaseSensitive: false,
      onFilterColumnChange: noop, onFilterOperatorChange: noop, onFilterValueChange: noop,
      onFilterCaseSensitiveChange: noop, onFilterSubmit: noop, onFilterClear: noop,
    },
    onToggle: noop, onTogglePin: noop, onSizeChange: noop, onToggleMaximize: noop, onClose: noop, onCancel: noop,
    onHistorySelect: noop, onHistoryDraftSelect, onDraftChanged, onRun,
  };
  const render = () => commit(() => TopQueryStudio(studio));
  const historyButton = () => buttonWithin(tree, entry.label)!;
  const selectHistory = () => { historyButton().props.onClick!(); render(); };
  const searchInput = () => {
    const editor = elementByClassName('query-studio-text-input');
    if (!React.isValidElement<{ children: ReactNode }>(editor)) throw new Error('Query Studio text editor missing');
    return React.Children.toArray(editor.props.children)
      .find(node => React.isValidElement(node) && node.type === 'input');
  };

  render();
  selectHistory();
  expect(onHistoryDraftSelect).toHaveBeenCalledExactlyOnceWith(entry, owner);
  studio = { ...studio, suspended: true };
  render();
  studio = { ...studio, suspended: false, draftOwner: { ...owner } };
  render();
  expect(historyButton().props).toMatchObject({ 'aria-pressed': true });
  expect(searchInput()).toHaveProperty('props.value', entry.query);
  expect(onDraftChanged).not.toHaveBeenCalled();

  studio = { ...studio, queryControls: { ...studio.queryControls, query: 'new applied query' } };
  render();
  expect(historyButton().props).toMatchObject({ 'aria-pressed': false });
  expect(searchInput()).toHaveProperty('props.value', 'new applied query');
  expect(onDraftChanged).toHaveBeenCalledOnce();

  selectHistory();
  expect(historyButton().props).toMatchObject({ 'aria-pressed': true });
  studio = { ...studio, draftOwner: { ...owner, epoch: 2 } };
  render();
  expect(historyButton().props).toMatchObject({ 'aria-pressed': false });
  expect(searchInput()).toHaveProperty('props.value', 'new applied query');
  expect(onDraftChanged).toHaveBeenCalledOnce();
  expect(onRun).not.toHaveBeenCalled();
  expect(onSearchSubmit).not.toHaveBeenCalled();
});

describe('App column presentation and projection boundary', () => {
  const nativeActivation = { version: 1, viewId: 'ad640cbd-7fd7-4d68-83d7-c434572eb771', revision: 1 } as const;
  const activateNative = (revision: number, viewId: string = nativeActivation.viewId) => {
    browser.dispatchEvent(new MessageEvent('message', { data: { protocolVersion: PROTOCOL_VERSION,
      direction: 'host-to-webview', delivery: 'broadcast', type: 'OPEN_NATIVE_DOCUMENT', documentId: 'doc', generation: 'g1',
      epoch: undefined, requestId: '', payload: { ...nativeActivation, viewId, revision } } }));
    commit();
  };

  it('reveals the native reader on reselection and ignores delayed attachment receipts', () => {
    document.body.dataset.nativeDocumentActivation = JSON.stringify(nativeActivation);
    document.body.dataset.studioReaderGeneration = 'a'.repeat(32);
    boot();
    const attached: StudioReaderAttached = { type: 'STUDIO_READER_ATTACHED', protocolVersion: 1,
      generation: document.body.dataset.studioReaderGeneration, attachmentId: '00000000-0000-4000-8000-000000000126',
      navigationRevision: 1, source: { documentId: 'doc', generation: 'g1', uri: summary.snapshot.uri, pageSize: 20 } };
    const send = (data: unknown) => { browser.dispatchEvent(new MessageEvent('message', { data })); commit(); };
    const nativeReader = () => elementByClassName('app-shell')!.props;
    const retired = { type: 'STUDIO_READER_RETIRED', protocolVersion: 1, generation: attached.generation,
      attachmentId: attached.attachmentId, navigationRevision: attached.navigationRevision, reason: 'unavailable' };

    send(attached);
    expect(nativeReader()).toMatchObject({ hidden: true, inert: true });
    activateNative(1);
    activateNative(2, 'bd640cbd-7fd7-4d68-83d7-c434572eb772');
    expect(nativeReader()).toMatchObject({ hidden: true, inert: true });

    activateNative(2);
    expect(nativeReader()).toMatchObject({ hidden: false, inert: false });
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'none', workspace: { active: 'document' } });
    send(attached);
    expect(nativeReader()).toMatchObject({ hidden: false, inert: false });

    const inFlight = { attachmentId: '00000000-0000-4000-8000-000000000127', navigationRevision: 2 };
    send({ ...retired, ...inFlight });
    send({ ...attached, ...inFlight });
    expect(nativeReader()).toMatchObject({ hidden: false, inert: false });

    send({ ...attached, attachmentId: '00000000-0000-4000-8000-000000000128', navigationRevision: 3 });
    send(retired);
    activateNative(2);
    expect(nativeReader()).toMatchObject({ hidden: true, inert: true });
    const previousTools = props(StudioReader).tools!;
    expect(previousTools.isCurrent()).toBe(true);
    const replacement = { ...attached, attachmentId: '00000000-0000-4000-8000-000000000129', navigationRevision: 4 };
    browser.dispatchEvent(new MessageEvent('message', { data: replacement }));
    expect(previousTools.isCurrent()).toBe(false);
    commit();
    expect(props(StudioReader).attached).toEqual(replacement);
    activateNative(3);
    expect(nativeReader()).toMatchObject({ hidden: false, inert: false });
  });

  it.each(['reselection', 'retirement', 'authority change', 'failed replacement', 'failed attachment delivery', 'missed supersession'] as const)('clears the confirmed Sessions marker on native reader %s', exit => {
    Object.assign(document, { visibilityState: 'visible' });
    document.body.dataset.nativeDocumentActivation = JSON.stringify(nativeActivation);
    document.body.dataset.studioReaderGeneration = 'a'.repeat(32);
    boot();
    props(AppShell).workspace!.showSessions(); commit();
    const selected = { sourceId: 'source', generation: 'catalog-1', nativeId: 'session' };
    const source = { sourceId: selected.sourceId, generation: selected.generation, label: 'Codex', provider: 'codex',
      count: 1, status: 'cached', hasMore: false,
      reference: { providerId: 'codex', sourceId: selected.sourceId, nativeId: '@source', referenceKind: 'source' } } as const;
    const row = { ...selected, providerId: source.provider, label: 'Synthetic session', kind: 'session', hasChildren: false } as const;
    const list = catalogRequests().at(-1)!;
    if (list?.type !== 'SESSIONS_REQUEST') throw new Error('Expected a Sessions catalog request');
    deliver('SESSIONS_RESULT', { version: 1, type: 'page', revision: list.payload.revision, enabled: true, sources: [source], rows: [row] }, list);
    sessionDrawer().onAction({ type: 'open', selected }); commit();
    const open = last('SESSIONS_REQUEST');
    expect(open.payload).toMatchObject({ type: 'open', selected });
    deliver('SESSIONS_RESULT', { version: 1, type: 'done', revision: open.payload.revision, outcome: 'shown' }, open);
    expect(sessionDrawer().currentSession).toBeUndefined();

    const address = { generation: 'a'.repeat(32), attachmentId: '00000000-0000-4000-8000-000000000126', navigationRevision: 2 };
    const identity = { documentId: 'attached', generation: 'source-1', epoch: 1 };
    const shown = { ...address, type: 'STUDIO_READER_SHOWN', protocolVersion: 1, source: identity, selected };
    const retired = { ...address, type: 'STUDIO_READER_RETIRED', protocolVersion: 1, reason: 'unavailable' };
    const send = (data: unknown) => { browser.dispatchEvent(new MessageEvent('message', { data })); commit(); };
    send({ ...address, type: 'STUDIO_READER_ATTACHED', protocolVersion: 1,
      source: { ...identity, uri: 'file:///synthetic-session.jsonl', pageSize: 20 } });
    send({ ...shown, navigationRevision: 1 });
    send({ ...shown, source: { ...identity, epoch: 2 } });
    expect(sessionDrawer().currentSession).toBeUndefined();
    send(shown);
    expect(sessionDrawer().currentSession).toEqual(selected);
    send({ ...retired, navigationRevision: 1 });
    expect(sessionDrawer().currentSession).toEqual(selected);
    if (exit !== 'missed supersession') send({ ...retired, reason: 'superseded' });
    expect(sessionDrawer().currentSession).toEqual(selected);
    const replacement = { ...address, attachmentId: '00000000-0000-4000-8000-000000000127', navigationRevision: 3 };
    const replacementAttached = { ...replacement, type: 'STUDIO_READER_ATTACHED', protocolVersion: 1,
      source: { ...identity, uri: 'file:///synthetic-session.jsonl', pageSize: 20 } };
    if (exit !== 'failed attachment delivery' && exit !== 'missed supersession') send(replacementAttached);
    expect(sessionDrawer().currentSession).toEqual(selected);
    if (exit !== 'reselection' && exit !== 'retirement') {
      send({ ...retired, ...replacement });
      expect(sessionDrawer().currentSession).toBeUndefined();
      if (exit === 'authority change') {
        deliverBroadcast('SESSIONS_CHANGED', { version: 1, reason: 'authority' });
        const refreshed = catalogRequests().at(-1)!;
        if (refreshed?.type !== 'SESSIONS_REQUEST') throw new Error('Expected a refreshed Sessions catalog request');
        deliver('SESSIONS_RESULT', { version: 1, type: 'page', revision: refreshed.payload.revision, enabled: true, sources: [source], rows: [row] }, refreshed);
      }
      send(replacementAttached);
      send({ ...shown, ...replacement });
      expect(elementByClassName('app-shell')!.props).toMatchObject({ hidden: false, inert: false });
      expect(sessionDrawer().currentSession).toBeUndefined();
      expect(sessionDrawer().rows).toEqual([row]);
      return;
    }
    const nextSelected = { ...selected, nativeId: 'next-session' };
    send({ ...shown, ...replacement, selected: nextSelected });
    send(retired);
    expect(sessionDrawer().currentSession).toEqual(nextSelected);

    if (exit === 'reselection') activateNative(2);
    else send({ ...retired, ...replacement });
    send({ ...shown, ...replacement, selected: nextSelected });
    expect(sessionDrawer().currentSession).toBeUndefined();
    expect(sessionDrawer().rows).toEqual([row]);
  });

  it.each(['sessions', 'empty', 'new-view', 'new-revision'] as const)('paints Document with the left pane closed for a fresh native open over restored %s tabs', restored => {
    const seed = { ...nativeActivation, revision: restored === 'new-revision' ? 2 : 1 };
    document.body.dataset.nativeDocumentActivation = JSON.stringify(seed);
    persisted = { studioActiveDrawer: 'sessions', studioLeftPaneWidth: 388,
      studioWorkspaceTabState: { version: 1, opened: restored === 'empty' ? [] : ['sessions'], pinned: [], active: restored === 'empty' ? null : 'sessions' },
      ...(restored === 'new-view' ? { studioNativeDocumentActivation: { ...nativeActivation, viewId: 'bd640cbd-7fd7-4d68-83d7-c434572eb772', revision: 9 } }
        : restored === 'new-revision' ? { studioNativeDocumentActivation: nativeActivation } : {}) };
    const firstPaints: unknown[] = [];
    observeShellRender = () => firstPaints.push({ active: props(AppShell).workspace?.active, drawer: props(AppShell).activeDrawer });
    commit();
    expect(firstPaints.length).toBeGreaterThan(0);
    expect(firstPaints).toEqual(firstPaints.map(() => ({ active: 'document', drawer: 'none' })));
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'none', initialLeftPaneWidth: 388,
      workspace: { active: 'document', routes: expect.arrayContaining(['document']) } });
    expect(persisted).toMatchObject({ studioActiveDrawer: 'none', studioNativeDocumentActivation: seed });
  });

  it('reopens Document and closes the left pane once for a newer native selection while preserving Query draft and pending work', () => {
    document.body.dataset.nativeDocumentActivation = JSON.stringify(nativeActivation);
    persisted = { studioActiveDrawer: 'sessions', studioLeftPaneWidth: 388 };
    boot();
    props(AppShell).workspace!.showSessions(); commit();
    props(AppShell).onOpenQuery(); commit();
    props(TopQueryStudio).queryControls.onSearchChange('keep native-open draft'); commit();
    props(TopQueryStudio).onRun(); commit();
    const pending = last('GET_ROWS');
    props(AppShell).workspace!.dispatchTab({ type: 'close', route: 'document', mode: 'current' }); commit();
    const before = sent.length;
    activateNative(2);
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'none', initialLeftPaneWidth: 388, workspace: { active: 'document' } });
    expect(cancels(pending.requestId)).toBe(false);
    expect(sent.slice(before).filter(message => message.type === 'GET_ROWS')).toHaveLength(0);
    expect(props(TopQueryStudio).queryControls.query).toBe('keep native-open draft');
    props(AppShell).workspace!.showSessions();
    props(AppShell).workspace!.activate('query'); commit();
    activateNative(2); activateNative(1); activateNative(9, 'bd640cbd-7fd7-4d68-83d7-c434572eb772');
    deliverBroadcast('OPENED', summary);
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'sessions', workspace: { active: 'query' } });
    expect(persisted?.studioNativeDocumentActivation).toEqual({ ...nativeActivation, revision: 2 });
    deliver('ROWS', page([status, prompt]), pending);
    expect(props(AppShell).workspace?.active).toBe('query');
    expect(cancels(pending.requestId)).toBe(false);
  });

  it('keeps Operations navigation scoped to its workspace across activation and tab close', () => {
    boot();
    props(AppShell).workspace!.showSessions(); commit();
    props(AppShell).onToggleDrawer('operations'); commit();
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'operations', workspace: { active: 'operations' } });
    props(AppShell).workspace!.activate('collections'); commit();
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'sessions', workspace: { active: 'collections' } });
    props(AppShell).workspace!.activate('operations'); commit();
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'operations', workspace: { active: 'operations' } });
    props(AppShell).workspace!.dispatchTab({ type: 'close', mode: 'current', route: 'operations' }); commit();
    expect(props(AppShell).workspace?.active).not.toBe('operations');
    expect(props(AppShell).activeDrawer).toBe('sessions');
  });

  it('restores the Operations navigation only when its workspace is active', () => {
    persisted = { studioWorkspaceRoute: 'collections', studioActiveDrawer: 'operations' };
    boot();
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'none', workspace: { active: 'collections' } });
    props(AppShell).workspace!.activate('operations'); commit();
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'operations', workspace: { active: 'operations' } });
    props(AppShell).onCloseDrawer(); commit();
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'none', workspace: { active: 'operations' } });
    for (const slot of hooks.slots) (slot as Effect | undefined)?.cleanup?.();
    hooks.slots = []; hooks.layoutEffects = []; hooks.effects = [];
    commit();
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'none', workspace: { active: 'operations' } });
    props(AppShell).onOpenOperationsConfiguration!(); commit();
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'operations', workspace: { active: 'operations' } });
  });

  it.each(['none', 'sessions'] as const)('restores the %s left preference on the same native seed reconstruction and READY redelivery', drawer => {
    document.body.dataset.nativeDocumentActivation = JSON.stringify(nativeActivation);
    persisted = { studioLeftPaneWidth: 388 };
    boot();
    if (drawer === 'sessions') { props(AppShell).workspace!.showSessions(); commit(); }
    props(AppShell).workspace!.activate('query'); commit();
    expect(persisted).toMatchObject({ studioActiveDrawer: drawer, studioNativeDocumentActivation: nativeActivation });
    for (const slot of hooks.slots) (slot as Effect | undefined)?.cleanup?.();
    hooks.slots = []; hooks.layoutEffects = []; hooks.effects = [];
    commit();
    expect(props(AppShell)).toMatchObject({ activeDrawer: drawer, initialLeftPaneWidth: 388, workspace: { active: 'query' } });
    deliver('OPENED', summary, last('READY'));
    activateNative(1);
    expect(props(AppShell)).toMatchObject({ activeDrawer: drawer, workspace: { active: 'query' } });
    expect(persisted).toMatchObject({ studioActiveDrawer: drawer, studioNativeDocumentActivation: nativeActivation });
  });

  it('gives explicit Sessions navigation precedence over a fresh native seed and can reopen after a newer native activation', () => {
    document.body.dataset.nativeDocumentActivation = JSON.stringify(nativeActivation);
    document.body.dataset.generation = summary.snapshot.generation;
    const navigation = { intentId: 'native-entry-session-intent', expiresAt: Date.now() + 5_000,
      documentId: summary.snapshot.documentId, generation: summary.snapshot.generation, presentation: { section: 'sessions', leftPaneWidth: 388,
        scope: { provider: 'codex', sourceId: 'source', sort: 'activity' } } } satisfies StudioNavigationBootstrap;
    document.body.dataset.sessionNavigation = JSON.stringify(navigation);
    boot();
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'sessions', initialLeftPaneWidth: 388, workspace: { active: 'document' } });
    activateNative(1);
    expect(props(AppShell).activeDrawer).toBe('sessions');
    activateNative(2);
    expect(props(AppShell).activeDrawer).toBe('none');
    deliverBroadcast('OPEN_EMBEDDED_SESSIONS', { version: 1 });
    expect(props(AppShell).activeDrawer).toBe('sessions');
    activateNative(2);
    expect(props(AppShell).activeDrawer).toBe('sessions');
  });

  it.each(['same', 'older', 'legacy'] as const)('preserves empty tabs across %s HTML reconstruction rather than inventing a new native open', mode => {
    if (mode !== 'legacy') document.body.dataset.nativeDocumentActivation = JSON.stringify(nativeActivation);
    persisted = { studioActiveDrawer: 'none', studioWorkspaceTabState: { version: 1, opened: [], pinned: [], active: null },
      ...(mode === 'legacy' ? {} : { studioNativeDocumentActivation: { ...nativeActivation, revision: mode === 'older' ? 2 : 1 } }) };
    commit();
    expect(props(AppShell).workspace).toMatchObject({ active: null, routes: [] });
    activateNative(1);
    expect(props(AppShell).workspace).toMatchObject({ active: null, routes: [] });
  });

  it.each(['profile', 'version', 'epoch'] as const)('refreshes a same-generation OPENED %s change once without accepting old projection replies', change => {
    document.body.dataset.waterfallPreference = JSON.stringify({ preference: { version: 1, expanded: true }, revision: 0, persistence: 'saved' });
    const initial = { ...summary, profileId: 'codex-rollout', profileVersion: '1', profileEpoch: 1 };
    commit(); deliver('OPENED', initial, last('READY'));
    deliver('ROWS', page([status, prompt]), last('GET_ROWS'));
    const first = renderedWorkspaceSurfaceProps!.waterfall!.view;
    expect(first.model?.scope).toMatchObject({ profileId: 'codex-rollout', profileVersion: '1', profileEpoch: 1, acceptedRowsRevision: 1 });
    props(RecordPager).onNext(); commit();
    const oldRequest = last('GET_ROWS');
    const before = rowRequests().length;
    const next = { ...initial, ...(change === 'profile' ? { profileId: 'claude-code-session' }
      : change === 'version' ? { profileVersion: '2' } : { profileEpoch: 2 }) };
    deliverBroadcast('OPENED', next, false);
    const refresh = last('GET_ROWS');
    deliverBroadcast('OPENED', next, false);
    deliver('ROWS', page([status, prompt], 20), oldRequest, 'g1', false);
    commit();
    expect(rowRequests()).toHaveLength(before + 1);
    expect(cancels(oldRequest.requestId)).toBe(true);
    expect(refresh.payload.anchorOrdinal).toBe(oldRequest.payload.anchorOrdinal);
    expect(refresh.payload.direction).toBe(oldRequest.payload.direction);
    expect(renderedWorkspaceSurfaceProps!.state.acceptedRowsRevision).toBe(1);
    expect(renderedWorkspaceSurfaceProps!.waterfall!.view.model).toBeNull();
    const staleActions = sent.length;
    first.onActivateRecord(first.model!.modelKey, page([status, prompt]).rows[0]!.ref); commit();
    expect(sent).toHaveLength(staleActions);
    deliver('ROWS', page([status, prompt], 20), refresh);
    expect(renderedWorkspaceSurfaceProps!.waterfall!.view.model?.scope).toMatchObject({
      profileId: next.profileId, profileVersion: next.profileVersion, profileEpoch: next.profileEpoch, acceptedRowsRevision: 2,
    });
    const settled = rowRequests().length;
    deliverBroadcast('OPENED', next);
    expect(rowRequests()).toHaveLength(settled);
    if (change === 'epoch') {
      deliverBroadcast('OPENED', initial);
      expect(rowRequests()).toHaveLength(settled);
      expect(renderedWorkspaceSurfaceProps!.state.summary?.profileEpoch).toBe(2);
    }
  });

  it.each(['profile', 'version', 'epoch'] as const)('retires Agent actions synchronously for a same-generation OPENED %s change without preceding navigation', change => {
    document.body.dataset.waterfallPreference = JSON.stringify({ preference: { version: 1, expanded: true }, revision: 0, persistence: 'saved' });
    persisted = { followMode: true };
    const initial = { ...summary, profileId: 'codex-rollout', profileVersion: '1', profileEpoch: 1 };
    commit(); deliver('OPENED', initial, last('READY'));
    deliver('ROWS', page([status, prompt]), last('GET_ROWS'));
    const first = renderedWorkspaceSurfaceProps!.waterfall!.view;
    const model = first.model!; const before = renderedWorkspaceSurfaceProps!.state;
    expect(model.scope).toMatchObject({ profileId: 'codex-rollout', profileVersion: '1', profileEpoch: 1, acceptedRowsRevision: 1 });
    expect(before.viewportMode).toBe('following');
    const reads = rowRequests().length;
    const next = { ...initial, ...(change === 'profile' ? { profileId: 'claude-code-session' }
      : change === 'version' ? { profileVersion: '2' } : { profileEpoch: 2 }) };
    deliverBroadcast('OPENED', next, false);
    const refresh = last('GET_ROWS'); const sentBefore = sent.length;
    first.onActivateRecord(model.modelKey, model.nodes[1]!.ref);
    first.onBrush({ modelKey: model.modelKey, range: model.domain }, 'commit');
    expect(sent).toHaveLength(sentBefore);
    commit();
    expect(rowRequests()).toHaveLength(reads + 1);
    expect(renderedWorkspaceSurfaceProps!.state.selectedRef).toEqual(before.selectedRef);
    expect(renderedWorkspaceSurfaceProps!.state.viewportMode).toBe('following');
    expect(renderedWorkspaceSurfaceProps!.state.viewportRevision).toBe(before.viewportRevision);
    expect(renderedWorkspaceSurfaceProps!.state.followMode).toBe(true);
    expect(renderedWorkspaceSurfaceProps!.state.acceptedRowsRevision).toBe(1);
    expect(renderedWorkspaceSurfaceProps!.waterfall!.view.model).toBeNull();
    expect(renderedWorkspaceSurfaceProps!.waterfall!.table.scrollIntent).toBeNull();
    deliver('ROWS', page([status, prompt]), refresh);
    const current = renderedWorkspaceSurfaceProps!.waterfall!.view;
    const currentModel = current.model!;
    expect(currentModel.scope).toMatchObject({ profileId: next.profileId,
      profileVersion: next.profileVersion, profileEpoch: next.profileEpoch, acceptedRowsRevision: 2 });
    const settled = rowRequests().length;
    const details = sent.filter(request => request.type === 'GET_DETAIL').length;
    deliverBroadcast('OPENED', next, false);
    first.onActivateRecord(model.modelKey, model.nodes[1]!.ref);
    current.onActivateRecord(currentModel.modelKey, currentModel.nodes[1]!.ref); commit();
    expect(rowRequests()).toHaveLength(settled);
    expect(sent.filter(request => request.type === 'GET_DETAIL')).toHaveLength(details + 1);
    expect(last('GET_DETAIL').payload.ref).toEqual(currentModel.nodes[1]!.ref);
    expect(renderedWorkspaceSurfaceProps!.state.selectedRef).toEqual(currentModel.nodes[1]!.ref);
    expect(renderedWorkspaceSurfaceProps!.state.viewportMode).toBe('reading');
    expect(renderedWorkspaceSurfaceProps!.state.followMode).toBe(true);
  });

  it('admits a replacement generation profile epoch before React commits the previous generation away', () => {
    commit();
    deliver('OPENED', { ...summary, profileId: 'codex-rollout', profileVersion: '1', profileEpoch: 9 }, last('READY'));
    deliver('ROWS', page([status, prompt]), last('GET_ROWS'));
    const next = { ...summary, profileId: 'codex-rollout', profileVersion: '1', profileEpoch: 0,
      snapshot: { ...summary.snapshot, generation: 'g2' } };
    const publish = (type: 'OPENED' | 'PROFILE_CHANGED', payload: unknown): void => {
      browser.dispatchEvent(new MessageEvent('message', { data: { protocolVersion: PROTOCOL_VERSION, type,
        documentId: 'doc', generation: 'g2', requestId: '', delivery: 'broadcast', payload } }));
    };
    publish('OPENED', next);
    publish('PROFILE_CHANGED', { profileId: next.profileId, profileVersion: '1', profileEpoch: 1, columns: [status, prompt] });
    commit();
    expect(renderedWorkspaceSurfaceProps!.state.summary).toMatchObject({ snapshot: { generation: 'g2' }, profileEpoch: 1 });
    const accepted = page([status, prompt]);
    accepted.rows = accepted.rows.map(row => ({ ...row, ref: { ...row.ref, generation: 'g2' } }));
    deliver('ROWS', accepted, last('GET_ROWS'), 'g2');
    expect(renderedWorkspaceSurfaceProps!.state.acceptedRowsIdentity).toMatchObject({ generation: 'g2', profileEpoch: 1 });
  });

  it('refreshes a retained same-generation profile page on active resume instead of relabeling its old rows', () => {
    const initial = { ...summary, profileId: 'codex-rollout', profileVersion: '1', profileEpoch: 1 };
    commit(); deliver('OPENED', initial, last('READY'));
    deliver('ROWS', page([status, prompt]), last('GET_ROWS'));
    appProps = { readerActive: false }; commit();
    const before = rowRequests().length;
    deliverBroadcast('OPENED', { ...initial, profileEpoch: 2 });
    expect(rowRequests()).toHaveLength(before);
    expect(renderedWorkspaceSurfaceProps!.state.acceptedRowsIdentity?.profileEpoch).toBe(1);
    appProps = { readerActive: true }; commit();
    expect(rowRequests()).toHaveLength(before + 1);
    expect(renderedWorkspaceSurfaceProps!.state.acceptedRowsIdentity?.profileEpoch).toBe(1);
    deliver('ROWS', page([status, prompt]), last('GET_ROWS'));
    expect(renderedWorkspaceSurfaceProps!.state.acceptedRowsIdentity?.profileEpoch).toBe(2);
  });

  it('reveals an exact host-selected record in Table and prevents automatic hydration from clearing its target', () => {
    boot();
    const previous = rowRequests().length;
    deliver('REVEAL', { sourceId: 'doc', generation: 'g1', nativeId: 'host-issued-physical', anchorOrdinal: '42' },
      { ...last('READY'), requestId: 'reveal-table' });
    expect(componentCount(tree, RecordTable)).toBe(1);
    expect(rowRequests()).toHaveLength(previous + 1);
    const rows = last('GET_ROWS'); expect(rows.payload).toMatchObject({ anchorOrdinal: '41', direction: 'forward' });
    deliver('ROWS', page([status, prompt], 42), rows);
    expect(props(RecordTable).revealTarget?.requestId).toBe('reveal-table');
    expect(rowRequests()).toHaveLength(previous + 1);
    props(RecordTable).onRevealRendered?.('reveal-table', '42'); commit();
    expect(last('REVEAL_ACK').payload).toMatchObject({ outcome: 'shown', anchorOrdinal: '42', renderedOrdinal: '42' });
  });

  it.each([
    ['native', undefined, 'PROFILE_CHANGED'], ['native', false, 'PROFILE_CHANGED'], ['native', true, 'PROFILE_CHANGED'],
    ['studio', undefined, 'PROFILE_CHANGED'], ['studio', false, 'PROFILE_CHANGED'], ['studio', true, 'PROFILE_CHANGED'],
    ['native', true, 'OPENED'], ['studio', true, 'OPENED'],
  ] as const)('restores first-page overview lazily through deferred profile publication in %s with saved expansion %s via %s', (surface, expanded, publication) => {
    const build = vi.spyOn(waterfallModel, 'buildPageWaterfall');
    const preference = expanded === undefined ? undefined : {
      preference: { version: 1 as const, expanded }, revision: 0, persistence: 'saved' as const,
    };
    const attached: StudioReaderAttached = { type: 'STUDIO_READER_ATTACHED', protocolVersion: 1, generation: 'a'.repeat(32),
      attachmentId: '00000000-0000-4000-8000-000000000126', navigationRevision: 1,
      source: { documentId: 'doc', generation: 'g1', epoch: 0, uri: summary.snapshot.uri, pageSize: 20,
        ...(preference ? { waterfallPreference: preference } : {}) } };
    let runtime: ReturnType<typeof createStudioReaderRuntime> | undefined;
    if (surface === 'studio') {
      runtime = createStudioReaderRuntime(attached, wire => {
        const payload = (wire as { payload: unknown }).payload;
        if (!isStartupStageReceipt(payload)) sent.push(payload as WebviewRequest);
      }, browser, { sessionsVisible: true, leftPaneControls: 'sessions-workbench-left', onToggleSessions() {} });
      appProps = { readerRuntime: runtime };
    } else if (preference) document.body.dataset.waterfallPreference = JSON.stringify(preference);
    const receive = (type: ExtensionMessage['type'], payload: unknown, requestId = '', delivery: 'reply' | 'request' | 'broadcast' = 'broadcast') => {
      const message = { protocolVersion: 1, direction: 'host-to-webview', type, documentId: 'doc', generation: 'g1', epoch: 0,
        requestId, delivery, payload };
      browser.dispatchEvent(new MessageEvent('message', { data: surface === 'studio'
        ? { type: 'STUDIO_READER_MESSAGE', protocolVersion: 1, generation: attached.generation,
          attachmentId: attached.attachmentId, navigationRevision: attached.navigationRevision, payload: message }
        : message }));
      commit();
    };
    const binding = () => renderedWorkspaceSurfaceProps!.waterfall!;
    try {
      commit();
      expect(binding().view.expanded).toBe(expanded ?? false);
      expect(build).not.toHaveBeenCalled();
      const initial: DocumentSummary = { ...summary, snapshot: { ...summary.snapshot, epoch: 0 },
        profileVersion: '1', profileEpoch: 1, indexingComplete: false };
      receive('OPENED', initial, last('READY').requestId, 'reply');
      receive('REVEAL', { sourceId: 'doc', generation: 'g1', nativeId: 'first-open', anchorOrdinal: '0' }, 'first-open-reveal', 'request');
      const originalRequest = last('GET_ROWS');
      const firstPage = page([status, prompt]);
      receive('ROWS', firstPage, originalRequest.requestId, 'reply');
      const rowsBeforeExpansion = rowRequests().length;
      if (!expanded) {
        expect(binding().view.model).toBeNull();
        expect(build).not.toHaveBeenCalled();
        binding().view.onExpandedChange(true); commit();
        receive('WATERFALL_PREFERENCE', { preference: { version: 1, expanded: true }, revision: 1, persistence: 'saved' },
          last('SET_WATERFALL_PREFERENCE').requestId, 'reply');
      }
      expect(rowRequests()).toHaveLength(rowsBeforeExpansion);
      const firstActions = binding().view;
      // Initial Generic is neutral even when the saved disclosure is expanded.
      expect(firstActions.model).toBeNull();
      expect(build).not.toHaveBeenCalled();
      expect(firstActions.canInteract).toBe(false);
      expect(binding().table.model).toBeNull();
      expect(sent.filter(request => request.type === 'SET_WATERFALL_PREFERENCE')).toHaveLength(expanded ? 0 : 1);

      // Actual deferred detection publishes the profile owner, then its summary.
      // Retire the old page actions without waiting for Next or a reveal ACK.
      if (publication === 'OPENED') receive('OPENED', { ...initial, profileId: 'codex-rollout', profileEpoch: 2 });
      else receive('PROFILE_CHANGED', { profileId: 'codex-rollout', profileVersion: '1', profileEpoch: 2, columns: [status, prompt] });
      const replacementRequest = last('GET_ROWS');
      expect(rowRequests()).toHaveLength(rowsBeforeExpansion + 1);
      expect(replacementRequest.requestId).not.toBe(originalRequest.requestId);
      expect(binding().view.model).toBeNull();
      receive('INDEX_PROGRESS', { ...initial, profileId: 'codex-rollout', profileEpoch: 2, indexingComplete: true });
      receive('ROWS', firstPage, originalRequest.requestId, 'reply');
      expect(renderedWorkspaceSurfaceProps!.state.acceptedRowsRevision).toBe(1);
      const currentPage = page([status, prompt]);
      receive('ROWS', currentPage, replacementRequest.requestId, 'reply');
      expect(renderedWorkspaceSurfaceProps!.state.phase).toBe('ready');
      const currentModel = binding().view.model!;
      expect(currentModel.scope).toMatchObject({ profileId: 'codex-rollout', profileEpoch: 2, acceptedRowsRevision: 2 });
      expect(currentModel.nodes.map(node => node.ref)).toEqual(currentPage.rows.map(row => row.ref));
      expect(binding().view.canInteract).toBe(false);
      const target = props(RecordTable).revealTarget!;
      expect(target.requestId).not.toBe('first-open-reveal');
      const beforeStaleAction = sent.length;
      firstActions.onActivateRecord(currentModel.modelKey, firstPage.rows[0]!.ref); commit();
      expect(sent).toHaveLength(beforeStaleAction);
      props(RecordTable).onRevealRendered?.('first-open-reveal', '0'); commit();
      expect(binding().view.canInteract).toBe(false);
      props(RecordTable).onRevealRendered?.(target.requestId, '0'); commit();
      expect(last('REVEAL_ACK')).toMatchObject({ requestId: 'first-open-reveal', payload: { outcome: 'shown' } });
      expect(binding().view.canInteract).toBe(true);
      expect(binding().table.model).toBe(currentModel);
      expect(rowRequests()).toHaveLength(rowsBeforeExpansion + 1);

      binding().view.onExpandedChange(false); commit();
      expect(binding().view.model).toBeNull();
      const buildsWhileCollapsed = build.mock.calls.length;
      receive('INDEX_PROGRESS', { ...initial, profileId: 'codex-rollout', profileEpoch: 2, indexingComplete: true });
      expect(build).toHaveBeenCalledTimes(buildsWhileCollapsed);
      binding().view.onExpandedChange(true); commit();
      expect(binding().view.model?.scope).toMatchObject({ profileEpoch: 2, acceptedRowsRevision: 2 });
      expect(rowRequests()).toHaveLength(rowsBeforeExpansion + 1);
      expect(sent.filter(request => request.type === 'SET_WATERFALL_PREFERENCE').map(request => request.payload)).toEqual([
        ...(!expanded ? [{ version: 1, expanded: true }] : []), { version: 1, expanded: false }, { version: 1, expanded: true },
      ]);
    } finally {
      runtime?.dispose(); build.mockRestore(); delete document.body.dataset.waterfallPreference;
    }
  });

  it.each(['shown', 'navigation'] as const)('renders the first accepted overview before reveal %s, then follows Next and Back', outcome => {
    commit();
    deliver('OPENED', { ...summary, profileId: 'codex-rollout' }, last('READY'));
    deliverBroadcast('WATERFALL_PREFERENCE', {
      preference: { version: 1, expanded: true }, revision: 1, persistence: 'saved',
    });
    deliver('REVEAL', { sourceId: 'doc', generation: 'g1', nativeId: 'first-session-record', anchorOrdinal: '0' },
      { ...last('READY'), requestId: 'reveal-first-page' });
    const firstPage = page([status, prompt]);
    deliver('ROWS', firstPage, last('GET_ROWS'));
    const binding = () => {
      const current = renderedWorkspaceSurfaceProps?.waterfall;
      if (current === undefined) throw new Error('Waterfall binding was not rendered');
      return current;
    };
    expect(renderedWorkspaceSurfaceProps?.state.phase).toBe('ready');
    expect(componentCount(tree, PageWaterfall)).toBe(1);
    expect(binding().view.expanded).toBe(true);
    expect(binding().view.model?.scope).toMatchObject({ documentId: 'doc', readerKey: 'app-column-projection', generation: 'g1', acceptedRowsRevision: 1 });
    const firstModel = binding().view.model!;
    expect(firstModel.nodes.map(node => node.ref)).toEqual(firstPage.rows.map(row => row.ref));
    expect(binding().view.canInteract).toBe(false);
    expect(binding().table.model).toBeNull();
    expect(binding().table.focus).toBeNull();
    expect(props(RecordTable).revealTarget?.requestId).toBe('reveal-first-page');
    expect(sent.filter(request => request.type === 'REVEAL_ACK')).toEqual([]);

    const beforeActions = sent.length;
    binding().view.onActivateRecord(firstModel.modelKey, firstPage.rows[1]!.ref);
    binding().view.onBrush({ modelKey: firstModel.modelKey, range: firstModel.domain }, 'commit');
    commit();
    expect(sent).toHaveLength(beforeActions);
    expect(props(RecordTable).selectedRef).toEqual(firstPage.rows[0]!.ref);
    expect(binding().table.scrollIntent).toBeNull();
    expect(props(RecordTable).revealTarget?.requestId).toBe('reveal-first-page');

    const rowsBeforeNavigation = rowRequests().length;
    if (outcome === 'shown') {
      props(RecordTable).onRevealRendered?.('reveal-first-page', '0'); commit();
      expect(last('REVEAL_ACK')).toMatchObject({ requestId: 'reveal-first-page',
        payload: { outcome: 'shown', anchorOrdinal: '0', renderedOrdinal: '0' } });
      expect(binding().view.model).toBe(firstModel);
      expect(binding().view.canInteract).toBe(true);
      expect(rowRequests()).toHaveLength(rowsBeforeNavigation);
    }
    props(RecordPager).onNext(); commit();
    expect(props(RecordTable).revealTarget).toBeUndefined();
    expect(last('REVEAL_ACK').payload.outcome).toBe(outcome === 'shown' ? 'shown' : 'stale');
    expect(binding().view.model).toBeNull();
    expect(last('GET_ROWS').payload).toMatchObject({ anchorOrdinal: '19', direction: 'forward' });
    const nextPage = page([status, prompt], 20);
    deliver('ROWS', nextPage, last('GET_ROWS'));
    expect(binding().view.model?.scope).toMatchObject({ documentId: 'doc', generation: 'g1', acceptedRowsRevision: 2 });
    expect(binding().view.model?.nodes.map(node => node.ref)).toEqual(nextPage.rows.map(row => row.ref));
    expect(binding().view.expanded).toBe(true);
    expect(binding().view.canInteract).toBe(true);

    props(RecordPager).onPrevious(); commit();
    expect(binding().view.model).toBeNull();
    expect(last('GET_ROWS').payload).toMatchObject({ anchorOrdinal: '20', direction: 'backward' });
    deliver('ROWS', firstPage, last('GET_ROWS'));
    expect(binding().view.model?.scope).toMatchObject({ documentId: 'doc', generation: 'g1', acceptedRowsRevision: 3 });
    expect(binding().view.model?.modelKey).not.toBe(firstModel.modelKey);
    expect(binding().view.model?.nodes.map(node => node.ref)).toEqual(firstPage.rows.map(row => row.ref));
    expect(binding().view.expanded).toBe(true);
    expect(binding().view.canInteract).toBe(true);
    expect(rowRequests()).toHaveLength(rowsBeforeNavigation + 2);
    expect(sent.filter(request => request.type === 'SET_WATERFALL_PREFERENCE')).toEqual([]);
    expect(sent.filter(request => request.type === 'REVEAL_ACK')).toHaveLength(1);
  });

  it('rechecks physical reveal ownership for retained overview actions and retires them on navigation', () => {
    commit(); deliver('OPENED', { ...summary, profileId: 'codex-rollout' }, last('READY'));
    deliver('ROWS', page([status, prompt]), last('GET_ROWS'));
    deliverBroadcast('WATERFALL_PREFERENCE', {
      preference: { version: 1, expanded: true }, revision: 1, persistence: 'saved',
    });
    const binding = () => renderedWorkspaceSurfaceProps!.waterfall!;
    const actions = binding().view;
    const model = actions.model!;
    actions.onBrush({ modelKey: model.modelKey, range: model.domain }, 'commit'); commit();
    expect(binding().table.scrollIntent).not.toBeNull();
    deliver('REVEAL', { sourceId: 'doc', generation: 'g1', nativeId: 'current-page-record', anchorOrdinal: '5' },
      { ...last('READY'), requestId: 'reveal-current-overview' });
    expect(binding().view.model).toBe(model);
    expect(binding().view.canInteract).toBe(false);
    expect(binding().table.model).toBeNull();
    const rowsBefore = rowRequests().length;
    const invokeRetainedActions = () => {
      actions.onActivateRecord(model.modelKey, model.nodes[1]!.ref);
      actions.onBrush({ modelKey: model.modelKey, range: model.domain }, 'commit');
      commit();
    };
    const beforeActions = sent.length;
    invokeRetainedActions();
    expect(sent).toHaveLength(beforeActions);
    expect(binding().table.scrollIntent).toBeNull();
    expect(props(RecordTable).selectedRef).toEqual(model.nodes[5]!.ref);
    props(RecordTable).onRevealRendered?.('obsolete-reveal', '5'); commit();
    expect(binding().view.canInteract).toBe(false);
    props(RecordTable).onRevealRendered?.('reveal-current-overview', '5'); commit();
    expect(binding().view.model).toBe(model);
    expect(binding().view.canInteract).toBe(true);
    expect(binding().table.model).toBe(model);
    expect(binding().table.scrollIntent).toBeNull();
    expect(rowRequests()).toHaveLength(rowsBefore);
    expect(last('REVEAL_ACK').payload.outcome).toBe('shown');

    props(RecordPager).onNext(); commit();
    const afterNext = sent.length;
    invokeRetainedActions();
    expect(sent).toHaveLength(afterNext);
    deliver('ROWS', page([status, prompt], 20), last('GET_ROWS'));
    const afterRows = sent.length;
    invokeRetainedActions();
    expect(sent).toHaveLength(afterRows);
    expect(binding().table.scrollIntent).toBeNull();
    expect(rowRequests()).toHaveLength(rowsBefore + 1);
    expect(sent.filter(request => request.type === 'SET_WATERFALL_PREFERENCE')).toEqual([]);
  });

  it.each([false, true])('keeps a physical reveal pending through automatic profile publication after rows=%s', rowsLoaded => {
    boot();
    deliver('REVEAL', { sourceId: 'doc', generation: 'g1', nativeId: 'host-physical', anchorOrdinal: '42' },
      { ...last('READY'), requestId: 'reveal-profile' });
    const oldRows = last('GET_ROWS');
    if (rowsLoaded) deliver('ROWS', page([status, prompt], 42), oldRows);
    const oldTarget = props(RecordTable).revealTarget;
    const requestsBeforeProfile = rowRequests().length;
    expect(sent.filter(request => request.type === 'REVEAL_ACK')).toEqual([]);

    deliverBroadcast('PROFILE_CHANGED', { profileId: 'generic', profileEpoch: 1, columns: [status, prompt] });
    expect(sent.filter(request => request.type === 'REVEAL_ACK')).toEqual([]);
    const refreshed = last('GET_ROWS');
    expect(rowRequests()).toHaveLength(requestsBeforeProfile + 1);
    expect(refreshed.requestId).not.toBe(oldRows.requestId);
    expect(refreshed.payload).toMatchObject({ anchorOrdinal: '41', direction: 'forward' });
    expect(props(RecordTable).revealTarget).toBeUndefined();
    deliver('ROWS', page([status, prompt], 42), oldRows);
    expect(props(RecordTable).revealTarget).toBeUndefined();
    deliver('ROWS', page([status, prompt], 42), refreshed);
    const nextTarget = props(RecordTable).revealTarget;
    expect(nextTarget).toBeDefined();
    expect(nextTarget?.requestId).not.toBe('reveal-profile');
    if (oldTarget) props(RecordTable).onRevealRendered?.(oldTarget.requestId, '42');
    expect(sent.filter(request => request.type === 'REVEAL_ACK')).toEqual([]);
    props(RecordTable).onRevealRendered?.(nextTarget!.requestId, '42'); commit();
    expect(last('REVEAL_ACK')).toMatchObject({ requestId: 'reveal-profile', payload: { outcome: 'shown', anchorOrdinal: '42', renderedOrdinal: '42' } });
  });

  it('reconciles automatic profile publication queued before the reveal starts', () => {
    boot();
    const before = rowRequests().length;
    deliver('REVEAL', { sourceId: 'doc', generation: 'g1', nativeId: 'host-physical', anchorOrdinal: '42' },
      { ...last('READY'), requestId: 'reveal-queued-profile' }, 'g1', false);
    deliverBroadcast('PROFILE_CHANGED', { profileId: 'generic', profileEpoch: 1, columns: [status, prompt] });
    expect(rowRequests()).toHaveLength(before + 1);
    expect(last('GET_ROWS').payload).toMatchObject({ anchorOrdinal: '41' });
    expect(sent.filter(request => request.type === 'REVEAL_ACK')).toEqual([]);
    deliver('ROWS', page([status, prompt], 42), last('GET_ROWS'));
    const target = props(RecordTable).revealTarget!;
    expect(target.requestId).not.toBe('reveal-queued-profile');
    props(RecordTable).onRevealRendered?.(target.requestId, '42'); commit();
    expect(last('REVEAL_ACK')).toMatchObject({ requestId: 'reveal-queued-profile', payload: { outcome: 'shown' } });
  });

  it.each([undefined, 1])('ignores obsolete profile publication epoch=%s while a refreshed physical render is pending', profileEpoch => {
    boot();
    deliver('REVEAL', { sourceId: 'doc', generation: 'g1', nativeId: 'host-physical', anchorOrdinal: '42' },
      { ...last('READY'), requestId: 'reveal-current-profile' });
    deliverBroadcast('PROFILE_CHANGED', { profileId: 'generic', profileEpoch: 2, columns: [status, prompt] });
    deliver('ROWS', page([status, prompt], 42), last('GET_ROWS'));
    const target = props(RecordTable).revealTarget!;
    const before = rowRequests().length;
    deliverBroadcast('PROFILE_CHANGED', { profileId: 'generic', columns: [status],
      ...(profileEpoch === undefined ? {} : { profileEpoch }) });
    expect(rowRequests()).toHaveLength(before);
    expect(props(RecordTable).revealTarget).toEqual(target);
    expect(sent.filter(request => request.type === 'REVEAL_ACK')).toEqual([]);
    props(RecordTable).onRevealRendered?.(target.requestId, '42'); commit();
    expect(last('REVEAL_ACK')).toMatchObject({ requestId: 'reveal-current-profile', payload: { outcome: 'shown' } });
  });

  it('coalesces automatic profiles before commit and supersedes only the old physical-page render owner', () => {
    boot();
    deliver('REVEAL', { sourceId: 'doc', generation: 'g1', nativeId: 'host-physical', anchorOrdinal: '42' },
      { ...last('READY'), requestId: 'reveal-coalesced' });
    deliver('ROWS', page([status, prompt], 42), last('GET_ROWS'));
    const oldTarget = props(RecordTable).revealTarget!;
    const before = rowRequests().length;
    deliverBroadcast('PROFILE_CHANGED', { profileId: 'generic', profileEpoch: 1, columns: [status] }, false);
    deliverBroadcast('PROFILE_CHANGED', { profileId: 'generic', profileEpoch: 2, columns: [status, prompt] });
    expect(rowRequests()).toHaveLength(before + 1);
    expect(renderedWorkspaceSurfaceProps?.state.summary?.profileEpoch).toBe(2);
    expect(sent.filter(request => request.type === 'REVEAL_ACK')).toEqual([]);
    deliver('ROWS', page([status, prompt], 42), last('GET_ROWS'));
    const current = props(RecordTable).revealTarget!;
    props(RecordTable).onRevealRendered?.(oldTarget.requestId, '42');
    expect(sent.filter(request => request.type === 'REVEAL_ACK')).toEqual([]);
    props(RecordTable).onRevealRendered?.(current.requestId, '42');
    props(RecordTable).onRevealRendered?.(current.requestId, '42'); commit();
    expect(sent.filter(request => request.type === 'REVEAL_ACK')).toHaveLength(1);
    expect(last('REVEAL_ACK')).toMatchObject({ requestId: 'reveal-coalesced', payload: { outcome: 'shown' } });
  });

  it('cancels a queued profile handoff when the real source is invalidated before commit', () => {
    boot();
    deliver('REVEAL', { sourceId: 'doc', generation: 'g1', nativeId: 'host-physical', anchorOrdinal: '42' },
      { ...last('READY'), requestId: 'reveal-revoked' });
    deliver('ROWS', page([status, prompt], 42), last('GET_ROWS'));
    const oldTarget = props(RecordTable).revealTarget!;
    const before = rowRequests().length;
    deliverBroadcast('PROFILE_CHANGED', { profileId: 'generic', profileEpoch: 1, columns: [status] }, false);
    deliverBroadcast('SOURCE_INVALIDATED', { reason: 'replace' });
    expect(rowRequests()).toHaveLength(before);
    expect(props(RecordTable).revealTarget).toBeUndefined();
    props(RecordTable).onRevealRendered?.(oldTarget.requestId, '42'); commit();
    expect(sent.filter(request => request.type === 'REVEAL_ACK')).toHaveLength(1);
    expect(last('REVEAL_ACK')).toMatchObject({ requestId: 'reveal-revoked', payload: { outcome: 'stale' } });
  });

  it('retires a pending profile replay for an explicit profile action', () => {
    boot();
    deliver('REVEAL', { sourceId: 'doc', generation: 'g1', nativeId: 'host-physical', anchorOrdinal: '42' },
      { ...last('READY'), requestId: 'reveal-explicit' });
    const before = rowRequests().length;
    deliverBroadcast('PROFILE_CHANGED', { profileId: 'generic', profileEpoch: 1, columns: [status] }, false);
    const profile = props('select' as unknown as ComponentType<{ 'aria-label': string; onChange: (event: { target: { value: string } }) => void }>);
    expect(profile['aria-label']).toBe('Profile');
    profile.onChange({ target: { value: 'codex' } }); commit();
    expect(rowRequests()).toHaveLength(before);
    expect(last('SET_PROFILE').payload).toEqual({ profileId: 'codex' });
    expect(last('REVEAL_ACK')).toMatchObject({ requestId: 'reveal-explicit', payload: { outcome: 'stale' } });
  });

  it('does not revive a queued projection after the physical source epoch changes', () => {
    boot();
    deliver('REVEAL', { sourceId: 'doc', generation: 'g1', nativeId: 'host-physical', anchorOrdinal: '42' },
      { ...last('READY'), requestId: 'reveal-old-epoch' });
    deliverBroadcast('PROFILE_CHANGED', { profileId: 'generic', profileEpoch: 1, columns: [status] }, false);
    browser.dispatchEvent(new MessageEvent('message', { data: { protocolVersion: PROTOCOL_VERSION, type: 'OPENED',
      documentId: 'doc', generation: 'g1', epoch: 1, requestId: '', delivery: 'broadcast',
      payload: { ...summary, snapshot: { ...summary.snapshot, epoch: 1 } } } }));
    commit();
    expect(props(RecordTable).revealTarget).toBeUndefined();
    expect(sent.some(request => request.type === 'REVEAL_ACK' && request.payload.outcome === 'shown')).toBe(false);
  });

  it('replaces a queued projection with a newer Host reveal and acknowledges only the newer request', () => {
    boot();
    deliver('REVEAL', { sourceId: 'doc', generation: 'g1', nativeId: 'old', anchorOrdinal: '42' },
      { ...last('READY'), requestId: 'reveal-old-owner' });
    deliverBroadcast('PROFILE_CHANGED', { profileId: 'generic', profileEpoch: 1, columns: [status] }, false);
    deliver('REVEAL', { sourceId: 'doc', generation: 'g1', nativeId: 'new', anchorOrdinal: '62' },
      { ...last('READY'), requestId: 'reveal-new-owner' });
    const rows = last('GET_ROWS');
    expect(rows.payload).toMatchObject({ anchorOrdinal: '61' });
    deliver('ROWS', page([status], 62), rows);
    props(RecordTable).onRevealRendered?.('reveal-old-owner', '42');
    expect(sent.filter(request => request.type === 'REVEAL_ACK')).toEqual([]);
    props(RecordTable).onRevealRendered?.(props(RecordTable).revealTarget!.requestId, '62'); commit();
    expect(sent.filter(request => request.type === 'REVEAL_ACK')).toHaveLength(1);
    expect(last('REVEAL_ACK')).toMatchObject({ requestId: 'reveal-new-owner', payload: { outcome: 'shown', anchorOrdinal: '62' } });
  });

  it('cancels detached render work on unmount and ignores callbacks from the removed table', () => {
    boot();
    deliver('REVEAL', { sourceId: 'doc', generation: 'g1', nativeId: 'old', anchorOrdinal: '42' },
      { ...last('READY'), requestId: 'reveal-unmounted' });
    deliver('ROWS', page([status, prompt], 42), last('GET_ROWS'));
    const oldTarget = props(RecordTable).revealTarget!;
    const oldRendered = props(RecordTable).onRevealRendered;
    deliverBroadcast('PROFILE_CHANGED', { profileId: 'generic', profileEpoch: 1, columns: [status] }, false);
    for (const slot of hooks.slots) (slot as Effect | undefined)?.cleanup?.();
    oldRendered?.(oldTarget.requestId, '42');
    expect(sent.filter(request => request.type === 'REVEAL_ACK')).toEqual([]);
  });

  it('derives Lineage from the accepted page without requesting another page or graph scan', () => {
    boot();
    const rowsBeforeSelection = rowRequests().length;
    const selected = props(RecordTable).rows[0]?.ref;
    if (selected === undefined) throw new Error('Synthetic page has no selectable row');
    props(RecordTable).onSelect(selected);
    commit();
    const detailRequest = last('GET_DETAIL');
    expect(detailRequest.payload.ref).toEqual(selected);

    props(DetailDrawer).onTabChange('lineage');
    commit();

    expect(rowRequests()).toHaveLength(rowsBeforeSelection);
    expect(sent.map((request) => request.type)).not.toContain('GET_GRAPH');
    expect(props(DetailDrawer).lineage).toMatchObject({ coverage: { examinedRows: 20 } });
  });

  it.each([undefined, { conversation: false, dataset: true }])(
    'withholds lineage after a profile refresh fails for retained page projection %j', (projection) => {
    const providerSummary = { ...summary, profileId: 'kimi-code', profileVersion: '1', profileEpoch: 1 };
    commit();
    deliver('OPENED', providerSummary, last('READY'));
    deliver('ROWS', { ...page([prompt]), ...(projection === undefined ? {} : { projection }) }, last('GET_ROWS'));

    const selected = props(RecordTable).rows[0]?.ref;
    if (selected === undefined) throw new Error('Synthetic page has no selectable row');
    props(RecordTable).onSelect(selected);
    commit();
    props(DetailDrawer).onTabChange('lineage');
    commit();
    const surface = renderedWorkspaceSurfaceProps;
    if (surface === undefined) throw new Error('Workspace surface was not rendered');
    expect(surface.state.pageProjectionProfileId).toBe('kimi-code');

    deliverBroadcast('PROFILE_CHANGED', {
      profileId: 'generic', profileVersion: '2', profileEpoch: 2, columns: [prompt],
    });
    const failed = last('GET_ROWS');
    const requests = rowRequests().length;
    deliver('ERROR', { code: 'REQUEST_FAILED', message: 'Synthetic profile refresh failure', recoverable: true }, failed);
    commit(); commit();
    expect(rowRequests()).toHaveLength(requests);
    expect(renderedWorkspaceSurfaceProps?.state.pending.rows).toBeUndefined();
    expect(renderedWorkspaceSurfaceProps?.state.pageProjectionProfileId).toBe('kimi-code');
    expect(renderedWorkspaceSurfaceProps?.state.summary?.profileId).toBe('generic');
    expect(renderedWorkspaceSurfaceProps?.state.selectedRef).toEqual(selected);
    expect(props(RecordTable).rows.map(row => row.ref)).toEqual(page([prompt]).rows.map(row => row.ref));
    expect(props(DetailDrawer).lineage).toBeUndefined();
    const retained = renderedWorkspaceSurfaceProps;
    if (retained === undefined) throw new Error('Workspace surface was not rendered');
    tree = WorkspaceSurface({ ...retained, showRowsProjectionFailure: false,
      state: { ...retained.state, phase: 'ready' } });
    expect(props(DetailDrawer).lineage).toBeUndefined();
    expect(props(DetailDrawer).lineageUnavailableReason).toContain('different profile');
    retained.onRetryRows(); commit();
    const retry = last('GET_ROWS');
    expect(rowRequests()).toHaveLength(requests + 1);
    expect(retry.requestId).not.toBe(failed.requestId);
    expect(retry.payload).toEqual(failed.payload);
    deliver('ROWS', { ...page([prompt]), projection: retry.payload.projection! }, retry);
    expect(renderedWorkspaceSurfaceProps?.state.pageProjectionProfileId).toBe('generic');
    expect(renderedWorkspaceSurfaceProps?.state.pending.rows).toBeUndefined();
    expect(props(DetailDrawer).lineage).toMatchObject({ coverage: { examinedRows: 20 } });
    expect(rowRequests()).toHaveLength(requests + 1);
  });

  it('keeps Query Studio in the shared shell slot outside the view header', () => {
    boot();
    const header = props(WorkspaceHeader);
    const shellQueryRef = props(AppShell).queryCanvasRef;
    const topQueryRef = props(TopQueryStudio).canvasRef;
    const readerQueryRef = renderedWorkspaceSurfaceProps?.queryCanvasRef;

    expect(componentCount(header.secondary, TopQueryStudio)).toBe(0);
    expect(componentCount(props(AppShell).queryContent, TopQueryStudio)).toBe(1);
    expect(shellQueryRef).toBeTruthy();
    expect(topQueryRef).toBeTruthy();
    expect(readerQueryRef).toBeTruthy();
    expect(shellQueryRef).toBe(topQueryRef);
    expect(readerQueryRef).not.toBe(topQueryRef);
    expect(componentCount(tree, TopQueryStudio)).toBe(1);
  });

  it('activates Query from the command rail and closes it explicitly without submitting a query', () => {
    boot();
    const requestsBefore = sent.filter((message) => message.type === 'GET_ROWS').length;
    props(AppShell).onOpenQuery();
    commit();
    expect(props(TopQueryStudio).open).toBe(true);
    props(TopQueryStudio).onClose();
    commit();
    expect(props(TopQueryStudio).open).toBe(false);
    expect(props(AppShell).workspace?.active).toBe('document');
    expect(sent.filter((message) => message.type === 'GET_ROWS')).toHaveLength(requestsBefore);
  });

  it('keeps one query draft and request through independent workspace tabs and Cancel', () => {
    boot();
    props(AppShell).onOpenQuery();
    commit();
    expect(props(TopQueryStudio)).toMatchObject({ placement: 'docked', open: true, pending: false });
    props(TopQueryStudio).queryControls.onSearchChange('keep');
    const previousRows = rowRequests().length;
    props(TopQueryStudio).onRun();
    commit();
    const request = last('GET_ROWS');
    expect(props(TopQueryStudio)).toMatchObject({ open: true, pending: true });

    props(AppShell).workspace!.activate('collections');
    commit();
    expect(props(TopQueryStudio)).toMatchObject({ placement: 'docked', open: true, pending: true, suspended: true });
    expect(props(TopQueryStudio).queryControls.query).toBe('keep');
    expect(rowRequests()).toHaveLength(previousRows + 1);
    expect(rowRequests().filter((entry) => entry.requestId === request.requestId)).toHaveLength(1);
    expect(cancels(request.requestId)).toBe(false);

    props(AppShell).workspace!.activate('sessions');
    commit();
    expect(props(AppShell).activeDrawer).toBe('none');
    expect(props(TopQueryStudio)).toMatchObject({ open: true, pending: true, suspended: true });
    props(AppShell).onOpenQuery();
    commit();
    expect(props(AppShell).activeDrawer).toBe('none');
    expect(props(TopQueryStudio)).toMatchObject({ placement: 'docked', open: true, pending: true, maximized: false });
    expect(sent.filter((message) => message.type === 'CANCEL')).toHaveLength(0);

    props(TopQueryStudio).onCancel();
    commit();
    expect(last('CANCEL').payload.targetRequestId).toBe(request.requestId);
    expect(props(TopQueryStudio)).toMatchObject({ placement: 'docked', open: true, pending: false });
    expect(props(TopQueryStudio).queryControls.query).toBe('keep');
  });

  it('suspends Query under a narrow resource workspace without losing pending work', () => {
    boot();
    props(AppShell).onOpenQuery();
    commit();
    props(TopQueryStudio).onRun();
    commit();
    const queryRequest = last('GET_ROWS');
    expect(props(TopQueryStudio)).toMatchObject({ open: true, pending: true, suspended: false });

    Object.assign(window, { innerWidth: 360 });
    props(AppShell).onToggleDrawer('history');
    commit();
    expect(props(TopQueryStudio)).toMatchObject({ open: true, pending: true, suspended: true });
    expect(rowRequests()).toHaveLength(2);
    expect(cancels(queryRequest.requestId)).toBe(false);

    props(AppShell).onOpenQuery();
    commit();
    expect(props(TopQueryStudio)).toMatchObject({ open: true, pending: true, suspended: false });
    expect(rowRequests()).toHaveLength(2);
  });

  it('hides and reopens a pending query without cancelling or replacing its request', () => {
    boot();
    props(AppShell).onOpenQuery();
    commit();
    props(TopQueryStudio).queryControls.onSearchChange('keep');
    props(TopQueryStudio).onRun();
    commit();
    const request = last('GET_ROWS');
    const rowsBeforeClose = rowRequests().length;

    props(TopQueryStudio).onClose();
    commit();
    expect(props(TopQueryStudio)).toMatchObject({ open: false, pending: true });
    expect(props(TopQueryStudio).queryControls.query).toBe('keep');
    expect(sent.filter((message) => message.type === 'CANCEL')).toHaveLength(0);

    props(AppShell).onOpenQuery();
    commit();
    expect(props(TopQueryStudio)).toMatchObject({ open: true, pending: true });
    expect(props(TopQueryStudio).queryControls.query).toBe('keep');
    expect(rowRequests()).toHaveLength(rowsBeforeClose);
    expect(last('GET_ROWS').requestId).toBe(request.requestId);
  });

  it('opens an inactive restored Query tab through the workspace owner without another row request', () => {
    persisted = { studioWorkspaceTabState: { version: 1, opened: ['document', 'query'], pinned: [], active: 'document' }, query: 'restored query draft' };
    boot();
    expect(props(TopQueryStudio)).toMatchObject({ open: true, suspended: true });
    const before = rowRequests().length;
    props(AppShell).workspace?.activate('query'); commit();
    expect(props(TopQueryStudio)).toMatchObject({ open: true, suspended: false });
    expect(props(TopQueryStudio).queryControls.query).toBe('restored query draft');
    expect(rowRequests()).toHaveLength(before);
  });

  it('lets the original query finish behind an empty workspace set without resurrecting any tab', () => {
    boot();
    props(AppShell).onOpenQuery(); commit();
    props(TopQueryStudio).queryControls.onSearchChange('closed pending draft');
    props(TopQueryStudio).onRun(); commit();
    const request = last('GET_ROWS');
    const rowCount = rowRequests().length;
    const cancelCount = sent.filter(message => message.type === 'CANCEL').length;
    props(AppShell).workspace?.dispatchTab({ type: 'close', route: 'query', mode: 'all' }); commit();
    expect(props(AppShell).workspace).toMatchObject({ active: null, routes: [] });
    expect(props(TopQueryStudio)).toMatchObject({ open: false, pending: true, keepMounted: true });

    deliver('ROWS', page([status, prompt]), request);
    expect(props(AppShell).workspace).toMatchObject({ active: null, routes: [] });
    expect(props(TopQueryStudio)).toMatchObject({ open: false, pending: false });
    expect(props(TopQueryStudio).queryControls.query).toBe('closed pending draft');
    expect(sent.filter(message => message.type === 'CANCEL')).toHaveLength(cancelCount);
    expect(rowRequests()).toHaveLength(rowCount);

    props(AppShell).workspace?.dispatchTab({ type: 'reopen' }); commit();
    expect(props(AppShell).workspace).toMatchObject({ active: 'query', routes: ['query'] });
    expect(props(TopQueryStudio)).toMatchObject({ open: true, pending: false });
    expect(props(TopQueryStudio).queryControls.query).toBe('closed pending draft');
    expect(rowRequests()).toHaveLength(rowCount);
  });

  it('closes Document as presentation while preserving its rows, query draft and current session', () => {
    boot();
    const rows = props(RecordTable).rows;
    props(TopQueryStudio).queryControls.onSearchChange('document retained draft'); commit();
    const requests = [...sent];
    props(AppShell).workspace?.dispatchTab({ type: 'close', route: 'document', mode: 'current' }); commit();
    expect(props(AppShell).workspace?.routes).not.toContain('document');
    expect(props(RecordTable).rows).toBe(rows);
    expect(props(TopQueryStudio).queryControls.query).toBe('document retained draft');
    expect(sent.filter(message => message.type === 'GET_ROWS' || message.type === 'CANCEL')).toEqual(
      requests.filter(message => message.type === 'GET_ROWS' || message.type === 'CANCEL'));
    props(AppShell).workspace?.activate('document'); commit();
    expect(props(AppShell).workspace?.routes.filter(route => route === 'document')).toHaveLength(1);
    expect(props(RecordTable).rows).toBe(rows);
  });

  it('admits one Studio run across repeated button and form submissions before React commits pending', () => {
    boot();
    props(TopQueryStudio).onToggle();
    props(TopQueryStudio).onTogglePin();
    commit();
    const studio = props(TopQueryStudio);
    studio.queryControls.onSearchChange('keep');
    const before = rowRequests().length;

    studio.onRun();
    studio.queryControls.onSearchSubmit();
    studio.onRun();

    expect(rowRequests()).toHaveLength(before + 1);
    expect(last('GET_ROWS').payload.predicate).toEqual({ op: 'text_search', value: 'keep', caseSensitive: false });
    commit();
    expect(props(TopQueryStudio)).toMatchObject({ open: true, pinned: true, pending: true });
    expect(props(TopQueryStudio).history).toHaveLength(1);
    props(TopQueryStudio).onRun();
    props(TopQueryStudio).queryControls.onSearchSubmit();
    expect(rowRequests()).toHaveLength(before + 1);
  });

  it('cancels once, keeps the Studio open, and ignores its late rows and error', () => {
    boot();
    props(TopQueryStudio).onToggle();
    props(TopQueryStudio).onTogglePin();
    commit();
    props(TopQueryStudio).queryControls.onSearchChange('keep');
    const retained = props(RecordTable).rows;
    props(TopQueryStudio).onRun();
    commit();
    const running = last('GET_ROWS');

    props(TopQueryStudio).onCancel();
    props(TopQueryStudio).onCancel();
    commit();

    expect(last('CANCEL').payload.targetRequestId).toBe(running.requestId);
    expect(sent.filter((message) => message.type === 'CANCEL')).toHaveLength(1);
    expect(props(TopQueryStudio)).toMatchObject({ open: true, pinned: true, pending: false });
    expect(props(TopQueryStudio).queryControls.query).toBe('keep');
    deliver('ROWS', page([status, prompt], 40), running);
    deliver('ERROR', { code: 'REQUEST_FAILED', message: 'Late cancelled failure', recoverable: true }, running);
    expect(props(RecordTable).rows).toBe(retained);
    expect(props(TopQueryStudio).pending).toBe(false);
  });

  it('returns Studio to ready after a request failure and allows retry of the same intent', () => {
    boot();
    props(TopQueryStudio).onToggle();
    props(TopQueryStudio).onTogglePin();
    commit();
    props(TopQueryStudio).queryControls.onSearchChange('keep');
    props(TopQueryStudio).onRun();
    commit();
    const failed = last('GET_ROWS');
    deliver('ERROR', { code: 'REQUEST_FAILED', message: 'Bounded query failed', recoverable: true }, failed);
    expect(props(TopQueryStudio)).toMatchObject({ open: true, pinned: true, pending: false });
    expect(props(TopQueryStudio).queryControls.query).toBe('keep');
    expect(props(AppShell).workspace).toMatchObject({ active: 'query', documentVisible: true });
    const failedQueryMarkup = renderToStaticMarkup(props(AppShell).queryContent);
    expect(failedQueryMarkup).toContain('REQUEST_FAILED');
    expect(failedQueryMarkup).toContain('Bounded query failed');
    expect(failedQueryMarkup).toContain('View diagnostic context');
    expect(failedQueryMarkup).toContain('Copy context');
    expect(failedQueryMarkup).toContain('aria-label="Dismiss error"');

    props(TopQueryStudio).onRun();
    const retried = last('GET_ROWS');
    expect(retried.requestId).not.toBe(failed.requestId);
    expect(retried.payload.predicate).toEqual(failed.payload.predicate);
    deliver('ROWS', page([status, prompt]), retried);
    expect(props(TopQueryStudio)).toMatchObject({ open: true, pinned: true, pending: false });
    expect(renderToStaticMarkup(props(AppShell).queryContent)).not.toContain('Bounded query failed');
  });

  it('explains source invalidation in the active Query workspace while rejecting a stale run', () => {
    boot();
    props(AppShell).onOpenQuery(); commit();
    const before = rowRequests().length;
    deliverBroadcast('SOURCE_INVALIDATED', { reason: 'replace' });

    expect(props(AppShell).workspace).toMatchObject({ active: 'query', documentVisible: true });
    expect(props(TopQueryStudio)).toMatchObject({ open: true, suspended: false, disabled: true });
    const queryMarkup = renderToStaticMarkup(props(AppShell).queryContent);
    expect(queryMarkup).toContain('Source changed (replace). This view is a stale snapshot.');
    expect(queryMarkup).toContain('role="alert"');
    props(TopQueryStudio).onRun(); commit();
    expect(rowRequests()).toHaveLength(before);
  });

  it('rejects a Studio run after source invalidation without changing history or pending work', () => {
    boot();
    const studio = props(TopQueryStudio);
    const before = rowRequests().length;
    deliverBroadcast('SOURCE_INVALIDATED', { reason: 'replace' });
    studio.onRun();
    studio.queryControls.onSearchSubmit();
    commit();
    expect(rowRequests()).toHaveLength(before);
    expect(props(TopQueryStudio).history).toHaveLength(0);
  });

  it.each(['Timeline', 'Schema', 'Problems', 'Insights'])(
    'keeps the shared Query Studio anchor visible in %s while leaving quick controls Table-only', (tab) => {
      boot();
      chooseWorkspaceTab(tab);

      const header = props(WorkspaceHeader);
      expect(componentCount(header.secondary, TopQueryStudio)).toBe(0);
      expect(componentCount(props(AppShell).queryContent, TopQueryStudio)).toBe(1);
      expect(componentCount(header.secondary, RecordQueryControls)).toBe(0);

      props(TopQueryStudio).onToggle();
      commit();
      expect(props(TopQueryStudio).open).toBe(true);
      props(TopQueryStudio).onClose();
      commit();
      expect(props(TopQueryStudio).open).toBe(false);
    });

  it('preserves the secondary header layout across non-Table views and back to Table', () => {
    boot();
    expect(componentCount(props(WorkspaceHeader).secondary, RecordQueryControls)).toBe(1);

    for (const tab of ['Timeline', 'Schema', 'Problems', 'Insights']) {
      chooseWorkspaceTab(tab);
      const header = props(WorkspaceHeader);
      const markup = renderToStaticMarkup(React.createElement(WorkspaceHeader, { ...header, navigation: null }, null));
      expect(markup).toContain('class="workspace-header-secondary has-query"');
      expect(markup).toContain('<div class="workspace-query-controls"></div>');
      expect(componentCount(header.secondary, RecordQueryControls)).toBe(0);
    }

    chooseWorkspaceTab('Table');
    expect(componentCount(props(WorkspaceHeader).secondary, RecordQueryControls)).toBe(1);
  });

  it('keeps Table quick controls in the header and Query Studio in the shared shell slot', () => {
    boot();
    const header = props(WorkspaceHeader);
    expect(componentCount(header.secondary, RecordQueryControls)).toBe(1);
    expect(componentCount(header.secondary, TopQueryStudio)).toBe(0);
    expect(componentCount(props(AppShell).queryContent, TopQueryStudio)).toBe(1);

    props(TopQueryStudio).onToggle();
    commit();
    expect(props(TopQueryStudio).open).toBe(true);
    props(TopQueryStudio).onClose();
    commit();
    expect(props(TopQueryStudio).open).toBe(false);
  });

  it('closes the Query workspace on Escape without restoring focus behind the tab owner', () => {
    boot();
    const cell = { kind: 'data', sessionId: 'doc', generation: 'g1', ordinal: '7', columnId: status.id } as const;
    const trigger = new StudioElement();
    Object.assign(document, { activeElement: trigger });
    const capture = vi.fn(() => cell);
    const restore = vi.fn(() => true);
    const bridge = props(RecordTable).gridFocusBridgeRef;
    if (bridge === undefined) throw new Error('Grid focus bridge missing');
    bridge.current = { generation: 'g1', capture, restore };

    props(TopQueryStudio).onToggle();
    commit();
    expect(capture).toHaveBeenCalledOnce();
    props(TopQueryStudio).onTogglePin();
    commit();

    const studio = TopQueryStudio(props(TopQueryStudio));
    const overlay = React.Children.toArray(studio.props.children).find((node) =>
      React.isValidElement<{ 'data-query-studio'?: boolean }>(node) && node.props['data-query-studio']);
    if (!React.isValidElement<{ onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void }>(overlay)) {
      throw new Error('Query Studio overlay missing');
    }
    const target = new StudioElement();
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    overlay.props.onKeyDown({ key: 'Escape', ctrlKey: false, metaKey: false,
      nativeEvent: { isComposing: false }, currentTarget: target, target,
      preventDefault, stopPropagation } as unknown as React.KeyboardEvent<HTMLElement>);
    commit();

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(stopPropagation).toHaveBeenCalledOnce();
    expect(props(TopQueryStudio).open).toBe(false);
    expect(restore).not.toHaveBeenCalled();
    expect(props(AppShell).workspace?.routes).not.toContain('query');
    expect(trigger.focus).not.toHaveBeenCalled();
  });

  it.each(['close', 'Escape'])(
    'leaves workspace focus with the tab owner after %s from a non-Table view', (action) => {
      boot();
      chooseWorkspaceTab('Timeline');
      const trigger = new StudioElement();
      Object.assign(document, { activeElement: trigger });

      props(TopQueryStudio).onToggle();
      commit();
      Object.assign(document, { activeElement: new StudioElement() });
      if (action === 'close') {
        props(TopQueryStudio).onClose();
      } else {
        const studio = TopQueryStudio(props(TopQueryStudio));
        const overlay = React.Children.toArray(studio.props.children).find((node) =>
          React.isValidElement<{ 'data-query-studio'?: boolean }>(node) && node.props['data-query-studio']);
        if (!React.isValidElement<{ onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void }>(overlay)) {
          throw new Error('Query Studio overlay missing');
        }
        const target = new StudioElement();
        overlay.props.onKeyDown({ key: 'Escape', ctrlKey: false, metaKey: false,
          nativeEvent: { isComposing: false }, currentTarget: target, target,
          preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as React.KeyboardEvent<HTMLElement>);
      }
      commit();

      expect(props(TopQueryStudio).open).toBe(false);
      expect(trigger.focus).not.toHaveBeenCalled();
      expect(props(AppShell).workspace?.routes).not.toContain('query');
    });

  it.each([
    ['Timeline', 'Table', 'close'],
    ['Timeline', 'Table', 'Escape'],
    ['Table', 'Schema', 'close'],
    ['Table', 'Schema', 'Escape'],
  ] as const)('does not restore an old trigger after %s → %s → %s when closing a workspace', (from, to, action) => {
    boot();
    const bridge = props(RecordTable).gridFocusBridgeRef;
    if (bridge === undefined) throw new Error('Grid focus bridge missing');
    const cell = { kind: 'data', sessionId: 'doc', generation: 'g1', ordinal: '7', columnId: status.id } as const;
    const restore = vi.fn(() => false);
    bridge.current = from === 'Table' ? { generation: 'g1', capture: () => cell, restore } : undefined;
    chooseWorkspaceTab(from);
    const trigger = new StudioElement();
    Object.assign(document, { activeElement: trigger });
    const requestsBeforeOpen = rowRequests().length;
    props(TopQueryStudio).onToggle();
    commit();
    props(TopQueryStudio).onTogglePin();
    commit();
    chooseWorkspaceTab(to);
    bridge.current = to === 'Table' ? { generation: 'g1', capture: () => undefined, restore } : undefined;
    Object.assign(document, { activeElement: new StudioElement() });

    if (action === 'close') {
      props(TopQueryStudio).onClose();
    } else {
      const studio = TopQueryStudio(props(TopQueryStudio));
      const overlay = React.Children.toArray(studio.props.children).find((node) =>
        React.isValidElement<{ 'data-query-studio'?: boolean }>(node) && node.props['data-query-studio']);
      if (!React.isValidElement<{ onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void }>(overlay)) {
        throw new Error('Query Studio overlay missing');
      }
      const target = new StudioElement();
      overlay.props.onKeyDown({ key: 'Escape', ctrlKey: false, metaKey: false,
        nativeEvent: { isComposing: false }, currentTarget: target, target,
        preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as React.KeyboardEvent<HTMLElement>);
    }
    commit();

    expect(props(TopQueryStudio).open).toBe(false);
    expect(trigger.focus).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
    expect(rowRequests()).toHaveLength(requestsBeforeOpen);
  });

  it('does not restore a stale grid or trigger when the workspace owner closes Query', () => {
    boot();
    const bridge = props(RecordTable).gridFocusBridgeRef;
    if (bridge === undefined) throw new Error('Grid focus bridge missing');
    const cell = { kind: 'data', sessionId: 'doc', generation: 'g1', ordinal: '7', columnId: status.id } as const;
    const restore = vi.fn(() => false);
    bridge.current = { generation: 'g1', capture: () => cell, restore };
    const trigger = new StudioElement();
    Object.assign(document, { activeElement: trigger });
    props(TopQueryStudio).onToggle();
    commit();
    props(TopQueryStudio).onTogglePin();
    commit();
    // The live bridge has moved to g2 but still exposes the old captured cell;
    // generation validation must reject the restore before it reaches the grid.
    bridge.current = { generation: 'g2', capture: () => cell, restore };
    props(TopQueryStudio).onClose();
    commit();

    expect(trigger.focus).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
  });

  it('rejects a captured cell after an accepted g1 to g2 OPENED transition before close', () => {
    boot();
    const bridge = props(RecordTable).gridFocusBridgeRef;
    if (bridge === undefined) throw new Error('Grid focus bridge missing');
    const cell = { kind: 'data', sessionId: 'doc', generation: 'g1', ordinal: '7', columnId: status.id } as const;
    const restore = vi.fn();
    bridge.current = { generation: 'g1', capture: () => cell, restore };
    const trigger = new StudioElement();
    Object.assign(document, { activeElement: trigger });

    props(TopQueryStudio).onToggle();
    commit();

    deliverBroadcast('SOURCE_INVALIDATED', { reason: 'mtime' });
    props(WorkspaceHeader).onRebuild();
    const rebuild = last('REBUILD_INDEX');
    const nextSummary = { ...summary, snapshot: { ...summary.snapshot, generation: 'g2' } };
    // Exercise protocol-client generation advancement, then model the new grid
    // bridge while retaining the captured cell from the prior generation.
    deliver('OPENED', nextSummary, rebuild, 'g2', false);
    bridge.current = { generation: 'g2', capture: () => cell, restore };
    props(TopQueryStudio).onClose();
    commit();

    expect(props(TopQueryStudio).open).toBe(false);
    expect(restore).not.toHaveBeenCalled();
    expect(trigger.focus).not.toHaveBeenCalled();
  });

  it('does not focus a disconnected invoking trigger when no grid snapshot was captured', () => {
    boot();
    chooseWorkspaceTab('Timeline');
    const trigger = new StudioElement();
    Object.assign(document, { activeElement: trigger });
    props(TopQueryStudio).onToggle();
    commit();
    Object.assign(trigger, { isConnected: false });
    props(TopQueryStudio).onClose();
    commit();

    expect(props(TopQueryStudio).open).toBe(false);
    expect(trigger.focus).not.toHaveBeenCalled();
  });

  it('keeps one window message listener across state commits and retires the callback on cleanup', () => {
    const addListener = vi.spyOn(browser, 'addEventListener');
    const removeListener = vi.spyOn(browser, 'removeEventListener');
    boot();
    const waterfallView = () => {
      const view = renderedWorkspaceSurfaceProps?.waterfall?.view;
      if (view === undefined) throw new Error('Waterfall view was not rendered');
      return view;
    };
    expect(waterfallView().expanded).toBe(false);
    const messageAdds = () => addListener.mock.calls.filter(([type]) => type === 'message');
    expect(messageAdds()).toHaveLength(1);
    const subscribedCallbacks = messageAdds().map(([, listener]) => listener);
    const writesBeforeCleanup = sent.filter((request) => request.type === 'SET_WATERFALL_PREFERENCE').length;

    deliverBroadcast('WATERFALL_PREFERENCE', {
      preference: { version: 1, expanded: true }, revision: 1, persistence: 'saved',
    });
    expect(waterfallView().expanded).toBe(true);
    expect(messageAdds()).toHaveLength(1);
    expect(messageAdds().map(([, listener]) => listener)).toEqual(subscribedCallbacks);

    for (const slot of hooks.slots) (slot as Effect | undefined)?.cleanup?.();
    const messageRemoves = removeListener.mock.calls.filter(([type]) => type === 'message');
    expect(messageRemoves).toHaveLength(1);
    expect(messageRemoves.map(([, listener]) => listener)).toEqual(expect.arrayContaining(subscribedCallbacks));

    hooks.dirty = false;
    deliverBroadcast('WATERFALL_PREFERENCE', {
      preference: { version: 1, expanded: false }, revision: 2, persistence: 'saved',
    }, false);
    expect(hooks.dirty).toBe(false);
    expect(waterfallView().expanded).toBe(true);
    expect(sent.filter((request) => request.type === 'SET_WATERFALL_PREFERENCE'))
      .toHaveLength(writesBeforeCleanup);
    hooks.slots = []; hooks.layoutEffects = []; hooks.effects = [];
    addListener.mockRestore();
    removeListener.mockRestore();
  });

  it('uses committed splitter options and cancels the drag when its separator detaches', () => {
    boot();
    props(RecordTable).onSelect(props(RecordTable).rows[0]!.ref);
    commit();

    type SplitterProps = {
      ref: (instance: HTMLDivElement | null) => void;
      onPointerDown(event: { button: number; pointerId: number; clientX: number; currentTarget: {
        setPointerCapture(pointerId: number): void;
        releasePointerCapture(pointerId: number): void;
      } }): void;
      onKeyDown(event: { key: string; shiftKey: boolean; preventDefault(): void }): void;
    };
    const splitter = (): SplitterProps => {
      const found = elementByClassName('detail-splitter');
      if (found === undefined) throw new Error('Detail splitter missing');
      return found.props as SplitterProps;
    };
    const current = splitter();
    const preventDefault = vi.fn();
    current.onKeyDown({ key: 'ArrowLeft', shiftKey: false, preventDefault });
    commit();
    current.onKeyDown({ key: 'ArrowLeft', shiftKey: false, preventDefault });
    commit();
    const workspace = elementByClassName('workspace')?.props as { style?: Record<string, string> } | undefined;
    expect(workspace?.style?.['--detail-pane-width']).toBe('512px');

    const separator = { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() };
    const latest = splitter();
    latest.onPointerDown({ button: 0, pointerId: 7, clientX: 100, currentTarget: separator });
    expect(bodyClasses.has('is-resizing-detail')).toBe(true);
    latest.ref({} as HTMLDivElement);
    latest.ref(null);
    expect(separator.releasePointerCapture).toHaveBeenCalledWith(7);
    expect(bodyClasses.has('is-resizing-detail')).toBe(false);

    browser.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 7, clientX: 50 }));
    commit();
    const afterDetach = elementByClassName('workspace')?.props as { style?: Record<string, string> } | undefined;
    expect(afterDetach?.style?.['--detail-pane-width']).toBe('512px');
  });

  it.each(['pointerup', 'pointercancel'])('keeps detail through capture-first resize and cleans up on %s', finish => {
    boot();
    const selected = props(RecordTable).rows[0]!.ref;
    props(RecordTable).onSelect(selected); commit();
    const requestsBefore = [...sent];
    const separator = Object.assign(new StudioElement(), {
      setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(), parentElement: new StudioElement(),
    });
    const rendered = elementByClassName('detail-splitter')!.props as {
      'aria-controls': string;
      onPointerDown(event: { button: number; pointerId: number; clientX: number; currentTarget: typeof separator }): void;
    };
    separator.matchingSelectors.add('.detail-splitter[role="separator"]');
    separator.attributes.set('aria-controls', rendered['aria-controls']);
    detailBoundary = { contains: () => false, parentElement: separator.parentElement };

    // Replay document capture before React's separator target handler.
    for (const listener of [...(documentListeners.get('pointerdown') ?? [])]) {
      listener({ target: separator } as unknown as PointerEvent);
    }
    commit();
    expect(props(WorkspaceHeader).detailVisible).toBe(true);
    const current = elementByClassName('detail-splitter')!.props as typeof rendered;
    current.onPointerDown({ button: 0, pointerId: 7, clientX: 100, currentTarget: separator });
    commit();
    expect(bodyClasses.has('is-resizing-detail')).toBe(true);
    browser.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 7, clientX: 50 }));
    commit();
    const width = (): string | undefined => (elementByClassName('workspace')?.props as {
      style?: Record<string, string>;
    } | undefined)?.style?.['--detail-pane-width'];
    expect(width()).toBe('530px');
    expect(props(DetailDrawer).selectedRef).toEqual(selected);
    expect(sent).toEqual(requestsBefore);

    browser.dispatchEvent(Object.assign(new Event(finish), { pointerId: 7, clientX: 50 }));
    expect(separator.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(7);
    expect(bodyClasses.has('is-resizing-detail')).toBe(false);
    browser.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 7, clientX: 25 }));
    commit();
    expect(width()).toBe('530px');
    expect(props(DetailDrawer).selectedRef).toEqual(selected);
    expect(sent).toEqual(requestsBefore);
  });

  it.each(['owned left separator', 'missing controls', 'other controls', 'foreign shell'] as const)(
    'keeps detail open for %s during document capture', kind => {
      boot();
      const selected = props(RecordTable).rows[0]!.ref;
      props(RecordTable).onSelect(selected); commit();
      const shell = Object.assign(new StudioElement(), { contains: (target: unknown) => kind !== 'foreign shell' && target === detailBoundary });
      shell.matchingSelectors.add('.studio-shell');
      const target = Object.assign(new StudioElement(), { parentElement: shell });
      target.matchingSelectors.add('.studio-left-splitter[role="separator"]');
      if (kind !== 'missing controls') target.attributes.set('aria-controls', kind === 'other controls' ? 'other-drawer' : 'studio-drawer');
      detailBoundary = { contains: () => false };
      const requestsBefore = [...sent];
      for (const listener of [...(documentListeners.get('pointerdown') ?? [])]) listener({ target } as unknown as PointerEvent);
      commit();
      expect(props(WorkspaceHeader).detailVisible).toBe(true);
      expect(props(DetailDrawer).selectedRef).toEqual(selected);
      expect(sent).toEqual(requestsBefore);
    },
  );

  it.each(['ordinary outside', 'unrelated controls', 'other drawer', 'other parent', 'left pane'])(
    'keeps detail open from %s controls', kind => {
      boot();
      props(RecordTable).onSelect(props(RecordTable).rows[0]!.ref); commit();
      const parent = new StudioElement();
      const target = new StudioElement();
      target.parentElement = kind === 'other parent' ? new StudioElement() : parent;
      detailBoundary = { contains: () => false, parentElement: parent };
      if (kind !== 'ordinary outside') {
        target.attributes.set('aria-controls', kind === 'other drawer' ? 'other-detail' : 'record-detail');
      }
      if (kind === 'other drawer' || kind === 'other parent') {
        target.matchingSelectors.add('.detail-splitter[role="separator"]');
      }
      if (kind === 'left pane') target.matchingSelectors.add('.studio-left-splitter[role="separator"]');
      for (const listener of [...(documentListeners.get('pointerdown') ?? [])]) {
        listener({ target } as unknown as PointerEvent);
      }
      commit();
      expect(props(WorkspaceHeader).detailVisible).toBe(true);
    },
  );

  it('uses actual workspace width for overlay mode and keeps CSS on the layout marker', () => {
    boot();
    props(RecordTable).onSelect(props(RecordTable).rows[0]!.ref);
    commit();
    type WorkspaceProps = {
      ref: React.RefObject<HTMLDivElement | null>;
      style: Record<string, string>;
      'data-detail-layout': string;
    };
    const workspace = (): WorkspaceProps => elementByClassName('workspace')!.props as WorkspaceProps;
    const container = { clientWidth: 1200 };
    workspace().ref.current = container as HTMLDivElement;
    expect(accessibilityStyles).toMatch(/\.workspace\[data-detail-layout='overlay'\]\.has-drawer\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/su);
    expect(accessibilityStyles).toMatch(/\.workspace\[data-detail-layout='overlay'\]\s+\.detail-drawer\s*\{[^}]*position:\s*absolute;[^}]*width:\s*min\(520px,\s*92cqi\);/su);
    expect(accessibilityStyles).toMatch(/\.workspace\[data-detail-layout='overlay'\]\s+\.detail-splitter\s*\{[^}]*display:\s*none;/su);
    expect(accessibilityStyles).not.toMatch(/@media\s*\(max-width:\s*900px\)\s*\{/u);
    for (const width of [1200, 850, 1200, 800, 801, 900, 1098.4, 2000]) {
      container.clientWidth = width;
      browser.dispatchEvent(new Event('resize'));
      commit();
      // The narrow layout is an overlay geometry decision only. The record
      // inspector remains non-modal so the app shell and uncovered table stay
      // interactive while it is open.
      expect(props(DetailDrawer).modal).toBe(false);
      expect(props(DetailDrawer).focusScope?.current).toBe('doc:g1');
      expect(workspace()['data-detail-layout']).toBe(width <= 800 ? 'overlay' : 'docked');
      const displayed = Number.parseInt(workspace().style['--detail-pane-width']!, 10);
      const maximum = Math.floor(width) - 460 - 5;
      expect(displayed).toBe(Math.min(480, maximum));
      const splitter = elementByClassName('detail-splitter');
      if (width <= 800) {
        expect(splitter).toBeUndefined();
      } else {
        expect(width - displayed - 5).toBeGreaterThanOrEqual(460);
        expect(splitter?.props).toMatchObject({ 'aria-valuenow': displayed, 'aria-valuemax': maximum });
      }
    }
  });

  it('widens the Inspector beyond forty percent with matching pointer, keyboard and ARIA bounds', () => {
    boot();
    const selected = props(RecordTable).rows[0]!.ref;
    props(RecordTable).onSelect(selected); commit();
    const requestsBefore = [...sent];
    const workspace = (): { ref: React.RefObject<HTMLDivElement | null>; style: Record<string, string> } =>
      elementByClassName('workspace')!.props as { ref: React.RefObject<HTMLDivElement | null>; style: Record<string, string> };
    const container = { clientWidth: 1098.4 };
    workspace().ref.current = container as HTMLDivElement;
    browser.dispatchEvent(new Event('resize')); commit();
    type SeparatorProps = {
      onPointerDown(event: { button: number; pointerId: number; clientX: number; currentTarget: { setPointerCapture: ReturnType<typeof vi.fn> } }): void;
      onKeyDown(event: { key: string; shiftKey: boolean; preventDefault: ReturnType<typeof vi.fn> }): void;
    };
    const separator = (): SeparatorProps => elementByClassName('detail-splitter')!.props as SeparatorProps;
    const assertWidth = (width: number, max = 633): void => {
      expect(workspace().style['--detail-pane-width']).toBe(`${width}px`);
      expect(elementByClassName('detail-splitter')?.props).toMatchObject({
        'aria-valuemin': 320, 'aria-valuemax': max, 'aria-valuenow': width,
      });
    };
    assertWidth(480);
    separator().onPointerDown({ button: 0, pointerId: 7, clientX: 100, currentTarget: { setPointerCapture: vi.fn() } });
    browser.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 7, clientX: 0 })); commit();
    assertWidth(580);
    browser.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 7, clientX: -1000 })); commit();
    assertWidth(633);
    browser.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 7 }));
    const key = (value: string, shiftKey = false): void => {
      separator().onKeyDown({ key: value, shiftKey, preventDefault: vi.fn() }); commit();
    };
    key('ArrowRight'); assertWidth(617);
    key('ArrowLeft', true); assertWidth(633);
    container.clientWidth = 850;
    browser.dispatchEvent(new Event('resize')); commit();
    assertWidth(385, 385);
    container.clientWidth = 1098.4;
    browser.dispatchEvent(new Event('resize')); commit();
    assertWidth(633);
    key('Home'); assertWidth(320);
    key('End'); assertWidth(633);
    expect(props(DetailDrawer).selectedRef).toEqual(selected);
    expect(sent).toEqual(requestsBefore);
  });

  it('retains the Studio raw Inspector width across A-B-A runtime remounts before idle persistence', () => {
    let preferred: number | undefined;
    const preference = { read: () => preferred, write: (width: number) => { preferred = width; } };
    const container = { clientWidth: 870.4000244140625 };
    let runtime: ReturnType<typeof createStudioReaderRuntime> | undefined;
    const unmount = () => {
      for (const slot of hooks.slots) (slot as Effect | undefined)?.cleanup?.();
      runtime?.dispose();
      hooks.slots = []; hooks.layoutEffects = []; hooks.effects = []; hooks.cursor = 0; sent.length = 0;
    };
    const mount = (revision: number, name: string) => {
      unmount();
      const attached: StudioReaderAttached = { type: 'STUDIO_READER_ATTACHED', protocolVersion: 1, generation: 'a'.repeat(32),
        attachmentId: '00000000-0000-4000-8000-' + String(revision).padStart(12, '0'), navigationRevision: revision,
        source: { documentId: name, generation: name + '-generation', uri: 'file:///synthetic-' + name + '.jsonl', pageSize: 20 } };
      runtime = createStudioReaderRuntime(attached, wire => sent.push((wire as { payload: WebviewRequest }).payload), browser,
        { sessionsVisible: true, leftPaneControls: 'sessions-workbench-left', onToggleSessions: vi.fn() });
      appProps = { readerRuntime: runtime, detailWidthPreference: preference };
      commit();
      expect(renderedWorkspaceSurfaceProps!.state.selectedRef).toBeUndefined();
      const reply = (type: 'OPENED' | 'ROWS', payload: unknown, request: WebviewRequest) => {
        browser.dispatchEvent(new MessageEvent('message', { data: { type: 'STUDIO_READER_MESSAGE', protocolVersion: 1,
          generation: attached.generation, attachmentId: attached.attachmentId, navigationRevision: revision,
          payload: { protocolVersion: 1, direction: 'host-to-webview', type, documentId: name,
            generation: attached.source.generation, requestId: request.requestId, delivery: 'reply', payload } } })); commit();
      };
      reply('OPENED', { ...summary, snapshot: { ...summary.snapshot, documentId: name,
        generation: attached.source.generation, uri: attached.source.uri } }, last('READY'));
      const rows = page([status, prompt]);
      reply('ROWS', { ...rows, rows: rows.rows.map(row => ({ ...row, ref: { ...row.ref, generation: attached.source.generation } })) }, last('GET_ROWS'));
      (renderedWorkspaceSurfaceProps!.workspaceRef as { current: unknown }).current = container;
      browser.dispatchEvent(new Event('resize')); commit();
      expect(renderedWorkspaceSurfaceProps!.state.summary?.snapshot).toMatchObject({ documentId: name, generation: attached.source.generation });
      return runtime;
    };
    const a = mount(1, 'A');
    expect(renderedWorkspaceSurfaceProps!.displayedDetailWidth).toBe(405);
    props(RecordTable).onSelect(props(RecordTable).rows[0]!.ref); commit();
    const splitter = renderedWorkspaceSurfaceProps!.detailSplitter;
    splitter.onPointerDown({ button: 0, pointerId: 7, clientX: 100, currentTarget: { setPointerCapture: vi.fn() } } as unknown as React.PointerEvent<HTMLDivElement>);
    browser.dispatchEvent(Object.assign(new Event('pointermove'), { pointerId: 7, clientX: 177 })); commit();
    browser.dispatchEvent(Object.assign(new Event('pointerup'), { pointerId: 7 }));
    expect(renderedWorkspaceSurfaceProps!.displayedDetailWidth).toBe(328);
    expect(a.api.getState()?.detailWidth).not.toBe(328); // No idle save has run.
    props(AppShell).onOpenQuery(); commit();
    props(TopQueryStudio).queryControls.onSearchChange('A private query'); commit();
    mount(2, 'B');
    expect(renderedWorkspaceSurfaceProps!.displayedDetailWidth).toBe(328);
    expect(renderedWorkspaceSurfaceProps!.state).toMatchObject({ query: '', detailWidth: 328 });
    expect(renderedWorkspaceSurfaceProps!.state.selectedRef?.generation).toBe('B-generation');
    container.clientWidth = 780; browser.dispatchEvent(new Event('resize')); commit();
    expect(renderedWorkspaceSurfaceProps!.displayedDetailWidth).toBe(320);
    expect(preferred).toBe(328);
    container.clientWidth = 870.4000244140625; browser.dispatchEvent(new Event('resize')); commit();
    expect(renderedWorkspaceSurfaceProps!.displayedDetailWidth).toBe(328);
    renderedWorkspaceSurfaceProps!.detailSplitter.onKeyDown({ key: 'ArrowLeft', shiftKey: false, preventDefault: vi.fn() } as unknown as React.KeyboardEvent<HTMLDivElement>); commit();
    mount(3, 'A');
    expect(renderedWorkspaceSurfaceProps!.state).toMatchObject({ query: '', detailWidth: 344 });
    expect(renderedWorkspaceSurfaceProps!.displayedDetailWidth).toBe(344);
    expect(renderedWorkspaceSurfaceProps!.state.selectedRef?.generation).toBe('A-generation');
    container.clientWidth = 1200; browser.dispatchEvent(new Event('resize')); commit();
    renderedWorkspaceSurfaceProps!.detailSplitter.onKeyDown({ key: 'End', shiftKey: false, preventDefault: vi.fn() } as unknown as React.KeyboardEvent<HTMLDivElement>); commit();
    expect(preferred).toBe(735);
    container.clientWidth = 870.4000244140625; browser.dispatchEvent(new Event('resize')); commit();
    expect(renderedWorkspaceSurfaceProps!.displayedDetailWidth).toBe(405);
    mount(4, 'B');
    expect(renderedWorkspaceSurfaceProps!.state.detailWidth).toBe(735);
    expect(renderedWorkspaceSurfaceProps!.displayedDetailWidth).toBe(405);
    container.clientWidth = 1200; browser.dispatchEvent(new Event('resize')); commit();
    expect(renderedWorkspaceSurfaceProps!.displayedDetailWidth).toBe(735);
    renderedWorkspaceSurfaceProps!.onDetailDoubleClick(); commit();
    expect(preferred).toBe(480);
    unmount();
  });

  it('publishes the next generation to the Inspector focus owner while OPENED removes the Inspector', () => {
    boot();
    props(RecordTable).onSelect(props(RecordTable).rows[0]!.ref);
    commit();
    const focusScope = props(DetailDrawer).focusScope;
    expect(focusScope?.current).toBe('doc:g1');
    deliverBroadcast('SOURCE_INVALIDATED', { reason: 'mtime' });
    props(WorkspaceHeader).onRebuild();
    const rebuild = last('REBUILD_INDEX');
    deliver('OPENED', { ...summary, snapshot: { ...summary.snapshot, generation: 'g2' } }, rebuild, 'g2');
    expect(componentCount(tree, DetailDrawer)).toBe(0);
    expect(focusScope?.current).toBe('doc:g2');
  });

  it('toggles the V3 Agent Sessions drawer without opening the old Navigator', () => {
    boot();
    const toggle = props(WorkspaceHeader).onToggleSessions;
    toggle();
    toggle();
    commit();
    expect(props(AppShell).activeDrawer).toBe('none');
    toggle(); commit();
    expect(props(AppShell).activeDrawer).toBe('sessions');
    expect(props(WorkspaceHeader).sessionsVisible).toBe(true);
    expect(sent.some((request) => request.type === 'OPEN_SESSION_NAVIGATOR')).toBe(false);
  });

  it('retains embedded detail while hidden, cancels late hydration and resumes an interrupted record view', () => {
    let actions!: StudioInspectorActions;
    const openRecord = vi.fn();
    appProps = { studioInspector: { recordHost: null, tabsHost: null, recordVisible: true, sessionSelected: false,
      register: value => { actions = value; return () => {}; }, openRecord, close: vi.fn(), selectRecord: vi.fn(), selectSession: vi.fn() } };
    boot();
    props(RecordTable).onSelect(props(RecordTable).rows[0]!.ref); commit();
    expect(openRecord).toHaveBeenCalledTimes(1);
    const initial = last('GET_DETAIL');
    actions.close(); appProps.studioInspector = { ...appProps.studioInspector!, recordVisible: false, sessionSelected: true }; commit();
    expect(cancels(initial.requestId)).toBe(true);
    deliver('DETAIL', { ref: initial.payload.ref, rawPreview: '{"late":true}', rawComplete: true, value: { late: true }, problems: [] }, initial);
    expect(props(DetailDrawer).detail).toBeUndefined();
    expect(props(DetailDrawer).loading).toBe(false);
    expect(componentCount(tree, DetailDrawer)).toBe(1);
    const rowsBefore = rowRequests().length;
    const countBefore = sent.filter(request => request.type === 'GET_DETAIL').length;
    vi.advanceTimersByTime(1000); commit();
    expect(sent.filter(request => request.type === 'GET_DETAIL')).toHaveLength(countBefore);
    appProps.studioInspector = { ...appProps.studioInspector!, recordVisible: true, sessionSelected: false };
    actions.open(); commit();
    const resumed = last('GET_DETAIL');
    expect(resumed.requestId).not.toBe(initial.requestId);
    expect(resumed.payload.ref).toEqual(initial.payload.ref);
    deliver('DETAIL', { ref: resumed.payload.ref, rawPreview: '{"nested":{"leaf":1}}', rawComplete: true, value: { nested: { leaf: 1 } }, problems: [] }, resumed);
    props(DetailDrawer).onTabChange('raw'); commit();
    const retained = props(DetailDrawer).detail;
    actions.close(); appProps.studioInspector = { ...appProps.studioInspector!, recordVisible: false }; commit();
    expect(props(DetailDrawer).detail).toBe(retained);
    expect(props(DetailDrawer).activeTab).toBe('raw');
    appProps.studioInspector = { ...appProps.studioInspector!, recordVisible: true }; actions.open(); commit();
    expect(props(DetailDrawer).detail).toBe(retained);
    expect(props(DetailDrawer).canNavigateNext).toBe(true);
    expect(rowRequests()).toHaveLength(rowsBefore);
    expect(last('GET_DETAIL').requestId).toBe(resumed.requestId);
    expect(documentListeners.get('pointerdown')?.size ?? 0).toBe(0);
    expect(props(WorkspaceHeader).shellLayoutControls).toBe(false);
  });

  it('pauses only record SOURCE_UPDATING recovery while Session info is visible and resumes its current intent', () => {
    const browserTimers = browser as typeof browser & Pick<typeof globalThis, 'setTimeout' | 'clearTimeout'>;
    const timer = vi.spyOn(browserTimers, 'setTimeout').mockImplementation(globalThis.setTimeout);
    const clearTimer = vi.spyOn(browserTimers, 'clearTimeout').mockImplementation(globalThis.clearTimeout);
    try {
    appProps = { studioInspector: { recordHost: null, tabsHost: null, recordVisible: true, sessionSelected: false,
      register: () => () => {}, openRecord: vi.fn(), close: vi.fn(), selectRecord: vi.fn(), selectSession: vi.fn() } };
    boot();
    props(RecordTable).onSelect(props(RecordTable).rows[0]!.ref); commit();
    const request = last('GET_DETAIL');
    deliver('ERROR', { code: 'SOURCE_UPDATING', message: 'Synthetic update', recoverable: true }, request);
    expect(renderedWorkspaceSurfaceProps!.state.error?.code).toBe('SOURCE_UPDATING');
    expect(renderedWorkspaceSurfaceProps!.state.detailOpen).toBe(true);
    const before = sent.filter(item => item.type === 'GET_DETAIL').length;
    const rowsBefore = rowRequests().length;
    appProps.studioInspector = { ...appProps.studioInspector!, recordVisible: false, sessionSelected: true }; commit();
    vi.advanceTimersByTime(1000); commit();
    expect(sent.filter(item => item.type === 'GET_DETAIL')).toHaveLength(before);
    expect(rowRequests()).toHaveLength(rowsBefore);
    appProps.studioInspector = { ...appProps.studioInspector!, recordVisible: true, sessionSelected: false }; commit();
    vi.advanceTimersByTime(500); commit();
    expect(sent.filter(item => item.type === 'GET_DETAIL')).toHaveLength(before + 1);
    expect(last('GET_DETAIL').payload.ref).toEqual(request.payload.ref);
    expect(rowRequests()).toHaveLength(rowsBefore);
    } finally { timer.mockRestore(); clearTimer.mockRestore(); }
  });

  it('opens, closes and reopens the last selected detail with deterministic toggle parity', () => {
    boot();
    const rows = props(RecordTable).rows;
    const first = rows[0]!.ref;
    const second = rows[1]!.ref;
    props(RecordTable).onSelect(first);
    commit();
    expect(props(DetailDrawer).selectedRef).toEqual(first);

    props(DetailDrawer).onClose(); commit();
    expect(props(WorkspaceHeader).detailVisible).toBe(false);
    const toggle = props(WorkspaceHeader).onToggleDetail;
    toggle();
    toggle();
    commit();
    expect(props(WorkspaceHeader).detailVisible).toBe(false);
    toggle(); commit();
    expect(props(WorkspaceHeader).detailVisible).toBe(true);
    expect(last('GET_DETAIL').payload.ref).toEqual(first);

    expect(props(DetailDrawer).canNavigatePrevious).toBe(false);
    expect(props(DetailDrawer).canNavigateNext).toBe(true);
    props(DetailDrawer).onNavigateNext?.(); commit();
    expect(props(DetailDrawer).selectedRef).toEqual(second);
    expect(last('GET_DETAIL').payload.ref).toEqual(second);
    props(DetailDrawer).onNavigatePrevious?.(); commit();
    expect(props(DetailDrawer).selectedRef).toEqual(first);
  });

  it('keeps detail open between row pointer down and selection, then closes via its explicit control', () => {
    boot();
    const rows = props(RecordTable).rows;
    const first = rows[0]!.ref;
    const second = rows[1]!.ref;
    const inside = new StudioElement();
    const outside = new StudioElement();
    const toggle = new StudioElement();
    const insideNode = inside as unknown as Node;
    const toggleNode = toggle as unknown as Node;
    detailBoundary = { contains: (target) => target === insideNode };
    detailToggleBoundary = { contains: (target) => target === toggleNode };
    props(RecordTable).onSelect(first); commit();
    const pointerDown = ({ target }: { target: StudioElement }): void => {
      for (const listener of documentListeners.get('pointerdown') ?? []) listener({ target } as unknown as PointerEvent);
    };

    pointerDown({ target: inside }); commit();
    expect(props(WorkspaceHeader).detailVisible).toBe(true);
    pointerDown({ target: toggle }); commit();
    expect(props(WorkspaceHeader).detailVisible).toBe(true);
    pointerDown({ target: outside }); commit();
    expect(props(WorkspaceHeader).detailVisible).toBe(true);

    props(RecordTable).onSelect(second); commit();
    expect(props(WorkspaceHeader).detailVisible).toBe(true);
    expect(props(DetailDrawer).selectedRef).toEqual(second);
    props(DetailDrawer).onClose(); commit();
    expect(props(WorkspaceHeader).detailVisible).toBe(false);
  });

  it('keeps detail selection and the query draft through independent command-surface interactions', () => {
    boot();
    const selected = props(RecordTable).rows[0]!.ref;
    props(RecordTable).onSelect(selected); commit();
    props(AppShell).onOpenQuery(); commit();
    props(TopQueryStudio).queryControls.onSearchChange('keep draft'); commit();
    props(WorkspaceHeader).onToggleSessions(); commit();
    expect(props(AppShell).activeDrawer).toBe('sessions');
    const readerRequests = (): WebviewRequest[] => sent.filter((message) =>
      message.type === 'GET_ROWS' || message.type === 'GET_DETAIL' || message.type === 'CANCEL');
    const requestsBefore = readerRequests();
    const pointerOn = (selector: string): void => {
      const target = new StudioElement();
      target.matchingSelectors.add(selector);
      const event = { target, stopPropagation: vi.fn(), preventDefault: vi.fn() };
      for (const listener of documentListeners.get('pointerdown') ?? []) {
        listener(event as unknown as PointerEvent);
      }
      commit();
      expect(props(WorkspaceHeader).detailVisible).toBe(true);
      expect(props(DetailDrawer).selectedRef).toEqual(selected);
      expect(props(TopQueryStudio).queryControls.query).toBe('keep draft');
      expect(event.stopPropagation).not.toHaveBeenCalled();
      expect(event.preventDefault).not.toHaveBeenCalled();
    };

    pointerOn('#studio-drawer');
    props(AppShell).onCloseDrawer(); commit();
    expect(props(AppShell).activeDrawer).toBe('none');
    pointerOn('.workspace-header');
    props(WorkspaceHeader).onToggleSessions(); commit();
    expect(props(AppShell).activeDrawer).toBe('sessions');
    pointerOn('.studio-rail');
    props(AppShell).onToggleDrawer('history'); commit();
    expect(props(AppShell).activeDrawer).toBe('history');
    pointerOn('.studio-query-slot');
    pointerOn('[data-query-studio]');
    pointerOn('[data-query-studio-toggle]');
    pointerOn('.table-query-toolbar');
    expect(readerRequests()).toEqual(requestsBefore);

    props(AppShell).workspace!.activate('document'); commit();
    const readerBackground = new StudioElement();
    for (const listener of [...(documentListeners.get('pointerdown') ?? [])]) {
      listener({ target: readerBackground } as unknown as PointerEvent);
    }
    commit();
    expect(props(WorkspaceHeader).detailVisible).toBe(true);
    expect(props(DetailDrawer).selectedRef).toEqual(selected);
    expect(props(TopQueryStudio).queryControls.query).toBe('keep draft');
  });

  it.each(['sessions', 'history', 'import', 'diagnostics'] as const)('binds the actual left pane glyph and layout click to the %s route', route => {
    boot();
    props(RecordTable).onSelect(props(RecordTable).rows[0]!.ref); commit();
    const detail = props(DetailDrawer).selectedRef;
    props(AppShell).onToggleDrawer(route); commit();
    expect(props(AppShell).activeDrawer).toBe(route);
    expect(props(WorkspaceHeader).sessionsVisible).toBe(route === 'sessions');
    props(WorkspaceHeader).onToggleSessions(); commit();
    expect(props(AppShell).activeDrawer).toBe(route === 'sessions' ? 'none' : 'sessions');
    expect(props(WorkspaceHeader).sessionsVisible).toBe(route !== 'sessions');
    expect(props(WorkspaceHeader).detailVisible).toBe(true);
    expect(props(DetailDrawer).selectedRef).toEqual(detail);
    props(AppShell).workspace!.activate('sessions'); commit();
    expect(props(AppShell).activeDrawer).toBe(route === 'sessions' ? 'none' : 'sessions');
    props(AppShell).onToggleDrawer('history'); commit();
    deliverBroadcast('OPEN_EMBEDDED_SESSIONS', { version: 1 });
    expect(props(AppShell).activeDrawer).toBe('sessions');
    expect(props(WorkspaceHeader).sessionsVisible).toBe(true);
    props(AppShell).onCloseDrawer(); commit();
    expect(props(WorkspaceHeader).sessionsVisible).toBe(false);
    deliverBroadcast('OPEN_EMBEDDED_SESSIONS', { version: 1 });
    expect(props(AppShell).activeDrawer).toBe('sessions');
  });

  it('switches the left pane from Query to Sessions while preserving the reader and draft', () => {
    boot(); props(AppShell).onOpenQuery(); commit();
    props(TopQueryStudio).queryControls.onSearchChange('keep pane draft'); commit();
    expect(props(AppShell).activeDrawer).toBe('none');
    expect(props(TopQueryStudio).placement).toBe('docked');
    expect(props(TopQueryStudio).open).toBe(true);
    expect(props(AppShell).workspace).toMatchObject({ active: 'query', documentVisible: true });
    expect(props(WorkspaceHeader).sessionsVisible).toBe(false);
    expect(props(WorkspaceHeader).leftPaneControls).toBe('studio-drawer');
    props(WorkspaceHeader).onToggleSessions(); commit();
    expect(props(TopQueryStudio)).toMatchObject({ open: true, suspended: true });
    expect(props(AppShell).workspace).toMatchObject({ active: 'document', documentVisible: true });
    expect(props(AppShell).activeDrawer).toBe('sessions');
    expect(props(WorkspaceHeader).sessionsVisible).toBe(true);
    props(AppShell).onOpenQuery(); commit();
    expect(props(TopQueryStudio).queryControls.query).toBe('keep pane draft');
  });

  it('keeps the explicit left Navigator owner and current catalog page through right activation and every close mode', () => {
    persisted = { studioActiveDrawer: 'sessions', studioLeftPaneWidth: 388 };
    boot();
    const rows = sessionDrawer().rows;
    const treeRequests = (): WebviewRequest[] => sent.filter(message => message.type === 'SESSIONS_REQUEST'
      && (message.payload.type === 'attention' || message.payload.type === 'list'));
    const before = treeRequests();
    props(AppShell).workspace!.activate('collections'); commit();
    props(AppShell).workspace!.dispatchTab({ type: 'close', route: 'collections', mode: 'current' }); commit();
    props(AppShell).workspace!.dispatchTab({ type: 'close', route: 'previews', mode: 'others' }); commit();
    props(AppShell).workspace!.dispatchTab({ type: 'close', route: 'previews', mode: 'all' }); commit();
    expect(props(AppShell).workspace).toMatchObject({ active: null, routes: [] });
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'sessions', initialLeftPaneWidth: 388 });
    expect(props(WorkspaceHeader).sessionsVisible).toBe(true);
    expect(sessionDrawer().treeVisible).toBe(true);
    expect(sessionDrawer().rows).toBe(rows);
    expect(treeRequests()).toEqual(before);
    expect(persisted).toMatchObject({ studioActiveDrawer: 'sessions', studioLeftPaneWidth: 388,
      studioWorkspaceTabState: { version: 1, opened: [], pinned: [], active: null } });
    props(AppShell).onOpenQuery(); commit();
    expect(props(AppShell).activeDrawer).toBe('sessions');
    expect(props(TopQueryStudio)).toMatchObject({ open: true, suspended: false });
    expect(treeRequests()).toEqual(before);
  });

  it('accepts held right collection reads and action receipts across independent left open and close', () => {
    Object.assign(document, { visibilityState: 'visible' });
    boot();
    props(AppShell).workspace!.activate('collections'); commit();
    sessionDrawer().onScope?.({ provider: 'codex', sourceId: 'selected-source', sort: 'title' }); commit();
    sessionDrawer().onCollectionList?.('held-collection'); commit();
    const read = last('SESSIONS_REQUEST');
    const attentionBefore = sent.filter(message => message.type === 'SESSIONS_REQUEST' && message.payload.type === 'attention').length;
    props(AppShell).onToggleDrawer('sessions'); commit();
    props(AppShell).onToggleDrawer('sessions'); commit();
    expect(props(AppShell).workspace?.active).toBe('collections');
    expect(cancels(read.requestId)).toBe(false);
    expect(sent.filter(message => message.type === 'SESSIONS_REQUEST' && message.payload.type === 'attention')).toHaveLength(attentionBefore);
    deliver('SESSIONS_RESULT', { version: 1, revision: read.payload.revision, type: 'collections', metadataRevision: '42',
      collections: [{ collectionId: 'held-collection', displayName: 'Held collection', entryCount: 1 }],
      entries: [{ entryId: 'held-entry', collectionId: 'held-collection', referenceKind: 'file', available: false }] }, read);
    expect(sessionDrawer().collections).toMatchObject({ busy: false, metadataRevision: '42', selectedCollectionId: 'held-collection' });
    expect(sessionDrawer().collections?.entries.map(entry => entry.entryId)).toEqual(['held-entry']);
    sessionDrawer().onCollectionMutation?.({ action: 'createCollection', displayName: 'One mutation' }); commit();
    const action = last('SESSIONS_REQUEST');
    props(AppShell).onToggleDrawer('sessions'); commit();
    props(AppShell).onToggleDrawer('sessions'); commit();
    expect(cancels(action.requestId)).toBe(false);
    deliver('SESSIONS_RESULT', { version: 1, revision: action.payload.revision, type: 'done', outcome: 'cancelled' }, action);
    expect(sessionDrawer().collections).toMatchObject({ busy: false, status: 'Collection action: cancelled.' });
    expect(sent.filter(message => message.type === 'SESSIONS_REQUEST' && message.payload.type === 'collection-mutate')).toHaveLength(1);
  });

  it('retains Query draft independently from material history and the reader', () => {
    boot(); props(AppShell).onOpenQuery(); commit();
    props(TopQueryStudio).queryControls.onSearchChange('keep floating draft'); commit();
    expect(props(WorkspaceHeader).sessionsVisible).toBe(false);
    props(AppShell).onToggleDrawer('history'); commit();
    expect(props(WorkspaceHeader).sessionsVisible).toBe(false);
    props(WorkspaceHeader).onToggleSessions(); commit();
    expect(props(AppShell).activeDrawer).toBe('sessions');
    expect(props(TopQueryStudio).open).toBe(true);
    expect(props(TopQueryStudio).queryControls.query).toBe('keep floating draft');
  });

  it.each(['new', 'hidden-restored'] as const)('commits the intended Sessions shell first for a %s navigation target before READY replies', target => {
    Object.assign(document, { visibilityState: 'visible' });
    document.body.dataset.generation = summary.snapshot.generation;
    persisted = target === 'new' ? undefined : {
      studioActiveDrawer: 'history', studioLeftPaneWidth: 410,
      query: 'target document draft', detailWidth: 510, detailTab: 'raw',
    };
    const presentation = { section: 'sessions', leftPaneWidth: 388,
      scope: { provider: 'codex', sourceId: 'source', sort: 'activity' } };
    document.body.dataset.sessionNavigation = JSON.stringify({ intentId: 'navigation-1', expiresAt: Date.now() + 5_000,
      documentId: 'doc', generation: summary.snapshot.generation, presentation });
    const frames: Array<{ drawer: string; width: number | undefined }> = [];
    observeShellRender = () => frames.push({ drawer: props(AppShell).activeDrawer, width: props(AppShell).initialLeftPaneWidth });
    commit();
    expect.soft(frames[0]).toEqual({ drawer: 'sessions', width: 388 });
    expect(sent.some(request => request.type === 'READY')).toBe(true);
    const ready = last('READY');
    expect(ready).toMatchObject({ documentId: 'doc', generation: summary.snapshot.generation });
    expect(sessionDrawer()).toMatchObject({ catalogState: 'loading', scope: presentation.scope, sources: [], rows: [] });
    expect(catalogRequests()).toHaveLength(0);
    deliver('OPENED', summary, ready);
    const firstPageRequest = catalogRequests()[0]!;
    expect(firstPageRequest).toMatchObject({ documentId: 'doc', generation: 'g1', payload: { scope: presentation.scope } });
    expect(persisted?.studioConsumedNavigationId).toBeUndefined();
    deliverBroadcast('OPEN_EMBEDDED_SESSIONS', { version: 1, presentation, intentId: 'navigation-1' });
    expect(persisted).toMatchObject({ studioActiveDrawer: 'sessions', studioLeftPaneWidth: 388, studioConsumedNavigationId: 'navigation-1' });
    expect(catalogRequests()).toEqual([firstPageRequest]);
    expect(sessionDrawer().catalogState).toBe('loading');
    expect(frames.at(-1)).toEqual({ drawer: 'sessions', width: 388 });
    expect.soft(frames).toEqual(frames.map(() => ({ drawer: 'sessions', width: 388 })));
    if (target === 'hidden-restored') {
      expect(renderedWorkspaceSurfaceProps!.state).toMatchObject({ query: 'target document draft', detailWidth: 510, detailTab: 'raw', summary });
      expect(renderedWorkspaceSurfaceProps!.state.selectedRef).toBeUndefined();
    }
    if (firstPageRequest.type !== 'SESSIONS_REQUEST') throw new Error('Expected a Sessions catalog request');
    const source = { sourceId: 'source', label: 'Authorized target catalog', provider: 'codex', generation: 'catalog-1',
      count: 1, status: 'cached', hasMore: false,
      reference: { providerId: 'codex', sourceId: 'source', nativeId: '@source', referenceKind: 'source' } } as const;
    const row = { sourceId: 'source', nativeId: 'local-session', generation: 'catalog-1', providerId: 'codex',
      label: 'Authorized target session', kind: 'session', hasChildren: false } as const;
    const reply = { version: 1, type: 'page', revision: firstPageRequest.payload.revision, enabled: true, sources: [source], rows: [row] } as const;
    deliver('SESSIONS_RESULT', reply, firstPageRequest);
    expect(sessionDrawer()).toMatchObject({ catalogState: 'known', sources: [source], rows: [row] });
    const selected = { sourceId: row.sourceId, generation: row.generation, nativeId: row.nativeId };
    sessionDrawer().onAction({ type: 'open', selected }); commit();
    const openRequest = last('SESSIONS_REQUEST');
    expect(openRequest.payload).toMatchObject({ type: 'open', selected });
    expect(sessionDrawer()).toMatchObject({ busy: false, catalogState: 'known', sources: [source], rows: [row] });
    deliver('SESSIONS_RESULT', { version: 1, type: 'done', revision: reply.revision, outcome: 'accepted' }, openRequest);
    expect(sessionDrawer()).toMatchObject({ busy: false, catalogState: 'known', sources: [source], rows: [row] });
    expect(props(AppShell).activeDrawer).toBe('sessions');
    expect(catalogRequests()).toEqual([firstPageRequest]);
    deliverBroadcast('SESSIONS_CHANGED', { version: 1 });
    expect(sessionDrawer()).toMatchObject({ catalogState: 'loading', sources: [], rows: [] });
    deliver('SESSIONS_RESULT', reply, firstPageRequest);
    expect(sessionDrawer().rows).toEqual([]);
    const recheck = catalogRequests().at(-1)!;
    if (recheck.type !== 'SESSIONS_REQUEST') throw new Error('Expected a replacement catalog request');
    expect(recheck.requestId).not.toBe(firstPageRequest.requestId);
    deliver('SESSIONS_RESULT', { ...reply, revision: recheck.payload.revision, sources: [], rows: [] }, recheck);
    expect(sessionDrawer()).toMatchObject({ catalogState: 'known', sources: [], rows: [], status: expect.stringContaining('Reconnect') });
  });

  it('requests the opened session’s later page only after the target ticket is confirmed', () => {
    Object.assign(document, { visibilityState: 'visible' });
    document.body.dataset.generation = summary.snapshot.generation;
    const selected = { sourceId: 'source', generation: 'catalog-1', nativeId: 'page-two-session' };
    const tree = { cursors: [null, 'page-two'], branches: { 'provider:codex': true },
      anchor: { id: JSON.stringify(['session', 'codex', selected.sourceId, selected.nativeId]), offset: -8 } };
    const shell = { section: 'sessions', leftPaneWidth: 388, scope: { provider: 'all', sourceId: 'source', sort: 'title' } };
    const presentation = { ...shell, tree: { ...tree, selected } };
    document.body.dataset.sessionNavigation = JSON.stringify({ intentId: 'later-page', expiresAt: Date.now() + 5_000,
      documentId: 'doc', generation: summary.snapshot.generation, presentation: shell });
    commit();
    expect.soft(props(AppShell).activeDrawer).toBe('sessions');
    deliver('OPENED', summary, last('READY'));
    expect(catalogRequests().some(request => 'cursor' in request.payload)).toBe(false);
    deliverBroadcast('OPEN_EMBEDDED_SESSIONS', { version: 1, presentation, intentId: 'later-page' });
    expect(catalogRequests().at(-1)).toMatchObject({ payload: { type: 'list', scope: presentation.scope, cursor: 'page-two' } });
    const request = catalogRequests().at(-1)!;
    if (request.type !== 'SESSIONS_REQUEST') throw new Error('Expected the second page request');
    const source = { sourceId: 'source', label: 'Codex', provider: 'codex', generation: selected.generation,
      count: 201, status: 'cached', hasMore: false,
      reference: { providerId: 'codex', sourceId: 'source', nativeId: '@source', referenceKind: 'source' } } as const;
    const row = { ...selected, providerId: source.provider, label: 'Page two session', kind: 'session', hasChildren: false } as const;
    deliver('SESSIONS_RESULT', { version: 1, type: 'page', revision: request.payload.revision, enabled: true, sources: [source], rows: [row] }, request);
    expect(sessionDrawer()).toMatchObject({ rows: [row], hasPrevious: true, currentSession: selected,
      treeRestoration: { key: 'later-page', tree } });
  });

  it.each(['input', 'scope', 'missing-row', 'generation', 'refused', 'timeout'] as const)(
    'retires a pending Sessions viewport on %s without restoring a stale anchor', outcome => {
      Object.assign(document, { visibilityState: 'visible' });
      document.body.dataset.generation = summary.snapshot.generation;
      const selected = { sourceId: 'source', generation: 'catalog-1', nativeId: 'page-two-session' };
      const shell = { section: 'sessions', leftPaneWidth: 388, scope: { provider: 'all', sourceId: 'source', sort: 'title' } };
      const tree = { selected, cursors: [null, 'page-two'], branches: { 'provider:codex': true },
        anchor: { id: 'selected-row', offset: -8 } };
      document.body.dataset.sessionNavigation = JSON.stringify({ intentId: 'later-page', expiresAt: Date.now() + 10_000,
        documentId: 'doc', generation: summary.snapshot.generation, presentation: shell, treePending: true });
      commit();
      expect(sessionDrawer().treeRestoring).toBe(true);
      deliver('OPENED', summary, last('READY'));
      deliverBroadcast('OPEN_EMBEDDED_SESSIONS', { version: 1, presentation: { ...shell, tree }, intentId: 'later-page' });
      const request = catalogRequests().at(-1)!;
      if (request.type !== 'SESSIONS_REQUEST') throw new Error('Expected the second page request');
      if (outcome === 'input') {
        sessionDrawer().onTreeInteraction?.(); commit();
        vi.advanceTimersByTime(5_000); commit();
        expect(sessionDrawer().status).toBeUndefined();
      }
      if (outcome === 'scope') { sessionDrawer().onScope({ provider: 'claude', sort: 'activity' }); commit(); }
      if (outcome === 'timeout') { vi.advanceTimersByTime(5_000); commit(); }
      if (outcome === 'refused') {
        deliver('SESSIONS_RESULT', { version: 1, type: 'done', revision: request.payload.revision, outcome: 'stale' }, request);
      } else {
        const source = { sourceId: 'source', label: 'Codex', provider: 'codex',
          generation: outcome === 'generation' ? 'catalog-2' : 'catalog-1', count: 201, status: 'cached', hasMore: false,
          reference: { providerId: 'codex', sourceId: 'source', nativeId: '@source', referenceKind: 'source' } } as const;
        const row = { ...selected, generation: source.generation, providerId: source.provider, label: 'Page two session', kind: 'session', hasChildren: false } as const;
        deliver('SESSIONS_RESULT', { version: 1, type: 'page', revision: request.payload.revision, enabled: true,
          sources: [source], rows: outcome === 'missing-row' ? [] : [row] }, request);
      }
      expect(sessionDrawer().treeRestoring).toBe(false);
      expect(sessionDrawer().treeRestoration).toBeUndefined();
      if (outcome === 'scope') expect(sessionDrawer().scope.provider).toBe('claude');
      if (outcome === 'input' || outcome === 'timeout') expect(sessionDrawer().currentSession).toEqual(selected);
      if (outcome === 'generation' || outcome === 'missing-row' || outcome === 'refused') {
        expect(sessionDrawer().currentSession).toBeUndefined();
        expect(sessionDrawer().status).toMatch(/previous Sessions page|no longer on/);
      }
    },
  );

  it('releases provisional tree loading at its original expiry without accepting the retired ticket', () => {
    const presentation = { section: 'sessions', leftPaneWidth: 388, scope: { provider: 'codex', sourceId: 'source', sort: 'activity' } };
    document.body.dataset.sessionNavigation = JSON.stringify({ intentId: 'retired-tree', expiresAt: Date.now() + 100,
      documentId: 'doc', generation: document.body.dataset.generation, presentation, treePending: true });
    commit();
    expect(sessionDrawer().treeRestoring).toBe(true);
    vi.advanceTimersByTime(100); commit();
    expect(sessionDrawer().treeRestoring).toBe(false);
    expect(persisted?.studioConsumedNavigationId).toBeUndefined();
  });

  it.each(['consumed', 'expired', 'wrong-document', 'wrong-generation', 'wrong-epoch', 'extra-state'] as const)(
    'restores ordinary target preferences when an HTML seed is %s', kind => {
      persisted = { studioActiveDrawer: 'history', studioLeftPaneWidth: 421, query: 'target only',
        detailWidth: 518, detailTab: 'raw', ...(kind === 'consumed' ? { studioConsumedNavigationId: 'navigation-1' } : {}) };
      const seed = { intentId: 'navigation-1', expiresAt: Date.now() + (kind === 'expired' ? 0 : 5_000),
        documentId: kind === 'wrong-document' ? 'other' : 'doc', generation: kind === 'wrong-generation' ? 'g0' : 'bootstrap',
        ...(kind === 'wrong-epoch' ? { epoch: 1 } : {}),
        presentation: { section: 'sessions', leftPaneWidth: 388, scope: { provider: 'codex', sourceId: 'source', sort: 'activity' },
          ...(kind === 'extra-state' ? { query: 'origin' } : {}) } };
      document.body.dataset.sessionNavigation = JSON.stringify(seed);
      commit();
      expect(props(AppShell)).toMatchObject({ activeDrawer: 'history', initialLeftPaneWidth: 421 });
      expect(renderedWorkspaceSurfaceProps!.state).toMatchObject({ query: 'target only', detailTab: 'raw', detailWidth: 518 });
      deliver('OPENED', summary, last('READY'));
      if (kind === 'consumed') deliverBroadcast('OPEN_EMBEDDED_SESSIONS', {
        version: 1, intentId: seed.intentId, presentation: seed.presentation,
      });
      expect(props(AppShell)).toMatchObject({ activeDrawer: 'history', initialLeftPaneWidth: 421 });
    },
  );

  it.each(['revoked', 'different-generation', 'expired-confirmation'] as const)(
    'keeps saved target preferences when the first Sessions shell stays unconfirmed (%s)', outcome => {
      const previous = { studioActiveDrawer: 'history', studioLeftPaneWidth: 410,
        query: 'target document draft', detailWidth: 510, detailTab: 'raw' } as const;
      persisted = previous;
      const presentation = { section: 'sessions', leftPaneWidth: 388, scope: { provider: 'codex', sourceId: 'source', sort: 'activity' } };
      if (outcome !== 'different-generation') document.body.dataset.generation = summary.snapshot.generation;
      document.body.dataset.sessionNavigation = JSON.stringify({ intentId: 'retired-intent', expiresAt: Date.now() + 5_000,
        documentId: 'doc', generation: document.body.dataset.generation, presentation });

      // A visible iframe already has its HTML even if the Host retired the ticket before mount.
      commit();
      expect(props(AppShell)).toMatchObject({ activeDrawer: 'sessions', initialLeftPaneWidth: 388 });
      expect.soft(persisted).toMatchObject(previous);
      expect.soft(persisted?.studioConsumedNavigationId).toBeUndefined();
      deliver('OPENED', summary, last('READY'));
      if (outcome === 'expired-confirmation') vi.advanceTimersByTime(5_000);
      if (outcome !== 'revoked') {
        deliverBroadcast('OPEN_EMBEDDED_SESSIONS', { version: 1, presentation, intentId: 'retired-intent' });
      }
      vi.advanceTimersByTime(1);
      window.dispatchEvent(new Event('pagehide'));
      expect.soft(persisted).toMatchObject(previous);
      expect.soft(persisted?.studioConsumedNavigationId).toBeUndefined();
      expect(renderedWorkspaceSurfaceProps!.state).toMatchObject({ summary, query: previous.query,
        detailWidth: previous.detailWidth, detailTab: previous.detailTab, selectedRef: undefined });

      // The normal hidden/reshow route uses the cleared Host HTML and the same per-panel state.
      for (const slot of hooks.slots) (slot as Effect | undefined)?.cleanup?.();
      hooks.slots = [];
      hooks.layoutEffects = [];
      hooks.effects = [];
      delete document.body.dataset.sessionNavigation;
      commit();
      expect(props(AppShell)).toMatchObject({ activeDrawer: 'history', initialLeftPaneWidth: 410 });
      expect(renderedWorkspaceSurfaceProps!.state).toMatchObject({ query: previous.query, detailWidth: previous.detailWidth, detailTab: previous.detailTab });
    },
  );

  it.each([430, 444])('persists a newer Host navigation and keeps the resulting width %s after remount', finalWidth => {
    const documentDraft = { query: 'target document draft', detailWidth: 510, detailTab: 'raw' } as const;
    persisted = { ...documentDraft, studioActiveDrawer: 'history', studioLeftPaneWidth: 410 };
    document.body.dataset.generation = summary.snapshot.generation;
    const presentation = { section: 'sessions', leftPaneWidth: 388, scope: { provider: 'codex', sourceId: 'source', sort: 'activity' } };
    const original = { version: 1, intentId: 'retired-intent', presentation };
    const replacement = { version: 1, intentId: 'replacement-intent', presentation: { ...presentation, leftPaneWidth: 430 } };
    document.body.dataset.sessionNavigation = JSON.stringify({ intentId: original.intentId, expiresAt: Date.now() + 5_000,
      documentId: 'doc', generation: summary.snapshot.generation, presentation });

    commit();
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'sessions', initialLeftPaneWidth: 388 });
    deliver('OPENED', summary, last('READY'));
    deliverBroadcast('OPEN_EMBEDDED_SESSIONS', replacement);
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'sessions', initialLeftPaneWidth: 430 });
    expect.soft(persisted).toMatchObject({ studioActiveDrawer: 'sessions', studioLeftPaneWidth: 430,
      studioConsumedNavigationId: replacement.intentId });

    if (finalWidth !== 430) {
      props(AppShell).onLeftPaneWidthChange?.(finalWidth);
      commit();
    }
    deliverBroadcast('OPEN_EMBEDDED_SESSIONS', original);
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'sessions', initialLeftPaneWidth: finalWidth });
    vi.advanceTimersByTime(1);
    window.dispatchEvent(new Event('pagehide'));
    expect.soft(persisted).toMatchObject({ ...documentDraft, studioActiveDrawer: 'sessions', studioLeftPaneWidth: finalWidth,
      studioConsumedNavigationId: replacement.intentId });

    for (const slot of hooks.slots) (slot as Effect | undefined)?.cleanup?.();
    hooks.slots = [];
    hooks.layoutEffects = [];
    hooks.effects = [];
    delete document.body.dataset.sessionNavigation;
    commit();
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'sessions', initialLeftPaneWidth: finalWidth });
    expect(renderedWorkspaceSurfaceProps!.state).toMatchObject(documentDraft);
  });

  it('confirms the provisional Sessions shell once while preserving later local layout changes', () => {
    persisted = { studioActiveDrawer: 'history', studioLeftPaneWidth: 410 };
    document.body.dataset.generation = summary.snapshot.generation;
    const presentation = { section: 'sessions', leftPaneWidth: 388, scope: { provider: 'codex', sourceId: 'source', sort: 'activity' } };
    document.body.dataset.sessionNavigation = JSON.stringify({ intentId: 'current-intent', expiresAt: Date.now() + 5_000,
      documentId: 'doc', generation: summary.snapshot.generation, presentation });
    commit();
    deliver('OPENED', summary, last('READY'));
    props(AppShell).onLeftPaneWidthChange?.(435);
    props(AppShell).onCloseDrawer(); commit();
    expect(persisted).toMatchObject({ studioActiveDrawer: 'history', studioLeftPaneWidth: 410 });

    const confirmation = { version: 1, presentation, intentId: 'current-intent' };
    deliverBroadcast('OPEN_EMBEDDED_SESSIONS', confirmation);
    expect(persisted).toMatchObject({ studioActiveDrawer: 'none', studioLeftPaneWidth: 435, studioConsumedNavigationId: 'current-intent' });
    const saved = persisted;
    deliverBroadcast('OPEN_EMBEDDED_SESSIONS', confirmation);
    expect(persisted).toBe(saved);
    expect(props(AppShell)).toMatchObject({ activeDrawer: 'none', initialLeftPaneWidth: 435 });
  });

  it('applies a session navigation presentation without replacing this document query or Inspector state', () => {
    boot();
    props(AppShell).onOpenQuery(); commit();
    props(TopQueryStudio).queryControls.onSearchChange('target document draft'); commit();
    const targetRef = props(RecordTable).rows[0]!.ref;
    props(RecordTable).onSelect(targetRef); commit();
    const before = renderedWorkspaceSurfaceProps!.state;
    expect(before.selectedRef).toEqual(targetRef);
    const presentation = { section: 'sessions', leftPaneWidth: 388, scope: { provider: 'codex', sourceId: 'source', sort: 'activity' } };
    deliverBroadcast('OPEN_EMBEDDED_SESSIONS', { version: 1, presentation });
    expect(props(AppShell).activeDrawer).toBe('sessions');
    expect(props(AppShell).initialLeftPaneWidth).toBe(388);
    expect(props(TopQueryStudio).queryControls.query).toBe('target document draft');
    expect(renderedWorkspaceSurfaceProps!.state).toEqual(before);
    deliverBroadcast('OPEN_EMBEDDED_SESSIONS', { version: 1, presentation: { ...presentation, leftPaneWidth: 410, query: 'forged' } });
    expect(props(AppShell).initialLeftPaneWidth).toBe(388);
  });

  it('keeps shell preferences through idle and pagehide while restoring only each view own document draft', () => {
    persisted = { studioActiveDrawer: 'sessions', studioLeftPaneWidth: 388, query: 'document A', detailWidth: 510, detailTab: 'raw' };
    boot();
    expect(props(AppShell).activeDrawer).toBe('sessions');
    expect(props(AppShell).initialLeftPaneWidth).toBe(388);
    props(AppShell).onLeftPaneWidthChange?.(410); commit();
    props(AppShell).onToggleDrawer('history'); commit();
    vi.advanceTimersByTime(1); window.dispatchEvent(new Event('pagehide'));
    expect(persisted).toMatchObject({ studioActiveDrawer: 'history', studioLeftPaneWidth: 410, query: 'document A', detailWidth: 510 });
    const savedA = persisted;
    for (const slot of hooks.slots) (slot as Effect | undefined)?.cleanup?.();
    hooks.slots = []; hooks.layoutEffects = []; hooks.effects = []; hooks.cursor = 0; sent.length = 0;
    persisted = { query: 'document B', detailWidth: 600, detailTab: 'raw' };
    boot();
    expect(props(AppShell).activeDrawer).toBe('none');
    expect(props(AppShell).initialLeftPaneWidth).toBe(272);
    expect(renderedWorkspaceSurfaceProps!.state).toMatchObject({ query: 'document B', detailWidth: 600, detailTab: 'raw' });
    expect(savedA).toMatchObject({ query: 'document A', studioLeftPaneWidth: 410, detailWidth: 510 });
  });

  it('routes the native Agent Sessions action into V3 without treating visibility state as an open command', () => {
    commit();
    const header = (): Record<string, unknown> => props(WorkspaceHeader) as unknown as Record<string, unknown>;
    expect(header().sessionsVisible).toBe(false);
    deliver('OPENED', summary, last('READY'));

    deliverBroadcast('NAVIGATOR_VISIBILITY', { visible: true });
    expect(header().sessionsVisible).toBe(false);

    deliverBroadcast('OPEN_EMBEDDED_SESSIONS', { version: 1 });
    expect(header().sessionsVisible).toBe(true);
    expect(props(AppShell).activeDrawer).toBe('sessions');
    const drawer = props(AppShell).drawerContent as ReactElement<React.ComponentProps<typeof StudioDrawers>>;
    expect(drawer.props.drawer).toBe('sessions');

    const navigation = header().navigation as ReactElement<{ children?: ReactNode }>;
    const tabs = React.Children.toArray(navigation.props.children) as Array<ReactElement<{
      'aria-label'?: string; children?: ReactNode;
    }>>;
    expect(tabs[0]?.props['aria-label']).toBe('Table');
    expect(React.Children.toArray(tabs[0]?.props.children).some((child) =>
      React.isValidElement<{ className?: string }>(child) && child.props.className === 'workspace-tab-label')).toBe(true);
  });

  it.each(['Table', 'Timeline', 'Schema', 'Problems', 'Insights'])(
    'keeps temporary guidance and Save As in the shared source context on %s', (tab) => {
      boot();
      deliverBroadcast('PREVIEW_STATUS', { status: 'temporary', recordCount: 20, sizeBytes: 1000, savedCopy: false });
      if (tab !== 'Table') chooseWorkspaceTab(tab);
      expect(componentCount(tree, StudioSourceContext)).toBe(1);
      const context = props(StudioSourceContext);
      expect(context.status.savedCopy).toBe(false);
      context.onSaveAs();
      expect(last('SAVE_PREVIEW_AS')).toMatchObject({ delivery: 'request', payload: {} });
      context.onOpenHistory(); commit();
      expect(props(AppShell).activeDrawer).toBe('history');
    },
  );

  it('enables Refresh after opening a document and keeps it enabled when the snapshot is invalidated', () => {
    commit();
    const rebuildAvailable = (): boolean => Boolean(props(WorkspaceHeader).rebuildAvailable);
    expect(rebuildAvailable()).toBe(false);

    deliver('OPENED', summary, last('READY'));
    expect(rebuildAvailable()).toBe(true);

    deliverBroadcast('SOURCE_INVALIDATED', { reason: 'append' });
    expect(rebuildAvailable()).toBe(true);
  });

  it('offers an explicit rebuild for an unverified update without replacing the displayed rows', () => {
    boot();
    const first = props(RecordTable).rows[0]!.ref;
    props(RecordTable).onSelect(first); commit();
    deliver('ERROR', { code: 'SOURCE_UPDATING', message: 'Synthetic update', recoverable: true }, last('GET_DETAIL'));

    expect(props(RecordTable).rows[0]?.ref).toEqual(first);
    expect(props(WorkspaceHeader).rebuildAvailable).toBe(true);
    const before = sent.filter(item => item.type === 'REBUILD_INDEX').length;
    props(WorkspaceHeader).onRebuild(); commit();
    expect(sent.filter(item => item.type === 'REBUILD_INDEX')).toHaveLength(before + 1);
    expect(props(WorkspaceHeader).rebuildBusy).toBe(true);
  });

  it('refreshes from Query Studio and reapplies the active predicate to the new snapshot', () => {
    boot();
    props(TopQueryStudio).onToggle();
    commit();
    props(TopQueryStudio).onRun('synthetic filter', 'text');
    commit();
    const queryRequest = last('GET_ROWS');
    expect(queryRequest.payload.predicate).toBeDefined();
    deliver('ROWS', page([status, prompt]), queryRequest);

    props(TopQueryStudio).onRefresh?.();
    deliver('OPENED', { ...summary, snapshot: { ...summary.snapshot, generation: 'g2' } }, last('REBUILD_INDEX'), 'g2');
    const refreshedRequest = last('GET_ROWS');
    expect(refreshedRequest.requestId).not.toBe(queryRequest.requestId);
    expect(refreshedRequest.payload.predicate).toEqual(queryRequest.payload.predicate);
  });

  it('shows only current-page dataset observations and hides them during a new page request', () => {
    commit();
    deliver('OPENED', { ...summary, profileVersion: '1' }, last('READY'));
    const first = page([prompt]);
    first.rows.forEach((row) => { row.dataset = summarizeDatasetRecord({ question: 'q', answer: 'a' }); });
    deliver('ROWS', first, last('GET_ROWS'));
    chooseWorkspaceTab('Insights');
    expect(props(DatasetInsights).summary).toMatchObject({ scope: 'visible-page', scenes: { qa: 20 } });
    props(InsightsToolbar).onRefresh(); commit();
    deliver('ERROR', { code: 'REQUEST_FAILED', message: 'Synthetic aggregate failure', recoverable: true }, last('GET_INSIGHTS'));
    expect(props(DatasetInsights).summary.scenes).toEqual({ qa: 20 });
    chooseWorkspaceTab('Table');
    props(RecordPager).onNext(); commit();
    chooseWorkspaceTab('Insights');
    expect(() => props(DatasetInsights)).toThrow('App child missing');
    const next = page([prompt], 20);
    next.rows.forEach((row) => { row.dataset = summarizeDatasetRecord({ text: 'Training text' }); });
    deliver('ROWS', next, last('GET_ROWS'));
    expect(props(DatasetInsights).summary.scenes).toEqual({ pretraining: 20 });
  });

  it('supersedes Insights requests and retries a failed condition only on explicit refresh', () => {
    commit();
    deliver('OPENED', { ...summary, profileVersion: '1' }, last('READY'));
    deliver('ROWS', page([status, prompt]), last('GET_ROWS'));
    chooseWorkspaceTab('Insights');
    const initial = last('GET_INSIGHTS');
    expect(initial.payload.intent.scope).toBe('current-view');

    props(InsightsToolbar).onDimensionChange('severity');
    commit();
    const dimension = last('GET_INSIGHTS');
    expect(cancels(initial.requestId)).toBe(true);
    expect(dimension.payload.intent.dimension).toBe('severity');
    expect(dimension.payload.intent.intentRevision).toBeGreaterThan(initial.payload.intent.intentRevision);

    props(InsightsToolbar).onScopeChange('whole-file');
    commit();
    const scope = last('GET_INSIGHTS');
    expect(cancels(dimension.requestId)).toBe(true);
    expect(scope.payload.intent).toMatchObject({ dimension: 'severity', scope: 'whole-file' });
    expect(scope.payload.intent.predicate).toBeUndefined();
    expect(scope.payload.intent.intentRevision).toBeGreaterThan(dimension.payload.intent.intentRevision);

    const failure = { code: 'REQUEST_FAILED' as const, message: 'Synthetic Insights failure', recoverable: true };
    deliver('ERROR', failure, dimension);
    expect(props(InsightsToolbar).pending).toBe(true);
    expect(renderedWorkspaceSurfaceProps?.insightsRequestError).toBeUndefined();
    deliver('ERROR', failure, scope);
    expect(props(InsightsToolbar).pending).toBe(false);
    expect(renderedWorkspaceSurfaceProps?.insightsRequestError).toBe(failure.message);
    expect(last('GET_INSIGHTS')).toBe(scope);

    props(InsightsToolbar).onRefresh();
    commit();
    const retry = last('GET_INSIGHTS');
    expect(retry.payload.intent.intentRevision).toBeGreaterThan(scope.payload.intent.intentRevision);
    expect(retry.payload.intent).toMatchObject({ dimension: 'severity', scope: 'whole-file' });
    expect(renderedWorkspaceSurfaceProps?.insightsRequestError).toBeUndefined();

    chooseWorkspaceTab('Table');
    expect(cancels(retry.requestId)).toBe(true);
    expect(last('GET_INSIGHTS')).toBe(retry);
  });

  it('renders only BFCL-specific insights and controls for recognized BFCL rows', () => {
    commit();
    deliver('OPENED', { ...summary, profileId: 'generic', profileVersion: '1' }, last('READY'));
    const first = { ...page([prompt]), projection: { conversation: false, dataset: true } };
    first.rows.forEach((row) => {
      row.datasetInsights = { bfclV3: summarizeBfclV3Record({
        id: 'simple_1', multi_turn: false, functions: '[]', tools: '[]', turns: '[]',
        language: 'Python', test_category: 'simple', subset: 'simple', ground_truth: '{}',
      }) };
    });
    deliver('ROWS', first, last('GET_ROWS'));
    chooseWorkspaceTab('Insights');
    expect(props(BfclInsights).summary.coverage).toMatchObject({ requestedRecords: 20, sampledRecords: 20, recognizedRecords: 20 });
    expect(elementByClassName('bfcl-insights-scroll')).toBeDefined();
    expect(() => props(DatasetInsights)).toThrow('App child missing');
    expect(() => props(InsightsView)).toThrow('App child missing');
    expect(() => props(InsightsToolbar)).toThrow('App child missing');

    chooseWorkspaceTab('Table');
    props(RecordPager).onNext();
    commit();
    const nextPageRequest = last('GET_ROWS');
    chooseWorkspaceTab('Insights');
    expect(elementByClassName('insights-transition-status')).toBeDefined();
    expect(() => props(BfclInsights)).toThrow('App child missing');
    expect(props(InsightsView).loading).toBe(true);
    expect(props(InsightsToolbar).pending).toBe(true);

    deliver('ERROR', { code: 'REQUEST_FAILED', message: 'Synthetic page failure', recoverable: true }, nextPageRequest);
    const failedStatus = elementByClassName('insights-transition-status');
    expect(failedStatus).toBeDefined();
    expect(() => props(BfclInsights)).toThrow('App child missing');
    expect(() => props(DatasetInsights)).toThrow('App child missing');
    expect(props(InsightsView).error).toBeUndefined();
    const failedStatusChildren = (failedStatus?.props as { children?: ReactNode } | undefined)?.children;
    expect(buttonWithin(failedStatusChildren, 'Retry')).toBeDefined();

    chooseWorkspaceTab('Table');
    props(RecordPager).onInputChange('4');
    props(RecordPager).onJump();
    commit();
    const pagedRequest = last('GET_ROWS');
    expect(pagedRequest.payload.anchorOrdinal).not.toBe(nextPageRequest.payload.anchorOrdinal);
    props(TopQueryStudio).onCancel();
    commit();
    chooseWorkspaceTab('Insights');
    expect(elementByClassName('insights-transition-status')).toBeUndefined();
    expect(props(BfclInsights).summary.coverage.sampledRecords).toBe(20);

    chooseWorkspaceTab('Table');
    props(RecordQueryControls).onSearchChange('newer query');
    props(RecordQueryControls).onSearchSubmit();
    commit();
    const newerRequest = last('GET_ROWS');
    expect(newerRequest.payload.predicate).toEqual({ op: 'text_search', value: 'newer query', caseSensitive: false });

    chooseWorkspaceTab('Insights');
    const pendingStatus = elementByClassName('insights-transition-status');
    expect(pendingStatus).toBeDefined();
    expect(buttonWithin((pendingStatus?.props as { children?: ReactNode } | undefined)?.children, 'Retry')).toBeUndefined();
    expect(() => props(BfclInsights)).toThrow('App child missing');

    deliver('ERROR', { code: 'REQUEST_FAILED', message: 'Synthetic newer query failure', recoverable: true }, newerRequest);
    const newerFailedStatus = elementByClassName('insights-transition-status');
    const newerFailedStatusChildren = (newerFailedStatus?.props as { children?: ReactNode } | undefined)?.children;
    const retry = buttonWithin(newerFailedStatusChildren, 'Retry');
    expect(retry).toBeDefined();
    retry?.props.onClick?.();
    commit();
    const retriedPage = last('GET_ROWS');
    expect(retriedPage.payload.projection).toEqual({ conversation: false, dataset: true });
    expect(retriedPage.payload.predicate).toEqual(newerRequest.payload.predicate);
    expect(retriedPage.payload.anchorOrdinal).toBe(newerRequest.payload.anchorOrdinal);
    expect(retriedPage.payload.direction).toBe(newerRequest.payload.direction);
    expect(retriedPage.payload.sortOffset).toBe(newerRequest.payload.sortOffset);
  });

  it('keeps generic dataset insights when a page only shares BFCL turns and ground truth fields', () => {
    commit();
    deliver('OPENED', { ...summary, profileId: 'generic', profileVersion: '1' }, last('READY'));
    const first = { ...page([prompt]), projection: { conversation: false, dataset: true } };
    first.rows.forEach((row) => { row.dataset = summarizeDatasetRecord({ question: 'q', answer: 'a' }); });
    deliver('ROWS', first, last('GET_ROWS'));
    chooseWorkspaceTab('Insights');
    expect(props(DatasetInsights).summary).toMatchObject({ scope: 'visible-page', scenes: { qa: 20 } });
    expect(() => props(BfclInsights)).toThrow('App child missing');
    expect(props(InsightsView)).toBeDefined();
    expect(props(InsightsToolbar)).toBeDefined();
  });

  it('reprojects the same logical page when Insights first needs dataset scenes', () => {
    commit();
    deliver('OPENED', { ...summary, profileVersion: '1' }, last('READY'));
    const first = { ...page([prompt]), projection: { conversation: false, dataset: false } };
    deliver('ROWS', first, last('GET_ROWS'));
    const initial = last('GET_ROWS');

    chooseWorkspaceTab('Insights');

    const projectionRequest = last('GET_ROWS');
    expect(projectionRequest.requestId).not.toBe(initial.requestId);
    expect(projectionRequest.payload.projection).toEqual({ conversation: false, dataset: true });
    expect(projectionRequest.payload).toMatchObject({ limit: initial.payload.limit });
    expect(projectionRequest.payload.anchorOrdinal).toBe(initial.payload.anchorOrdinal);
    expect(projectionRequest.payload.predicate).toEqual(initial.payload.predicate);
    expect(() => props(DatasetInsights)).toThrow('App child missing');
    expect(elementByClassName('insights-transition-status')).toBeDefined();
    expect(props(InsightsToolbar).pending).toBe(true);
    expect(props(InsightsView).loading).toBe(true);

    const projected = { ...page([prompt]), projection: { conversation: false, dataset: true } };
    projected.rows.forEach((row) => { row.dataset = summarizeDatasetRecord({ question: 'q', answer: 'a' }); });
    deliver('ROWS', projected, projectionRequest);
    expect(props(DatasetInsights).summary).toMatchObject({ scope: 'visible-page', scenes: { qa: 20 } });
  });

  it('refreshes missing columns and dataset scenes together for the current page', () => {
    boot();
    props(RecordQueryControls).onSearchChange('keep');
    props(RecordQueryControls).onSearchSubmit();
    commit();
    deliver('ROWS', page([status, prompt]), last('GET_ROWS'));
    props(ColumnChooser).onVisibilityChange(prompt, false);
    commit();
    props(RecordPager).onNext();
    commit();
    const next = last('GET_ROWS');
    expect(next.payload.columns?.map((column) => column.id)).toEqual([status.id]);

    props(ColumnChooser).onVisibilityChange(prompt, true);
    commit();
    chooseWorkspaceTab('Insights');
    expect(last('GET_ROWS').requestId).toBe(next.requestId);
    const before = rowRequests().length;
    const messagesBeforeRefresh = sent.length;
    deliver('ROWS', { ...page([status], 20), projection: { conversation: false, dataset: false } }, next);

    expect(rowRequests()).toHaveLength(before + 1);
    const refresh = last('GET_ROWS');
    expect(refresh.payload).toMatchObject({
      anchorOrdinal: '19', direction: 'forward', predicate: next.payload.predicate,
      projection: { conversation: false, dataset: true },
    });
    expect(refresh.payload.columns?.map((column) => column.id)).toEqual([status.id, prompt.id]);
    expect(sent.slice(messagesBeforeRefresh).some(request => request.type === 'CANCEL')).toBe(false);
    deliver('ROWS', { ...page([status, prompt], 20), projection: refresh.payload.projection! }, refresh);
    expect(rowRequests()).toHaveLength(before + 1);
    chooseWorkspaceTab('Table');
    expect(props(RecordPager).pageInput).toBe('2');
    expect(visibleValues()).toEqual(['21', '$.status 20', '$.prompt 20']);
  });

  it('does not present missing dataset scenes as empty and retries only after a new view intent', () => {
    commit();
    deliver('OPENED', { ...summary, profileVersion: '1' }, last('READY'));
    deliver('ROWS', { ...page([prompt]), projection: { conversation: false, dataset: false } }, last('GET_ROWS'));
    chooseWorkspaceTab('Insights');

    const failedProjectionRequest = last('GET_ROWS');
    const countAfterRequest = rowRequests().length;
    deliver('ERROR', { code: 'REQUEST_FAILED', message: 'Synthetic projection failure', recoverable: true }, failedProjectionRequest);

    expect(rowRequests()).toHaveLength(countAfterRequest);
    expect(() => props(DatasetInsights)).toThrow('App child missing');
    expect(elementByClassName('insights-transition-status')).toBeDefined();
    expect(props(InsightsToolbar).pending).toBe(true);
    expect(props(InsightsView).loading).toBe(true);
    expect(props(InsightsView).error).toBeUndefined();

    const retryStatus = elementByClassName('insights-transition-status');
    const retryStatusChildren = (retryStatus?.props as { children?: ReactNode } | undefined)?.children;
    const retry = buttonWithin(retryStatusChildren, 'Retry');
    retry?.props.onClick?.();
    commit();
    expect(rowRequests()).toHaveLength(countAfterRequest + 1);
    expect(last('GET_ROWS').payload.projection).toEqual({ conversation: false, dataset: true });
    expect(last('GET_ROWS').payload.anchorOrdinal).toBe(failedProjectionRequest.payload.anchorOrdinal);
  });

  it('keeps legacy page capability bound to its profile when a profile refresh fails', () => {
    const providerSummary = { ...summary, profileId: 'kimi-code', profileVersion: '1', profileEpoch: 1 };
    commit();
    deliver('OPENED', providerSummary, last('READY'));
    deliver('ROWS', page([prompt]), last('GET_ROWS'));
    chooseWorkspaceTab('Insights');

    deliverBroadcast('PROFILE_CHANGED', {
      profileId: 'generic', profileVersion: '2', profileEpoch: 2, columns: [prompt],
    });
    const refreshed = last('GET_ROWS');
    expect(refreshed.payload.projection?.dataset).toBe(true);
    const requestCount = rowRequests().length;
    deliver('ERROR', { code: 'REQUEST_FAILED', message: 'Synthetic projection failure', recoverable: true }, refreshed);

    expect(rowRequests()).toHaveLength(requestCount);
    expect(() => props(DatasetInsights)).toThrow('App child missing');
    chooseWorkspaceTab('Table');
    chooseWorkspaceTab('Insights');
    expect(rowRequests()).toHaveLength(requestCount + 1);
  });

  it('keeps the supported table display while conversation projection is temporarily unavailable', () => {
    boot();
    props(RecordQueryControls).onSearchChange('keep');
    props(RecordQueryControls).onSearchSubmit();
    commit();
    deliver('ROWS', page([status, prompt]), last('GET_ROWS'));
    const rows = props(RecordTable).rows;
    props(RecordTable).onSelect(rows[3]!.ref);
    commit();
    const before = sent.length;
    expect(props(RecordTable).displayMode).toBe('table');
    const displayLabels: string[] = [];
    const visit = (node: ReactNode): void => {
      if (Array.isArray(node)) { node.forEach(visit); return; }
      if (!React.isValidElement<{ children?: ReactNode }>(node)) return;
      if (node.type === 'button' && typeof node.props.children === 'string') displayLabels.push(node.props.children);
      visit(node.props.children);
    };
    visit(tree);
    expect(displayLabels).not.toContain('Table');
    expect(displayLabels).not.toContain('Conversation');
    expect(props(RecordTable).rows).toBe(rows);
    expect(props(RecordTable).selectedOrdinal).toBe('3');
    expect(props(RecordQueryControls).query).toBe('keep');
    expect(props(RecordTable).selectedOrdinal).toBe('3');
    expect(sent.slice(before).filter((request) => request.type === 'GET_ROWS' || request.type === 'GET_DETAIL')).toEqual([]);
  });
  it('hides and restores projected field values locally without rerunning the active query', () => {
    boot();
    props(RecordQueryControls).onSearchChange('keep');
    props(RecordQueryControls).onSearchSubmit();
    commit();
    expect(last('GET_ROWS').payload.predicate).toBeDefined();
    deliver('ROWS', page([status, prompt]), last('GET_ROWS'));
    const before = rowRequests().length;
    const rows = props(RecordTable).rows;
    props(RecordTable).onSelect(rows[3]!.ref);
    commit();
    props(ColumnChooser).onVisibilityChange(prompt, false);
    commit();
    expect(visibleValues()).toEqual(['1', '$.status 0']);
    props(ColumnChooser).onVisibilityChange(prompt, true);
    commit();
    expect(visibleValues()).toEqual(['1', '$.status 0', '$.prompt 0']);
    expect(props(RecordTable).rows).toBe(rows);
    expect(props(RecordTable).selectedOrdinal).toBe('3');
    expect(props(RecordTable).loading).toBe(false);
    expect(rowRequests()).toHaveLength(before);
  });

  it('keeps rapid display toggles local while a descending next-page request is pending', () => {
    boot();
    props(RecordQueryControls).onSortDirectionChange('desc');
    commit();
    deliver('ROW_ORDER_CHANGED', { direction: 'desc' }, last('SET_ROW_ORDER'));
    deliver('ROWS', { ...page([status, prompt], 79, true), sort: { columnId: '__ordinal', direction: 'desc' },
      sortOffset: '0' }, last('GET_ROWS'));
    props(RecordPager).onNext();
    commit();
    const next = last('GET_ROWS');
    const before = rowRequests().length;
    const chooser = props(ColumnChooser);
    chooser.onVisibilityChange(prompt, false);
    chooser.onVisibilityChange(status, false);
    chooser.onVisibilityChange(prompt, true);
    commit();
    expect(rowRequests()).toHaveLength(before);
    expect(sent.some((request) => request.type === 'CANCEL' && request.payload.targetRequestId === next.requestId)).toBe(false);
    deliver('ROWS', { ...page([status, prompt], 59, true), sort: { columnId: '__ordinal', direction: 'desc' },
      sortOffset: '20' }, next);
    expect(visibleValues()).toEqual(['60', '$.prompt 59']);
    expect(props(RecordPager).pageInput).toBe('2');
    props(RecordPager).onPrevious();
    commit();
    expect(last('GET_ROWS').payload).toMatchObject({ anchorOrdinal: '59', direction: 'forward',
      sort: { columnId: '__ordinal', direction: 'desc' } });
    expect(last('GET_ROWS').payload.columns?.map((column) => column.id)).toEqual([prompt.id]);
  });

  it('restores a column hidden when an in-flight page projection was requested', () => {
    boot();
    props(ColumnChooser).onVisibilityChange(prompt, false);
    commit();
    props(RecordPager).onNext();
    commit();
    const next = last('GET_ROWS');
    expect(next.payload.columns?.map((column) => column.id)).toEqual([status.id]);
    const before = rowRequests().length;
    props(ColumnChooser).onVisibilityChange(prompt, true);
    commit();
    expect(rowRequests()).toHaveLength(before);
    deliver('ROWS', page([status], 20), next);
    const refresh = last('GET_ROWS');
    expect(refresh.requestId).not.toBe(next.requestId);
    expect(rowRequests()).toHaveLength(before + 1);
    expect(refresh.payload).toMatchObject({ anchorOrdinal: '19', direction: 'forward' });
    expect(refresh.payload.columns?.map((column) => column.id)).toEqual([status.id, prompt.id]);
    expect(props(RecordPager).pageInput).toBe('2');
    deliver('ROWS', page([status], 20), next);
    expect(rowRequests()).toHaveLength(before + 1);
    expect(props(RecordPager).pageInput).toBe('2');
    deliver('ROWS', page([status, prompt], 20), refresh);
    expect(visibleValues()).toEqual(['21', '$.status 20', '$.prompt 20']);
    expect(props(RecordPager).pageInput).toBe('2');
    expect(props(RecordTable).loading).toBe(false);
  });

  it.each(['unchanged', 'appended', 'replaced', 'profile changed', 'profile failed', 'retry failed'] as const)('handles a failed column supplement (%s)', (transition) => {
    boot();
    props(ColumnChooser).onVisibilityChange(prompt, false);
    commit();
    props(RecordPager).onNext();
    commit();
    const next = last('GET_ROWS');
    props(ColumnChooser).onVisibilityChange(prompt, true);
    commit();
    deliver('ROWS', page([status], 20), next);
    const supplement = last('GET_ROWS');
    expect(supplement.requestId).not.toBe(next.requestId);
    expect(supplement.payload.columns?.map((column) => column.id)).toEqual([status.id, prompt.id]);
    const count = rowRequests().length;

    deliver('ERROR', { code: 'REQUEST_FAILED', message: 'Synthetic column supplement failure', recoverable: true }, supplement);
    commit();
    expect(rowRequests()).toHaveLength(count);
    expect(visibleValues()).toEqual(['21', '$.status 20']);
    expect(props(RecordPager).pageInput).toBe('2');
    expect(props(RecordTable).loading).toBe(false);

    const feedback = props(StudioReaderSourceFeedback);
    feedback.onDismiss();
    commit();
    expect(renderedWorkspaceSurfaceProps!.state.error).toBeUndefined();
    const retry = buttonWithin(elementByClassName('record-page-retry'), 'Retry page');
    expect(retry).toBeDefined();
    if (transition === 'replaced') {
      deliverBroadcast('SOURCE_INVALIDATED', { reason: 'replace' });
      deliverBroadcast('SOURCE_INVALIDATED', { reason: 'append' });
      expect(elementByClassName('record-page-retry')).toBeUndefined();
      retry?.props.onClick?.();
      commit();
      expect(rowRequests()).toHaveLength(count);
      return;
    }
    if (transition === 'appended') {
      deliverBroadcast('SOURCE_INVALIDATED', { reason: 'append' });
      expect(visibleValues()).toEqual(['21', '$.status 20']);
      expect(rowRequests()).toHaveLength(count);
    }
    if (transition === 'profile changed' || transition === 'profile failed') {
      const profile = props('select' as unknown as ComponentType<{ onChange: (event: { target: { value: string } }) => void }>);
      profile.onChange({ target: { value: 'codex' } });
      retry?.props.onClick?.();
      expect(rowRequests()).toHaveLength(count);
      commit();
      expect(buttonWithin(elementByClassName('record-page-retry'), 'Retry page')?.props.disabled).toBe(true);
      if (transition === 'profile changed') {
        deliver('PROFILE_CHANGED', { profileId: 'codex', profileVersion: '1', profileEpoch: 1, columns: [status, prompt] }, last('SET_PROFILE'));
        expect(rowRequests()).toHaveLength(count + 1);
        retry?.props.onClick?.();
        commit();
        expect(rowRequests()).toHaveLength(count + 1);
        expect(elementByClassName('record-page-retry')).toBeUndefined();
        return;
      }
      deliver('ERROR', { code: 'REQUEST_FAILED', message: 'Synthetic profile change failure', recoverable: true }, last('SET_PROFILE'));
    }
    const currentRetry = buttonWithin(elementByClassName('record-page-retry'), 'Retry page');
    expect(currentRetry).toBeDefined();
    expect(currentRetry?.props.disabled).toBe(false);
    currentRetry?.props.onClick?.();
    currentRetry?.props.onClick?.();
    commit();
    expect(rowRequests()).toHaveLength(count + 1);
    let retried = last('GET_ROWS');
    expect(retried.payload).toEqual(supplement.payload);
    if (transition === 'retry failed') {
      deliver('ERROR', { code: 'REQUEST_FAILED', message: 'Synthetic repeated column supplement failure', recoverable: true }, retried);
      currentRetry?.props.onClick?.();
      commit();
      expect(rowRequests()).toHaveLength(count + 1);
      const latestRetry = buttonWithin(elementByClassName('record-page-retry'), 'Retry page');
      expect(latestRetry).toBeDefined();
      latestRetry?.props.onClick?.();
      commit();
      expect(rowRequests()).toHaveLength(count + 2);
      retried = last('GET_ROWS');
      expect(retried.payload).toEqual(supplement.payload);
    }
    deliver('ROWS', page([status, prompt], 20), retried);
    expect(visibleValues()).toEqual(['21', '$.status 20', '$.prompt 20']);
    expect(elementByClassName('record-page-retry')).toBeUndefined();
  });

  it('refreshes a missing field and preserves the active query and viewport', () => {
    boot();
    deliver('SCHEMA', { fields: [{ path: extra.path!, displayPath: '$.extra', seenRecords: '80',
      validRecordsObserved: '80', kinds: { string: '80' }, missingRecords: '0', nullRecords: '0',
      examples: ['extra 0'], firstSeenOrdinal: '0', lastSeenOrdinal: '79', confidence: 'sampled' }],
    totalFields: 1, complete: true }, last('GET_SCHEMA'));
    expect(props(ColumnChooser).columns.some((column) => column.id === extra.id)).toBe(true);
    props(RecordQueryControls).onSearchChange('keep');
    props(RecordQueryControls).onSearchSubmit();
    commit();
    deliver('ROWS', page([status, prompt]), last('GET_ROWS'));
    props(RecordPager).onNext();
    commit();
    deliver('ROWS', page([status, prompt], 20), last('GET_ROWS'));
    const prior = last('GET_ROWS');
    const before = rowRequests().length;
    props(ColumnChooser).onVisibilityChange(extra, true);
    commit();
    const refresh = last('GET_ROWS');
    expect(rowRequests()).toHaveLength(before + 1);
    expect(refresh.payload.predicate).toEqual(prior.payload.predicate);
    expect(refresh.payload.anchorOrdinal).toBe('19');
    expect(refresh.payload.direction).toBe('forward');
    expect(refresh.payload.scanBudget?.maxExaminedRecords).toBe(prior.payload.scanBudget?.maxExaminedRecords);
    expect(refresh.payload.columns?.map((column) => column.id)).toEqual([status.id, prompt.id, extra.id]);
    deliver('ROWS', page([status, prompt, extra], 20), refresh);
    expect(visibleValues()).toEqual(['21', '$.status 20', '$.prompt 20', '$.extra 20']);
  });

  it('refreshes when hiding a projected field promotes a configured overflow field', () => {
    const columns = Array.from({ length: MAX_TABLE_COLUMNS }, (_, index) => recordColumn(`field${index}`));
    const overflow = recordColumn('overflow');
    persisted = { columnVisibility: Object.fromEntries([...columns, overflow].map((column) => [column.id, true])) };
    boot(columns);
    expect(props(ColumnChooser).selectedRecordIds.has(overflow.id)).toBe(true);
    expect(props(RecordTable).columns.filter((column) => column.source === 'record')).toHaveLength(MAX_TABLE_COLUMNS);
    const before = rowRequests().length;
    props(ColumnChooser).onVisibilityChange(columns[0]!, false);
    commit();
    expect(rowRequests()).toHaveLength(before + 1);
    const refresh = last('GET_ROWS');
    expect(refresh.payload.columns).toHaveLength(MAX_TABLE_COLUMNS);
    expect(refresh.payload.columns?.some((column) => column.id === overflow.id)).toBe(true);
    expect(refresh.payload.columns?.some((column) => column.id === columns[0]!.id)).toBe(false);
    deliver('ROWS', page([...columns.slice(1), overflow]), refresh);
    expect(visibleValues()).toContain('$.overflow 0');
  });
});
