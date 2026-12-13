import type { CatalogEntity, SessionCatalogPort } from '@application/index';
import { catalogSourceKind } from '@application/index';
import type { StudioSessionScope, StudioSessionsReply, StudioSessionsRequest, StudioSessionsNavigationPresentation } from '@shared/contracts/studio-sessions';
import type { AuthorizedSourceSetting, CatalogPageLoadResult, OnCatalogPageCommitted, NavigatorSourceSummary } from './types';
import { sourceIdFor, sourceLabelFor } from './source-config';

export type EmbeddedRefreshOutcome = 'accepted' | 'failed' | 'cancelled' | 'unavailable';

export interface EmbeddedSessionsPort {
  isDisposed(): boolean;
  isEnabled(): boolean;
  settings(): readonly AuthorizedSourceSetting[];
  registeredSettings(): readonly AuthorizedSourceSetting[];
  store(): Promise<SessionCatalogPort>;
  status(sourceId: string): 'loading' | 'error' | undefined;
  checkedAt(sourceId: string): string | undefined;
  visibleEntities(entities: readonly CatalogEntity[]): Promise<readonly CatalogEntity[]>;
  refresh(viewId: string, sourceId: string): Promise<EmbeddedRefreshOutcome>;
  loadMore(source: NavigatorSourceSummary): Promise<CatalogPageLoadResult>;
  open(entity: CatalogEntity, isCurrent: () => boolean, signal: AbortSignal, presentation?: StudioSessionsNavigationPresentation): Promise<string | undefined>;
  enable(viewId: string, revision: number, scope: StudioSessionScope, sourceId: string, isCurrent: () => boolean): Promise<boolean>;
  attentionChanged(viewId: string): void;
  collections?(viewId: string, request: StudioSessionsRequest, signal: AbortSignal, isCurrent: () => boolean): Promise<StudioSessionsReply>;
  sortKey?(): StudioSessionScope['sort'];
  setSort?(sort: StudioSessionScope['sort']): Promise<void>;
}
interface Consumer {
  active: boolean;
  visible: boolean;
  declaration?: Extract<StudioSessionsRequest, { type: 'attention' }>;
}

/** Per-panel attention only. Catalog, scans, timers and authorization remain in Navigator. */
export class EmbeddedSessions {
  readonly #views = new Map<string, Consumer>();
  private readonly port: EmbeddedSessionsPort;

  public constructor(port: EmbeddedSessionsPort) { this.port = port; }

  public attach(viewId: string, active: boolean, visible: boolean): void {
    this.#views.set(viewId, { active, visible });
    this.port.attentionChanged(viewId);
  }
  public setPanelState(viewId: string, active: boolean, visible: boolean): void {
    const view = this.#views.get(viewId);
    if (view === undefined) return;
    // Hidden Webviews are destroyed. A replacement declares its own attention;
    // captured work from the previous Consumer must stay retired after return.
    if (view.visible !== visible) this.#views.set(viewId, { active, visible });
    else view.active = active;
    this.port.attentionChanged(viewId);
  }
  public detach(viewId: string): void {
    if (this.#views.delete(viewId)) this.port.attentionChanged(viewId);
  }
  public declaration(viewId: string): Extract<StudioSessionsRequest, { type: 'attention' }> | undefined {
    return this.#views.get(viewId)?.declaration;
  }
  public isActiveConsumer(viewId: string): boolean {
    const view = this.#views.get(viewId);
    return view?.active === true && view.visible;
  }
  public selectedSourceId(viewId: string): string | undefined {
    const view = this.#views.get(viewId);
    const declaration = view?.declaration;
    const sourceId = declaration?.scope.sourceId;
    if (!this.isActiveConsumer(viewId) || declaration?.active !== true || sourceId === undefined) return undefined;
    return this.port.registeredSettings().some(setting => sourceIdFor(setting) === sourceId && matchesScope(setting, declaration.scope))
      ? sourceId : undefined;
  }
  public hasActiveConsumer(): boolean {
    return [...this.#views.values()].some(view => view.active && view.visible);
  }
  public sourceIds(): ReadonlySet<string> {
    const result = new Set<string>();
    for (const view of this.#views.values()) {
      const request = view.declaration;
      if (!view.active || !view.visible || request?.active !== true || request.scope.sourceId === undefined) continue;
      for (const setting of this.port.registeredSettings()) {
        const sourceId = sourceIdFor(setting);
        if (sourceId === request.scope.sourceId && matchesScope(setting, request.scope)) result.add(sourceId);
      }
    }
    return result;
  }
  public async handle(viewId: string, request: StudioSessionsRequest, signal: AbortSignal, isCurrent: () => boolean,
    prepareOpen?: () => EmbeddedSessionsPort['open'],
    onPageCommitted?: (current: () => boolean) => OnCatalogPageCommitted,
    allowVisiblePanelOpen = false): Promise<StudioSessionsReply> {
    const done = (outcome: Extract<StudioSessionsReply, { type: 'done' }>['outcome']): StudioSessionsReply => ({ version: 1, revision: request.revision, type: 'done', outcome });
    const view = this.#views.get(viewId);
    if (view === undefined || this.port.isDisposed() || signal.aborted || !isCurrent()) return done('cancelled');
    if (request.type === 'attention') {
      if (view.declaration !== undefined && (request.revision < view.declaration.revision
        || (request.revision === view.declaration.revision && JSON.stringify(request) !== JSON.stringify(view.declaration)))) return done('stale');
      view.declaration = request;
      this.port.attentionChanged(viewId);
      return done('accepted');
    }
    const canRunWhileUnfocused = request.type === 'list' || (request.type === 'open' && allowVisiblePanelOpen);
    const current = (): boolean => !this.port.isDisposed() && !signal.aborted && isCurrent()
      && this.#views.get(viewId) === view && (view.active || canRunWhileUnfocused) && view.visible && view.declaration?.active === true
      && view.declaration.revision === request.revision && (request.type === 'list'
        ? view.declaration.scope.provider === request.scope.provider && view.declaration.scope.sort === request.scope.sort
        : sameScope(view.declaration.scope, request.scope));
    if (!current()) return done('stale');
    if (request.type === 'add-source' || request.type === 'connect' || request.type === 'source-grant-confirm' || request.type === 'source-grant-cancel'
      || request.type === 'collections-list' || request.type === 'collection-select-reference' || request.type === 'collection-mutate' || request.type === 'collection-open'
      || request.type === 'collections-retry' || request.type === 'source-remove'
      || request.type === 'source-action' || request.type === 'session-action' || request.type === 'set-sort'
      || request.type === 'previews-list' || request.type === 'preview-open' || request.type === 'preview-save-as'
      || request.type === 'preview-add-as-source' || request.type === 'preview-file-into') {
      return this.port.collections === undefined ? done('unavailable') : this.port.collections(viewId, request, signal, current);
    }
    if (request.type === 'enable') {
      const sourceId = request.scope.sourceId;
      if (sourceId === undefined || this.selectedSourceId(viewId) !== sourceId) return done('unavailable');
      const enabled = await this.port.enable(viewId, request.revision, request.scope, sourceId, current);
      if (!current()) return done('cancelled');
      return done(enabled && this.port.isEnabled() ? 'accepted' : 'failed');
    }
    if (!this.port.isEnabled()) return request.type === 'list'
      ? { version: 1, revision: request.revision, type: 'page', enabled: false, sources: sourceMetadata(this.port.registeredSettings().filter(setting => matchesScope(setting, request.scope)), new Map(), undefined, undefined, request.scope.sourceId), rows: [], sort: this.port.sortKey?.() ?? request.scope.sort }
      : done('unavailable');
    const open = request.type === 'open' ? prepareOpen?.() : undefined;
    const store = await this.port.store();
    if (!current()) return done('stale');
    const settings = this.port.settings().filter(setting => matchesScope(setting, request.scope));
    const authorized = new Set(settings.map(sourceIdFor));
    const sourceId = request.type === 'open' || request.type === 'load-more' ? request.selected.sourceId : request.scope.sourceId;
    if (sourceId !== undefined && !authorized.has(sourceId) && request.type !== 'list') return done('unavailable');
    // The root's selected page is presentation. Explicit session/continuation targets
    // may belong to another displayed branch; their live grant and generation still apply.
    if (request.type !== 'open' && request.type !== 'load-more'
      && request.scope.sourceId !== undefined && sourceId !== request.scope.sourceId) return done('stale');
    if (request.type === 'refresh') {
      if (sourceId === undefined) return done('unavailable');
      if (this.selectedSourceId(viewId) !== sourceId) return done('unavailable');
      const outcome = await this.port.refresh(viewId, sourceId);
      return done(current() ? outcome : 'stale');
    }
    if (request.type === 'open') {
      const entity = store.getEntity(request.selected.sourceId, request.selected.nativeId);
      if (entity === undefined || entity.generation !== request.selected.generation || !current()) return done('stale');
      const hint = request.presentation?.tree;
      const parent = hint?.parent;
      const tree = hint !== undefined && parent?.nativeId === entity.parentNativeId
        && (parent === undefined || (parent.sourceId === entity.sourceId && parent.generation === entity.generation))
        ? { ...hint, selected: { sourceId: entity.sourceId, generation: entity.generation, nativeId: entity.nativeId } }
        : undefined;
      const presentation: StudioSessionsNavigationPresentation = { section: 'sessions', leftPaneWidth: request.presentation?.leftPaneWidth ?? 272,
        scope: tree === undefined ? { provider: entity.provider, sourceId: entity.sourceId, sort: request.scope.sort } : request.scope,
        ...(tree === undefined ? {} : { tree }) };
      const outcome = await (open ?? this.port.open.bind(this.port))(entity, current, signal, presentation);
      return done(outcome === 'shown' ? 'shown' : outcome === 'filtered-out' ? 'filtered-out' : outcome === 'stale' ? 'stale' : 'failed');
    }
    if (request.type === 'load-more') {
      const source = store.listSources().find(candidate => candidate.sourceId === request.selected.sourceId);
      if (source === undefined || source.generation !== request.selected.generation) return done('stale');
      const result = await this.port.loadMore(source);
      // A commit fact is optional catalog evidence. It grants no document access
      // and the current Studio reader does not reopen or retire for pagination.
      const outcome = result.kind === 'committed' ? await onPageCommitted?.(current)(result.receipt) : undefined;
      if (!current()) return done(signal.aborted ? 'cancelled' : 'stale');
      if (result.kind !== 'committed') return done(result.kind === 'source-changed' ? 'stale' : result.kind);
      if (!result.receipt.isCurrent()) return done('stale');
      return done(outcome === undefined || outcome === 'not-needed' ? 'accepted' : outcome);
    }
    if (request.type !== 'list') return done('unavailable');
    const cached = new Map(store.listSources().map(source => [source.sourceId, source]));
    const sources = sourceMetadata(settings, cached, this.port.status.bind(this.port), this.port.checkedAt.bind(this.port), request.scope.sourceId);
    if (sourceId === undefined || !authorized.has(sourceId)) return { version: 1, revision: request.revision, type: 'page', enabled: true, sources, rows: [], sort: this.port.sortKey?.() ?? request.scope.sort };
    const epoch = store.getSourcePageState(sourceId)?.generation;
    if (epoch === undefined) return { version: 1, revision: request.revision, type: 'page', enabled: true, sources, rows: [], sort: this.port.sortKey?.() ?? request.scope.sort };
    if (request.parent !== undefined && (request.parent.sourceId !== sourceId || request.parent.generation !== epoch)) return done('stale');
    const page = store.getChildrenPage(sourceId, request.parent?.nativeId, request.scope.sort,
      { limit: 200, signal, ...(request.cursor === undefined ? {} : { cursor: request.cursor }) });
    const entities = await this.port.visibleEntities(page.entities);
    if (!current() || epoch !== store.getSourcePageState(sourceId)?.generation || page.generation !== epoch) return done('stale');
    // A root-scoped consumer can remain current while one branch's grant is revoked.
    if (!this.port.isEnabled() || !this.port.registeredSettings().some(setting => sourceIdFor(setting) === sourceId && matchesScope(setting, request.scope))
      || !this.port.settings().some(setting => sourceIdFor(setting) === sourceId && matchesScope(setting, request.scope))) return done('unavailable');
    const currentSources = sourceMetadata(this.port.settings().filter(setting => matchesScope(setting, request.scope)),
      new Map(store.listSources().map(source => [source.sourceId, source])), this.port.status.bind(this.port), this.port.checkedAt.bind(this.port), request.scope.sourceId);
    return { version: 1, revision: request.revision, type: 'page', enabled: true, sources: currentSources, sort: this.port.sortKey?.() ?? request.scope.sort,
      rows: entities.map(entity => ({ sourceId: entity.sourceId, providerId: entity.provider, generation: entity.generation, nativeId: entity.nativeId,
        label: (entity.productTitle ?? entity.vendorTitle ?? entity.label).slice(0, 512), kind: entity.kind,
        hasChildren: store.hasChildren(sourceId, entity.nativeId), ...(entity.activityAt === undefined ? {} : { activityAt: entity.activityAt }) })),
      ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }) };
  }
}

function sourceMetadata(settings: readonly AuthorizedSourceSetting[], cached: ReadonlyMap<string, NavigatorSourceSummary> = new Map(), status: (sourceId: string) => 'loading' | 'error' | undefined = () => undefined,
  checkedAt: (sourceId: string) => string | undefined = () => undefined, selectedSourceId?: string) {
  const selected = selectedSourceId === undefined ? undefined : settings.find(setting => sourceIdFor(setting) === selectedSourceId);
  const visible = selected === undefined ? settings.slice(0, 200)
    : [selected, ...settings.filter(setting => sourceIdFor(setting) !== selectedSourceId).slice(0, 199)];
  return visible.map(setting => {
    const id = sourceIdFor(setting);
    const source = cached.get(id);
    const checked = checkedAt(id);
    const referenceKind = catalogSourceKind(setting) === 'exact_file' ? 'file' : 'source';
    return { sourceId: id, provider: setting.provider, label: (source?.label ?? sourceLabelFor(setting)).slice(0, 512),
      reference: { providerId: setting.provider, sourceId: id, nativeId: referenceKind === 'file' ? '@file' : '@source', referenceKind },
      generation: source?.generation || 'unscanned', count: source?.entityCount ?? 0,
      status: status(id) ?? (source?.capturedAt === undefined ? 'unscanned' : 'cached'), hasMore: source?.nextCursor !== undefined,
      ...(source?.capturedAt === undefined ? {} : { cachedAt: source.capturedAt }), ...(checked === undefined ? {} : { checkedAt: checked }) } as const;
  });
}

function matchesScope(setting: AuthorizedSourceSetting, scope: StudioSessionScope): boolean {
  return scope.provider === 'all' || setting.provider === scope.provider;
}
function sameScope(left: StudioSessionScope, right: StudioSessionScope): boolean {
  return left.provider === right.provider && left.sourceId === right.sourceId && left.sort === right.sort;
}
