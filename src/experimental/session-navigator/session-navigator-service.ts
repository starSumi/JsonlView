import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import { lstat, realpath } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { CatalogStore, type CatalogAppendGuard } from './catalog-store';
import { catalogSourceKind, CollectionsError, type CatalogEntity, type CatalogSourceInput, type CollectionReferenceIdentity, type SessionCatalogPort } from '@application/index';
import { CollectionsMetadataService } from './collections-metadata-service';
import { createSessionNavigatorProvider } from './provider-factory';
import { discoverDefaultSources, mergeSourceSettings, parseAuthorizedSources, sourceIdFor, sourceLabelFor } from './source-config';
import type { RevealIntentRegistry } from './reveal-intents';
import type { RevealOpenResult } from './reveal-intents';
import { prepareResourcePresentation } from './resource-presentation-open';
import { isStudioResourceOpenPresentation, type StudioNavigationPresentation, type StudioResourceOpenPresentation } from '@shared/contracts/studio-sessions';
import { SourceControllerRegistry } from './source-controller-registry';
import { getSessionCatalogStrategy } from './session-catalog-strategy';
import { isSessionSourceChangedError } from './provider-errors';
import { rejectSourceAccess, SourcePreviewService, validateLocalSourceUri } from './source-intake';
import { type SessionPreview, SessionPreviews } from './session-previews';
import { DEFAULT_SESSION_NAVIGATOR_BUDGET, type AuthorizedSourceSetting, type CatalogPageCommit, type CatalogPageLoadResult, type OnCatalogPageCommitted, type NavigatorEntity, type NavigatorSourceSummary, type RevealIntent, type SessionNavigatorProvider, type SessionNavigatorSortKey } from './types';
import type { NavigatorBridgeResultV1 } from '@shared/protocol/navigator-bridge';
import { createIntakeStatusReply, hasJsonlExtension, type IntakeStatusReply, type SourceDropMessage } from '@shared/contracts/intake';
import { checkStudioImportText } from '@shared/contracts/studio-import-text';
import { runStudioIntake, type StudioIntakeCallbacks } from './studio-intake';
import { EmbeddedSessions, type EmbeddedRefreshOutcome, type EmbeddedSessionsPort } from './embedded-sessions';
import { STUDIO_SESSION_PROVIDERS, type StudioSessionAction, type StudioSessionProvider, type StudioSessionScope, type StudioSessionsReply, type StudioSessionsRequest, type StudioSessionsChange, type StudioSessionsFailureReason } from '@shared/contracts/studio-sessions';

const SOURCES_SETTING = 'sessionNavigator.sources';
const ENABLED_SETTING = 'sessionNavigator.enabled';
const SORT_SETTING = 'sessionNavigator.sort';
const PROBE_INTERVAL_MS = 30_000;
const SOURCE_SCAN_CONCURRENCY = 3;
interface InlinePreviewReceipt {
  readonly fingerprint: string;
  readonly result: Promise<SessionPreview | undefined>;
  completedAt?: number;
  previewId?: string;
}
const EXCLUDED_SOURCES_KEY = 'sessionNavigator.excludedDefaultSources';

type SourceRefreshOutcome = 'accepted' | 'failed' | 'cancelled';
type StudioPlatformActionOutcome = 'shown' | 'cancelled' | 'stale' | 'unavailable';

/** Host-only target after catalog, authorization and canonical path validation. */
export interface ValidatedSessionOpenTarget {
  readonly uri: vscode.Uri;
  readonly intent: RevealIntent;
  readonly signal: AbortSignal;
  /**
   * Source authority for accepted attachments, separate from request lifetime.
   * Also enforce attachment/view ownership. additionalGrant must be source-only.
   * Neither guard leases the canonical path; reobserve the source on open.
   */
  readonly isAuthorized: () => boolean;
  /** Selection fencing survives an explicit Host handoff, independently of the origin view's request lifetime. */
  readonly transferSelection: () => { readonly isCurrentAndAuthorized: () => boolean; dispose(): void } | undefined;
  /** Request admission, attachment commit and reveal ACK must retain this fence. */
  readonly isCurrentAndAuthorized: () => boolean;
}

/** Recheck the guard before attachment; resolve shown only after the reader's reveal ACK. */
export type SessionNavigatorValidatedTargetOpener = (target: ValidatedSessionOpenTarget)
  => Promise<Extract<RevealOpenResult, { readonly kind: 'session-reveal' }> | undefined>;

interface EmbeddedBrowseFlow {
  readonly token: symbol;
  readonly revision: number;
  readonly scope: StudioSessionScope;
  readonly sourceId?: string;
}

interface PendingStudioSourceGrant {
  readonly owner: string;
  readonly ownerEpoch?: string;
  readonly intakeId?: string;
  readonly operationId: string;
  readonly createdAt: number;
  readonly displayName: string;
  readonly settingsTarget: vscode.ConfigurationTarget;
  readonly sourceKind: 'file' | 'folder' | 'agent';
  readonly uris: readonly vscode.Uri[];
  readonly providerId?: StudioSessionProvider;
  readonly detectedSource?: { readonly setting: AuthorizedSourceSetting; readonly sourceId: string };
  readonly metadataOnly?: boolean;
  readonly context?: LocalStudioGrantContext;
}

type LocalStudioGrantContext = Readonly<Pick<StudioSessionsRequest, 'scope' | 'revision'>>;

class StudioSourceUnavailableError extends Error {
  constructor(cause?: unknown) {
    super('SOURCE_UNAVAILABLE', { cause });
  }
}

async function recheckStudioSource<T>(probe: Promise<T>): Promise<T> {
  try {
    return await probe;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error
      && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) throw new StudioSourceUnavailableError(error);
    throw error;
  }
}

function matchesLocalStudioGrant(context: LocalStudioGrantContext | undefined, request: LocalStudioGrantContext): boolean {
  return context === undefined || context.revision === request.revision && sameSessionScope(context.scope, request.scope);
}

interface PendingStudioIntake {
  readonly owner: string;
  readonly epoch: string;
  readonly createdAt: number;
  readonly message: Extract<SourceDropMessage, { type: 'preview-uris' }>;
  authorized: boolean;
}

/**
 * Host-side result for the editor's Open Navigator bridge.  The Webview must
 * render this result instead of inferring authorization from the fact that a
 * focus command was accepted.  Source contents and provider details stay out
 * of this contract; the shared transport adapter maps these facets to its
 * versioned protocol payload.
 */
export type NavigatorBridgeResult = NavigatorBridgeResultV1;

export interface NavigatorBridgeTarget {
  readonly documentId: string;
  readonly sourceUri: string;
}

interface EntitySelection { readonly entity: NavigatorEntity }

interface SourceStatus { phase: 'loading' | 'error'; detail?: string; readonly owner?: object }
interface ObservedFingerprint { readonly baseline: string; readonly fingerprint: string }
type SessionCatalogOpener = (path: string) => Promise<SessionCatalogPort>;
const defaultCatalogOpener: SessionCatalogOpener = (path) => CatalogStore.open(path);
export type ConfirmSplitRoot = (roots: { readonly rootUri: string; readonly stateRootUri: string; readonly replacesLegacy?: true }) => Promise<boolean>;

interface DetectedCodexConsent {
  readonly rootUri: string;
  readonly previous: readonly AuthorizedSourceSetting[];
}

export class SessionNavigatorService implements vscode.Disposable {
  readonly #context: vscode.ExtensionContext;
  readonly #revealRegistry: RevealIntentRegistry;
  readonly #changed = new vscode.EventEmitter<StudioSessionsChange | void>();
  readonly #providers = new Map<string, SessionNavigatorProvider>();
  readonly #sourceStatus = new Map<string, SourceStatus>();
  readonly #sourceControllers = new SourceControllerRegistry();
  readonly #intake: SourcePreviewService;
  readonly #collections: CollectionsMetadataService;
  readonly #previewRegistration: vscode.Disposable;
  #store: SessionCatalogPort | undefined;
  #openingStore: Promise<SessionCatalogPort> | undefined;
  #refreshing: Promise<ReadonlyMap<string, SourceRefreshOutcome>> | undefined;
  #scanController: AbortController | undefined;
  #probeController: AbortController | undefined;
  #probeFlight: Promise<void> | undefined;
  #pollingScope = '';
  /** Only an explicit refresh admits a source to background probing. */
  readonly #pollingSources = new Set<string>();
  readonly #lastSourceChecks = new Map<string, string>();
  #refreshAgain = false;
  #queuedRefreshSources: ReadonlySet<string> | null | undefined;
  readonly #observedFingerprints = new Map<string, ObservedFingerprint>();
  readonly #pageFlights = new Map<string, Promise<CatalogPageLoadResult>>();
  readonly #pageControllers = new Map<string, AbortController>();
  readonly #sourceEpochs = new Map<string, number>();
  /**
   * A Claude directory can be visible before its first metadata records are
   * readable (for example while a transcript is still being appended). Keep
   * that bounded empty page provisional instead of replacing a usable catalog
   * with a misleading zero-session partial index.
   */
  readonly #transientEmptyScans = new Map<string, number>();
  #initialized = false;
  // A saved-file Collection action grants a source without starting background
  // work. Explicit Refresh (or a new extension session) admits these sources.
  readonly #metadataOnlySourceIds = new Map<string, symbol>();
  readonly #pendingStudioSourceGrants = new Map<string, PendingStudioSourceGrant>();
  readonly #inlinePreviewOperations = new Map<string, InlinePreviewReceipt>();
  readonly #completedStudioSourceGrants = new Map<string, { readonly owner: string; readonly grantId: string; readonly providerId: StudioSessionProvider; readonly sourceId: string; readonly resumeIntakeId?: string; readonly context?: LocalStudioGrantContext }>();
  readonly #confirmingStudioSourceGrants = new Set<string>();
  readonly #studioIntakeOwners = new Map<string, string>();
  readonly #pendingStudioIntakes = new Map<string, PendingStudioIntake>();
  #sourceMutationTail: Promise<unknown> = Promise.resolve();
  #metadataOnlySourceSettings: readonly AuthorizedSourceSetting[] | undefined;
  readonly #embeddedBrowseFlows = new Map<string, EmbeddedBrowseFlow>();
  #deferredEmbeddedSourceSettingsChange = false;
  #deferredEmbeddedEnabledChange = false;
  #windowFocused = false;
  #probeTimer: NodeJS.Timeout | undefined;
  #disposed = false;
  #revealSequence = 0;
  readonly #panelRevealOrder = new Map<string, { arrival: number; accepted: number }>();
  #openArrival = 0;
  #acceptedOpenArrival = 0;
  #opening: Promise<NavigatorBridgeResult> | undefined;
  public readonly previews: SessionPreviews;
  private readonly catalogOpener: SessionCatalogOpener;
  readonly #confirmSplitRoot: ConfirmSplitRoot | undefined;
  public readonly embeddedSessions: EmbeddedSessions;
  public readonly onDidChange = this.#changed.event;

  /** Reader intake reuses existing source grants; new grants are confirmed in the SPA. */
  public async handleStudioIntake(message: SourceDropMessage, signal: AbortSignal, isCurrent: () => boolean,
    callbacks: StudioIntakeCallbacks, binding: { readonly viewId: string; readonly epoch: string } = { viewId: '@direct', epoch: '@direct' }): Promise<IntakeStatusReply> {
    const current = (): boolean => !this.#disposed && !signal.aborted && isCurrent()
      && (binding.viewId === '@direct' || this.#studioIntakeOwners.get(binding.viewId) === binding.epoch);
    const idle = (): IntakeStatusReply => createIntakeStatusReply('idle', 'No source was opened.');
    if (!current()) return idle();
    if (binding.viewId !== '@direct' && this.#studioIntakeOwners.get(binding.viewId) !== binding.epoch) return idle();
    if (message.type === 'resume-intake') {
      const intent = this.#pendingStudioIntakes.get(message.intakeId);
      if (intent === undefined || !intent.authorized || intent.owner !== binding.viewId || intent.epoch !== binding.epoch || Date.now() - intent.createdAt > 5 * 60_000) return idle();
      // Resume is one-use. Material import owns durable delivery/recovery after this boundary.
      this.#pendingStudioIntakes.delete(message.intakeId);
      const uri = await validateLocalSourceUri(intent.message.uris[0]);
      if (!current() || uri.toString(true) !== intent.message.uris[0] || this.studioSourceGrant(uri) === undefined) return idle();
      return runStudioIntake(intent.message, signal, current, callbacks, { authorizeFile: async () => true, chooseFolder: async () => {} });
    }
    if (message.type === 'import-jsonl') return runStudioIntake(message, signal, current, callbacks, { authorizeFile: async () => true, chooseFolder: async () => {} });
    const selected = message.type === 'preview-uris' ? [vscode.Uri.parse(message.uris[0], true)]
      : await vscode.window.showOpenDialog({ canSelectFiles: message.type === 'pick-files', canSelectFolders: message.type === 'pick-folder', canSelectMany: false, openLabel: 'Select source' });
    if (selected === undefined || selected.length !== 1 || !current()) return idle();
    const canonical = await validateLocalSourceUri(selected[0]!.toString(true));
    const details = await lstat(canonical.fsPath).catch(rejectSourceAccess);
    const sourceKind = details.isDirectory() ? 'folder' : 'file';
    if (!current() || (message.type === 'pick-folder' ? sourceKind !== 'folder' : sourceKind !== 'file')) return idle();
    if (sourceKind === 'file' && this.studioSourceGrant(canonical) !== undefined) {
      return runStudioIntake({ intakeProtocolVersion: 1, type: 'preview-uris', uris: [canonical.toString(true)] }, signal, current, callbacks, { authorizeFile: async () => true, chooseFolder: async () => {} });
    }
    const grantId = randomUUID(); const operationId = randomUUID(); const intakeId = sourceKind === 'file' ? randomUUID() : undefined;
    const displayName = safeStudioSourceDisplayName(canonical);
    const settingsTarget = this.configurationTarget(SOURCES_SETTING);
    this.#pendingStudioSourceGrants.set(grantId, { owner: binding.viewId, ownerEpoch: binding.epoch, operationId, createdAt: Date.now(), displayName, settingsTarget, sourceKind, uris: [canonical], providerId: 'generic', ...(intakeId === undefined ? {} : { intakeId }) });
    if (intakeId !== undefined) this.#pendingStudioIntakes.set(intakeId, { owner: binding.viewId, epoch: binding.epoch, createdAt: Date.now(), message: { intakeProtocolVersion: 1, type: 'preview-uris', uris: [canonical.toString(true)] }, authorized: false });
    this.pruneStudioSourceGrants();
    return { ...createIntakeStatusReply('idle', 'Confirm source access in the Sessions menu.'), sourceGrant: { grantId, displayName, sourceKind, providerId: 'generic', settingsScope: settingsTarget === vscode.ConfigurationTarget.Workspace ? 'workspace' : 'user' }, sourceGrantOperationId: operationId };
  }

  public setStudioIntakeOwner(viewId: string, epoch?: string): void {
    if (epoch !== undefined && this.#studioIntakeOwners.get(viewId) === epoch) return;
    for (const [id, grant] of this.#pendingStudioSourceGrants) if (grant.owner === viewId) this.#pendingStudioSourceGrants.delete(id);
    for (const [id, intake] of this.#pendingStudioIntakes) if (intake.owner === viewId) this.#pendingStudioIntakes.delete(id);
    for (const [id, completed] of this.#completedStudioSourceGrants) if (completed.owner === viewId) this.#completedStudioSourceGrants.delete(id);
    if (epoch === undefined) this.#studioIntakeOwners.delete(viewId); else this.#studioIntakeOwners.set(viewId, epoch);
  }

  public handleEmbeddedSessions(viewId: string, request: StudioSessionsRequest, signal: AbortSignal, isCurrent: () => boolean,
    openValidatedTarget?: SessionNavigatorValidatedTargetOpener,
    onPageCommitted?: (current: () => boolean) => OnCatalogPageCommitted,
    openOrder: 'panel' | 'shared' = 'shared'): Promise<StudioSessionsReply> {
    return this.embeddedSessions.handle(viewId, request, signal, isCurrent, () => {
      if (openOrder === 'panel') {
        const order = this.#panelRevealOrder.get(viewId) ?? { arrival: 0, accepted: 0 };
        this.#panelRevealOrder.set(viewId, order);
        const arrival = ++order.arrival;
        return async (entity, current, openSignal, presentation) => {
          if (!current() || arrival < order.accepted) return 'stale';
          order.accepted = arrival;
          const isLatest = () => this.#panelRevealOrder.get(viewId) === order && order.accepted === arrival;
          return (await this.revealSelected({ entity }, current, openSignal, presentation, undefined, openValidatedTarget, isLatest))?.outcome;
        };
      }
      const arrival = ++this.#openArrival;
      return async (entity, current, openSignal, presentation) => {
        if (!current() || arrival < this.#acceptedOpenArrival) return 'stale';
        this.#acceptedOpenArrival = arrival;
        const sequence = ++this.#revealSequence;
        return (await this.revealSelected({ entity }, current, openSignal, presentation, undefined, openValidatedTarget, () => sequence === this.#revealSequence))?.outcome;
      };
    }, onPageCommitted, openOrder === 'panel' && openValidatedTarget !== undefined);
  }

  /** Shared SPA command surface for collection and source/session context actions. */
  public async handleStudioCollections(request: StudioSessionsRequest, signal: AbortSignal, isCurrent: () => boolean, owner = '@direct'): Promise<StudioSessionsReply> {
    const done = (outcome: Extract<StudioSessionsReply, { type: 'done' }>['outcome'], selectedSourceId?: string, resumeIntakeId?: string, reason?: StudioSessionsFailureReason): StudioSessionsReply => ({
      version: 1, revision: request.revision, type: 'done', outcome, ...(outcome !== 'accepted' || selectedSourceId === undefined ? {} : { selectedSourceId }), ...(outcome !== 'accepted' || resumeIntakeId === undefined ? {} : { resumeIntakeId }),
      ...(reason === undefined ? {} : { reason }),
    });
    const unavailableGrant = (reason: StudioSessionsFailureReason = 'grant-invalid'): StudioSessionsReply => done('unavailable', undefined, undefined, reason);
    if (signal.aborted || this.#disposed || !isCurrent()) return done('cancelled');
    let confirmingGrant: string | undefined;
    try {
      if (request.type === 'add-source') {
        if (request.action === 'create-inline-preview') {
          const check = checkStudioImportText(request.text);
          if (!check.ok) return { version: 1, revision: request.revision, type: 'done', outcome: 'failed',
            importError: { code: check.code, ...(check.line === undefined ? {} : { line: check.line }) } };
          const preview = await this.createInlineStudioPreview(request, check.records, owner, signal);
          if (signal.aborted || !isCurrent()) return done('cancelled');
          if (preview === undefined) return done('failed');
          return { version: 1, revision: request.revision, type: 'inline-preview-created', operationId: request.operationId, previewId: preview.id };
        }
        if (request.action === 'drop-uri') {
          const canonical = await validateLocalSourceUri(request.uris[0]).catch(() => undefined);
          if (signal.aborted || !isCurrent()) return done('cancelled');
          if (canonical === undefined || !hasJsonlExtension(canonical.fsPath) || !(await lstat(canonical.fsPath).catch(() => undefined))?.isFile()) return done('unavailable', undefined, undefined, 'source-unavailable');
          if (signal.aborted || !isCurrent()) return done('cancelled');
          const sourceId = this.studioSourceGrant(canonical);
          return sourceId === undefined ? this.prepareLocalStudioSourceGrant([canonical], 'file', request.operationId, request.revision, owner, request) : done('accepted', sourceId);
        }
        if (request.action === 'paste') {
          const preview = await this.#intake.previewText(request.text, signal);
          if (preview === undefined || signal.aborted || !isCurrent()) return done('cancelled');
          return { version: 1, revision: request.revision, type: 'previews', previews: this.previewRows() };
        }
        if (request.action === 'agent') return await this.prepareDetectedStudioSourceGrant(request.providerId, request.operationId, request.revision, signal, isCurrent, owner);
        return await this.preparePickedStudioSourceGrant(request.action, request.operationId, request.revision, signal, isCurrent, owner,
          request.intent === 'import-source' ? request : undefined);
      }
      if (request.type === 'connect') {
        return await this.prepareDetectedStudioSourceGrant(request.providerId, request.operationId, request.revision, signal, isCurrent, owner);
      }
      if (request.type === 'source-grant-confirm') {
        if (!STUDIO_SESSION_PROVIDERS.includes(request.providerId)) return done('failed');
        const completed = this.#completedStudioSourceGrants.get(request.operationId);
        if (completed !== undefined) return completed.owner === owner && completed.grantId === request.grantId && completed.providerId === request.providerId && matchesLocalStudioGrant(completed.context, request)
          ? done('accepted', completed.sourceId, completed.resumeIntakeId) : done('failed', undefined, undefined, 'grant-invalid');
        const grant = this.#pendingStudioSourceGrants.get(request.grantId);
        if (grant !== undefined && (grant.operationId !== request.operationId || grant.owner !== owner || !matchesLocalStudioGrant(grant.context, request)
          || (grant.ownerEpoch !== undefined && owner !== '@direct' && this.#studioIntakeOwners.get(owner) !== grant.ownerEpoch))) return unavailableGrant();
        if (this.#confirmingStudioSourceGrants.has(request.grantId)) return unavailableGrant();
        if (grant === undefined || (grant.providerId !== undefined && grant.providerId !== request.providerId)) {
          this.#pendingStudioSourceGrants.delete(request.grantId);
          return unavailableGrant();
        }
        if (Date.now() - grant.createdAt > 5 * 60_000) {
          this.#pendingStudioSourceGrants.delete(request.grantId);
          return unavailableGrant('grant-expired');
        }
        if (!this.isStudioSourceGrantCurrent(grant)) { this.#pendingStudioSourceGrants.delete(request.grantId); return unavailableGrant(); }
        this.#confirmingStudioSourceGrants.add(request.grantId);
        confirmingGrant = request.grantId;
        const cancelled = () => this.#disposed || Date.now() - grant.createdAt > 5 * 60_000 || signal.aborted || !isCurrent()
          || this.#pendingStudioSourceGrants.get(request.grantId) !== grant || !this.isStudioSourceGrantCurrent(grant)
          || (grant.ownerEpoch !== undefined && owner !== '@direct' && this.#studioIntakeOwners.get(owner) !== grant.ownerEpoch);
        const settings: AuthorizedSourceSetting[] = [];
        for (const selectedUri of grant.uris) {
          if (signal.aborted || !isCurrent()) return done('cancelled');
          const canonical = await recheckStudioSource(validateLocalSourceUri(selectedUri.toString(true)));
          if (this.#disposed || signal.aborted || !isCurrent()) return done('cancelled');
          if (!sameLocalPath(canonical.fsPath, selectedUri.fsPath)) return unavailableGrant();
          const details = await recheckStudioSource(lstat(canonical.fsPath));
          if (this.#disposed || signal.aborted || !isCurrent()) return done('cancelled');
          if (grant.sourceKind === 'file' && !details.isFile()) return unavailableGrant();
          if (grant.sourceKind === 'folder' && !details.isDirectory()) return unavailableGrant();
          if (grant.sourceKind === 'agent' && !details.isDirectory() && !details.isFile()) return unavailableGrant();
          const stateRoot = grant.detectedSource?.setting.stateRootUri;
          const state = stateRoot === undefined ? undefined : await recheckStudioSource(validateLocalSourceUri(stateRoot));
          if (this.#disposed || signal.aborted || !isCurrent()) return done('cancelled');
          if (state !== undefined) {
            if (!sameLocalPath(state.fsPath, vscode.Uri.parse(stateRoot!).fsPath)) return unavailableGrant();
            const stateDetails = await recheckStudioSource(lstat(state.fsPath));
            if (this.#disposed || signal.aborted || !isCurrent()) return done('cancelled');
            if (!stateDetails.isDirectory()) return unavailableGrant();
          }
          settings.push({ provider: request.providerId, rootUri: canonical.toString(true), ...(state === undefined ? {} : { stateRootUri: state.toString(true) }) });
        }
        if (settings.length === 0) return unavailableGrant();
        if (cancelled()) return Date.now() - grant.createdAt > 5 * 60_000 ? unavailableGrant('grant-expired') : done('cancelled');
        const split = settings.find(setting => setting.provider === 'codex' && setting.stateRootUri !== undefined
          && !sameLocalPath(vscode.Uri.parse(setting.rootUri).fsPath, vscode.Uri.parse(setting.stateRootUri).fsPath));
        let consent: DetectedCodexConsent | undefined;
        if (split !== undefined) {
          if (grant.detectedSource === undefined) return unavailableGrant();
          consent = { rootUri: split.rootUri, previous: this.configuredCodexSourcesForRoot(split.rootUri) };
          const replacesLegacy = consent.previous.some(setting => setting.stateRootUri === undefined);
          const accepted = await this.#confirmSplitRoot?.({ rootUri: split.rootUri, stateRootUri: split.stateRootUri!, ...(replacesLegacy ? { replacesLegacy: true } : {}) });
          if (accepted !== true || cancelled()) {
            if (this.#pendingStudioSourceGrants.get(request.grantId) === grant) this.#pendingStudioSourceGrants.delete(request.grantId);
            return Date.now() - grant.createdAt > 5 * 60_000 ? unavailableGrant('grant-expired') : done('cancelled');
          }
          if (!sameConsentSourceSettings(this.configuredCodexSourcesForRoot(consent.rootUri), consent.previous)) return unavailableGrant();
        }
        if (!await this.authorizeSourceSettings(settings, cancelled, false, grant.metadataOnly === true, grant.sourceKind, consent, grant.settingsTarget)) {
          const acknowledged = this.#completedStudioSourceGrants.get(request.operationId);
          return acknowledged?.owner === owner && acknowledged.grantId === request.grantId ? done('accepted', acknowledged.sourceId, acknowledged.resumeIntakeId)
            : Date.now() - grant.createdAt > 5 * 60_000 ? unavailableGrant('grant-expired') : done('cancelled');
        }
        if (grant.metadataOnly) await this.registerSavedFileMetadata();
        const selectedSourceId = sourceIdFor(settings.at(-1)!);
        this.#pendingStudioSourceGrants.delete(request.grantId);
        if (grant.intakeId !== undefined) { const intent = this.#pendingStudioIntakes.get(grant.intakeId); if (intent !== undefined) intent.authorized = true; }
        this.#completedStudioSourceGrants.set(request.operationId, { owner, grantId: request.grantId, providerId: request.providerId, sourceId: selectedSourceId,
          ...(grant.context === undefined ? {} : { context: grant.context }), ...(grant.intakeId === undefined ? {} : { resumeIntakeId: grant.intakeId }) });
        while (this.#completedStudioSourceGrants.size > 64) this.#completedStudioSourceGrants.delete(this.#completedStudioSourceGrants.keys().next().value!);
        return done(isCurrent() ? 'accepted' : 'stale', selectedSourceId, grant.intakeId);
      }
      if (request.type === 'source-grant-cancel') {
        const grant = this.#pendingStudioSourceGrants.get(request.grantId);
        if (grant !== undefined && (grant.operationId !== request.operationId || grant.owner !== owner || !matchesLocalStudioGrant(grant.context, request))) return done('unavailable');
        if (this.#completedStudioSourceGrants.has(request.operationId)) return done('unavailable');
        this.#pendingStudioSourceGrants.delete(request.grantId);
        if (grant?.intakeId !== undefined) this.#pendingStudioIntakes.delete(grant.intakeId);
        return done(isCurrent() ? 'cancelled' : 'stale');
      }
      if (request.type === 'previews-list') {
        return { version: 1, revision: request.revision, type: 'previews', previews: this.previewRows() };
      }
      if (request.type === 'preview-open') {
        const preview = this.previews.list().find(item => item.id === request.previewId);
        if (preview === undefined) return done('unavailable');
        if (request.presentation !== undefined && (!isStudioResourceOpenPresentation(request.presentation)
          || request.presentation.origin.route !== 'previews' || request.presentation.origin.previewId !== preview.id)) return done('unavailable');
        const presentation = request.presentation === undefined ? undefined : { leftPaneWidth: request.presentation.leftPaneWidth,
          origin: { ...request.presentation.origin, route: 'previews' as const, previewId: preview.id } };
        const prepare = (uri: vscode.Uri) => prepareResourcePresentation(this.#revealRegistry, uri.toString(), presentation, () => !this.#disposed
          && this.previews.list().some(item => item.id === preview.id && (request.target === 'temporary' ? item.sourceUri : item.savedUri)?.toString() === uri.toString()));
        if (request.target === 'temporary') { if (!await this.previews.reopen(request.previewId, prepare, () => !signal.aborted && isCurrent())) return done('unavailable'); }
        else if (preview.savedUri === undefined) return done('unavailable');
        else {
          const finish = prepare(preview.savedUri);
          try { await vscode.commands.executeCommand('vscode.openWith', preview.savedUri, 'jsonlView.editor'); finish?.(true); }
          catch (error) { finish?.(false); throw error; }
        }
        return done(isCurrent() ? 'shown' : 'stale');
      }
      if (request.type === 'preview-save-as') {
        const preview = this.previews.list().find(item => item.id === request.previewId);
        if (preview === undefined) return done('unavailable');
        if (request.presentation !== undefined && (!isStudioResourceOpenPresentation(request.presentation)
          || request.presentation.origin.route !== 'previews' || request.presentation.origin.previewId !== preview.id)) return done('unavailable');
        const presentation = request.presentation === undefined ? undefined : { leftPaneWidth: request.presentation.leftPaneWidth,
          origin: { ...request.presentation.origin, route: 'previews' as const, previewId: preview.id } };
        const result = await this.previews.saveAs(preview.sourceUri, () => !signal.aborted && isCurrent(),
          uri => prepareResourcePresentation(this.#revealRegistry, uri.toString(), presentation, () => !this.#disposed
            && this.previews.list().some(item => item.id === preview.id && item.savedUri?.toString() === uri.toString())));
        return done(result === 'saved' || result === 'saved-open-failed' ? 'accepted' : result === 'cancelled' ? 'cancelled' : 'failed');
      }
      if (request.type === 'preview-add-as-source') {
        const preview = this.previews.list().find(item => item.id === request.previewId);
        if (preview?.savedUri === undefined) return done('unavailable');
        const canonical = await validateLocalSourceUri(preview.savedUri.toString(true));
        const details = await lstat(canonical.fsPath);
        if (!details.isFile() || this.previewForId(request.previewId)?.savedUri?.toString() !== preview.savedUri.toString()) return done('unavailable');
        const grantId = randomUUID();
        const displayName = safeStudioSourceDisplayName(canonical);
        const settingsTarget = this.configurationTarget(SOURCES_SETTING);
        this.#pendingStudioSourceGrants.set(grantId, { owner, operationId: request.operationId, createdAt: Date.now(), displayName, settingsTarget, sourceKind: 'file', uris: [canonical], providerId: 'generic', metadataOnly: true });
        this.pruneStudioSourceGrants();
        return { version: 1, revision: request.revision, type: 'source-grant', grant: { grantId, displayName, sourceKind: 'file', providerId: 'generic', settingsScope: settingsTarget === vscode.ConfigurationTarget.Workspace ? 'workspace' : 'user' } };
      }
      if (request.type === 'preview-file-into') {
        const preview = this.previews.list().find(item => item.id === request.previewId);
        if (preview?.savedUri === undefined || !/\.(?:jsonl|ndjson)$/iu.test(basename(preview.savedUri.fsPath))) return done('unavailable');
        const canonical = await validateLocalSourceUri(preview.savedUri.toString(true));
        const details = await lstat(canonical.fsPath);
        if (!details.isFile() || signal.aborted || !isCurrent()) return done('unavailable');
        const setting: AuthorizedSourceSetting = { provider: 'generic', rootUri: canonical.toString(true) };
        if (!await this.authorizeSourceSetting(setting, () => signal.aborted || !isCurrent(), false, true)) return done('cancelled');
        await this.registerSavedFileMetadata();
        if (signal.aborted || !isCurrent() || this.previewForId(request.previewId)?.savedUri?.toString() !== preview.savedUri.toString()) return done('stale');
        await this.#collections.mutateForStudio({ action: 'addEntry', collectionId: request.collectionId,
          identity: { providerId: 'generic', sourceId: sourceIdFor(setting), nativeId: '@file', referenceKind: 'file' } }, request.metadataRevision, request.operationId);
        return done(isCurrent() ? 'accepted' : 'stale');
      }
      if (request.type === 'collections-retry') {
        await this.#collections.retryForStudio();
        return done(isCurrent() ? 'accepted' : 'stale');
      }
      if (request.type === 'collections-list') {
        await this.ensureStore(false);
        const page = await this.#collections.listForStudio(request.collectionId, request.cursor);
        return { version: 1, revision: request.revision, type: 'collections', metadataRevision: page.metadataRevision, collections: page.collections.map(item => ({ ...item })), entries: page.entries.map(item => ({ ...item })), ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }) };
      }
      if (request.type === 'set-sort') {
        await this.setSort(request.sort);
        return done(isCurrent() ? 'accepted' : 'stale');
      }
      if (request.type === 'collection-mutate') {
        await this.#collections.mutateForStudio(request.mutation, request.metadataRevision, request.operationId);
        return done(isCurrent() ? 'accepted' : 'stale');
      }
      if (request.type === 'collection-select-reference') {
        if (request.purpose === 'add') {
          await this.#collections.mutateForStudio({ action: 'addEntry', collectionId: request.collectionId, identity: request.identity,
            ...(request.expectedGeneration === undefined ? {} : { expectedGeneration: request.expectedGeneration }) }, request.metadataRevision, request.operationId);
        } else {
          await this.#collections.mutateForStudio({ action: 'rebindEntry', collectionId: request.collectionId, entryId: request.entryId, identity: request.identity,
            ...(request.expectedGeneration === undefined ? {} : { expectedGeneration: request.expectedGeneration }),
            ...(request.expectedOriginalGeneration === undefined ? {} : { expectedOriginalGeneration: request.expectedOriginalGeneration }) }, request.metadataRevision, request.operationId);
        }
        return done(isCurrent() ? 'accepted' : 'stale');
      }
      if (request.type === 'collection-open') {
        const opened = await this.#collections.openForStudio(request.selected.collectionId, request.selected.entryId, () => !signal.aborted && isCurrent(), request.presentation);
        return done(!isCurrent() ? 'stale' : opened ? 'shown' : 'unavailable');
      }
      if (request.type === 'source-remove') {
        const setting = this.registeredSettings().find(candidate => sourceIdFor(candidate) === request.selected.sourceId);
        const generation = this.#store?.getSourcePageState(request.selected.sourceId)?.generation;
        if (setting === undefined || (generation !== undefined && generation !== request.selected.generation && request.selected.generation !== 'unscanned')) return done('stale');
        const removed = await this.removeSourceById(request.selected.sourceId, () => signal.aborted || !isCurrent()
          || (this.#store?.getSourcePageState(request.selected.sourceId)?.generation ?? request.selected.generation) !== request.selected.generation);
        return done(signal.aborted ? 'cancelled' : !isCurrent() ? 'stale' : removed ? 'accepted' : 'stale');
      }
      if (request.type === 'source-action') {
        if (!this.registeredSettings().some(setting => sourceIdFor(setting) === request.selected.sourceId)) return done('unavailable');
        const source = this.#store?.listSources().find(candidate => candidate.sourceId === request.selected.sourceId);
        if (source === undefined || (request.selected.generation !== 'unscanned' && source.generation !== request.selected.generation)) return done('stale');
        if (request.action === 'file-into') {
          const setting = this.settings().find(candidate => sourceIdFor(candidate) === source.sourceId);
          if (setting === undefined) return done('unavailable');
          const referenceKind = catalogSourceKind(setting) === 'exact_file' ? 'file' : 'source';
          await this.#collections.mutateForStudio({ action: 'addEntry', collectionId: request.collectionId,
            identity: { providerId: setting.provider, sourceId: source.sourceId, nativeId: referenceKind === 'file' ? '@file' : '@source', referenceKind },
            ...(request.selected.generation === 'unscanned' ? {} : { expectedGeneration: request.selected.generation }) }, request.metadataRevision, request.operationId);
          return done(isCurrent() ? 'accepted' : 'stale');
        }
        return done(await this.runSourceAction(source, request.action, signal, isCurrent));
      }
      if (request.type === 'session-action') {
        const entity = this.#store?.getEntity(request.selected.sourceId, request.selected.nativeId);
        if (entity === undefined || entity.generation !== request.selected.generation) return done('stale');
        if (!this.registeredSettings().some(setting => sourceIdFor(setting) === entity.sourceId && setting.provider === entity.provider)) return done('unavailable');
        if (request.action === 'file-into') {
          await this.#collections.mutateForStudio({ action: 'addEntry', collectionId: request.collectionId,
            identity: { providerId: entity.provider, sourceId: entity.sourceId, nativeId: entity.nativeId, referenceKind: 'session' },
            expectedGeneration: request.selected.generation }, request.metadataRevision, request.operationId);
          return done(isCurrent() ? 'accepted' : 'stale');
        }
        return done(await this.runSessionAction(entity, request.action, signal, isCurrent));
      }
      return done('unavailable');
    } catch (error) {
      if (this.#disposed || signal.aborted || !isCurrent()) return done('cancelled');
      if (error instanceof StudioSourceUnavailableError
        || (error instanceof CollectionsError && error.code === 'SOURCE_UNAVAILABLE')) return done('unavailable');
      return done('failed');
    } finally {
      if (confirmingGrant !== undefined) this.#confirmingStudioSourceGrants.delete(confirmingGrant);
    }
  }

  private previewRows() {
    return this.previews.list().slice().reverse().map(preview => ({
      previewId: preview.id,
      createdAt: preview.createdAt,
      recordCount: preview.recordCount,
      sizeBytes: preview.sizeBytes,
      status: preview.status,
      savedCopy: preview.savedUri !== undefined,
    }));
  }

  private async createInlineStudioPreview(request: Extract<StudioSessionsRequest, { action: 'create-inline-preview' }>, records: number, owner: string, signal: AbortSignal): Promise<SessionPreview | undefined> {
    const { provider, sort, sourceId } = request.scope;
    const key = JSON.stringify([owner, provider, sort, sourceId, request.operationId]);
    const now = Date.now();
    const live = new Set(this.previews.list().map(preview => preview.id));
    for (const [operation, receipt] of this.#inlinePreviewOperations) {
      if (receipt.completedAt !== undefined && (now - receipt.completedAt > 5 * 60_000 || (receipt.previewId !== undefined && !live.has(receipt.previewId)))) this.#inlinePreviewOperations.delete(operation);
    }
    const fingerprint = createHash('sha256').update(request.text).digest('hex');
    const existing = this.#inlinePreviewOperations.get(key);
    if (existing !== undefined) return existing.fingerprint === fingerprint ? existing.result : undefined;
    if (this.#inlinePreviewOperations.size >= 32) {
      const completed = [...this.#inlinePreviewOperations].find(([, receipt]) => receipt.completedAt !== undefined);
      if (completed === undefined) return undefined;
      this.#inlinePreviewOperations.delete(completed[0]);
    }
    const receipt: InlinePreviewReceipt = {
      fingerprint,
      result: this.previews.create(request.text, records, signal).then(preview => {
        if (preview === undefined) this.#inlinePreviewOperations.delete(key);
        else { receipt.completedAt = Date.now(); receipt.previewId = preview.id; }
        return preview;
      }, error => {
        this.#inlinePreviewOperations.delete(key);
        throw error;
      }),
    };
    this.#inlinePreviewOperations.set(key, receipt);
    return receipt.result;
  }

  private async prepareDetectedStudioSourceGrant(providerId: StudioSessionProvider, operationId: string, revision: number, signal: AbortSignal,
    isCurrent: () => boolean, owner: string): Promise<StudioSessionsReply> {
    const detected = discoverDefaultSources().find(setting => setting.provider === providerId);
    if (signal.aborted || !isCurrent()) return { version: 1, revision, type: 'done', outcome: 'cancelled' };
    if (detected === undefined) return { version: 1, revision, type: 'done', outcome: 'unavailable', reason: 'source-unavailable' };
    const grantId = randomUUID();
    const uri = vscode.Uri.parse(detected.rootUri);
    const displayName = safeStudioSourceDisplayName(uri);
    const settingsTarget = this.configurationTarget(SOURCES_SETTING);
    this.#pendingStudioSourceGrants.set(grantId, { owner, operationId, createdAt: Date.now(), displayName, settingsTarget, sourceKind: 'agent', uris: [uri], providerId,
      detectedSource: { setting: { ...detected }, sourceId: sourceIdFor(detected) } });
    this.pruneStudioSourceGrants();
    return { version: 1, revision, type: 'source-grant', grant: { grantId, displayName, sourceKind: 'agent', providerId, settingsScope: settingsTarget === vscode.ConfigurationTarget.Workspace ? 'workspace' : 'user' } };
  }

  private isStudioSourceGrantCurrent(grant: PendingStudioSourceGrant): boolean {
    if (this.configurationTarget(SOURCES_SETTING) !== grant.settingsTarget) return false;
    if (grant.detectedSource === undefined) return true;
    const { setting, sourceId } = grant.detectedSource;
    const current = discoverDefaultSources().find(candidate => candidate.provider === setting.provider);
    return current !== undefined && current.rootUri === setting.rootUri
      && (current.stateRootUri ?? current.rootUri) === (setting.stateRootUri ?? setting.rootUri) && sourceIdFor(current) === sourceId;
  }

  private async preparePickedStudioSourceGrant(action: 'file' | 'folder', operationId: string, revision: number, signal: AbortSignal,
    isCurrent: () => boolean, owner: string, context?: LocalStudioGrantContext): Promise<StudioSessionsReply> {
    const selected = await vscode.window.showOpenDialog({
      canSelectFiles: action === 'file',
      canSelectFolders: action === 'folder',
      canSelectMany: action === 'file',
      openLabel: 'Select source',
      ...(action === 'file' ? { filters: { 'JSONL / NDJSON': ['jsonl', 'ndjson'], 'All files': ['*'] } } : {}),
    });
    if (selected === undefined || signal.aborted || !isCurrent()) return { version: 1, revision, type: 'done', outcome: 'cancelled' };
    if (selected.length > 32) return { version: 1, revision, type: 'done', outcome: 'failed' };
    const canonical: vscode.Uri[] = [];
    for (const candidate of selected) {
      if (signal.aborted || !isCurrent()) return { version: 1, revision, type: 'done', outcome: 'cancelled' };
      const uri = await validateLocalSourceUri(candidate.toString(true));
      const details = await lstat(uri.fsPath);
      if (action === 'file' ? !details.isFile() : !details.isDirectory()) return { version: 1, revision, type: 'done', outcome: 'unavailable' };
      if (!canonical.some(existing => sameLocalPath(existing.fsPath, uri.fsPath))) canonical.push(uri);
    }
    if (canonical.length === 0) return { version: 1, revision, type: 'done', outcome: 'cancelled' };
    if (signal.aborted || !isCurrent()) return { version: 1, revision, type: 'done', outcome: 'cancelled' };
    return this.prepareLocalStudioSourceGrant(canonical, action, operationId, revision, owner, context);
  }

  private prepareLocalStudioSourceGrant(canonical: readonly vscode.Uri[], action: 'file' | 'folder', operationId: string, revision: number, owner: string, context?: LocalStudioGrantContext): StudioSessionsReply {
    const grantId = randomUUID();
    const displayName = canonical.length === 1 ? safeStudioSourceDisplayName(canonical[0]!) : String(canonical.length) + ' files selected';
    const settingsTarget = this.configurationTarget(SOURCES_SETTING);
    this.#pendingStudioSourceGrants.set(grantId, { owner, operationId, createdAt: Date.now(), displayName, settingsTarget, sourceKind: action, uris: canonical, providerId: 'generic',
      ...(context === undefined ? {} : { context: { revision, scope: { ...context.scope } } }) });
    this.pruneStudioSourceGrants();
    return { version: 1, revision, type: 'source-grant', grant: { grantId, displayName, sourceKind: action, providerId: 'generic', settingsScope: settingsTarget === vscode.ConfigurationTarget.Workspace ? 'workspace' : 'user' } };
  }

  private pruneStudioSourceGrants(): void {
    const now = Date.now();
    for (const [grantId, grant] of this.#pendingStudioSourceGrants) if (now - grant.createdAt > 5 * 60_000) this.#pendingStudioSourceGrants.delete(grantId);
    while (this.#pendingStudioSourceGrants.size > 32) this.#pendingStudioSourceGrants.delete(this.#pendingStudioSourceGrants.keys().next().value!);
    for (const [id, intake] of this.#pendingStudioIntakes) if (now - intake.createdAt > 5 * 60_000) this.#pendingStudioIntakes.delete(id);
    while (this.#pendingStudioIntakes.size > 32) this.#pendingStudioIntakes.delete(this.#pendingStudioIntakes.keys().next().value!);
  }

  private async runSourceAction(source: NavigatorSourceSummary, action: 'reveal' | 'terminal' | 'copy-path' | 'copy-relative', signal: AbortSignal, isCurrent: () => boolean): Promise<StudioPlatformActionOutcome> {
    if (signal.aborted || this.#disposed) return 'cancelled';
    if (!isCurrent()) return 'stale';
    if (!this.isEnabled()) return 'unavailable';
    const root = this.#store?.getSourceRoot(source.sourceId);
    if (root === undefined || this.settings().every(setting => sourceIdFor(setting) !== source.sourceId)) return 'unavailable';
    const uri = vscode.Uri.parse(root);
    if (action === 'copy-path') await vscode.env.clipboard.writeText(uri.fsPath);
    else if (action === 'copy-relative') await vscode.env.clipboard.writeText(vscode.workspace.asRelativePath(uri, false));
    else await vscode.commands.executeCommand(action === 'terminal' ? 'openInIntegratedTerminal' : 'revealInExplorer', uri);
    return signal.aborted || this.#disposed ? 'cancelled' : isCurrent() ? 'shown' : 'stale';
  }

  private async runSessionAction(entity: NavigatorEntity, action: StudioSessionAction, signal: AbortSignal, isCurrent: () => boolean): Promise<StudioPlatformActionOutcome> {
    const unavailable = (): StudioPlatformActionOutcome | undefined => {
      if (signal.aborted || this.#disposed) return 'cancelled';
      if (!isCurrent()) return 'stale';
      if (!this.isEnabled() || !this.settings().some(setting => sourceIdFor(setting) === entity.sourceId && setting.provider === entity.provider)) return 'unavailable';
      return this.#store?.getEntity(entity.sourceId, entity.nativeId)?.generation === entity.generation ? undefined : 'stale';
    };
    const initial = unavailable();
    if (initial !== undefined) return initial;
    if (action === 'copy-id') { await vscode.env.clipboard.writeText(entity.nativeId); return unavailable() ?? 'shown'; }
    const uri = await this.entityUri(entity);
    const beforeDispatch = unavailable();
    if (beforeDispatch !== undefined) return beforeDispatch;
    if (uri === undefined) return 'unavailable';
    if (action === 'open-with') await vscode.commands.executeCommand('vscode.openWith', uri, 'jsonlView.editor');
    else if (action === 'reveal') await vscode.commands.executeCommand('revealFileInOS', uri);
    else if (action === 'terminal') await vscode.commands.executeCommand('openInIntegratedTerminal', uri);
    else if (action === 'copy-path') await vscode.env.clipboard.writeText(uri.fsPath);
    else if (action === 'copy-relative') await vscode.env.clipboard.writeText(vscode.workspace.asRelativePath(uri, false));
    else {
      await vscode.commands.executeCommand('vscode.open', uri);
      const beforeTimeline = unavailable();
      if (beforeTimeline !== undefined) return beforeTimeline;
      await vscode.commands.executeCommand('timeline.focus');
    }
    return unavailable() ?? 'shown';
  }

  private removeSourceById(sourceId: string, cancelled: () => boolean): Promise<boolean> {
    return this.serializeSourceMutation(() => this.publishSourceRemoval(sourceId, cancelled));
  }

  private async publishSourceRemoval(sourceId: string, cancelled: () => boolean): Promise<boolean> {
    if (this.#disposed || cancelled()) return false;
    const publication = this.configurationMutation(SOURCES_SETTING);
    const current = parseAuthorizedSources(vscode.workspace.getConfiguration('jsonlView').get<unknown>(SOURCES_SETTING, []));
    const removed = this.registeredSettings().find((setting) => sourceIdFor(setting) === sourceId);
    const sameDefault = removed === undefined ? undefined : discoverDefaultSources().find((setting) =>
      sourceIdFor({ provider: setting.provider, rootUri: setting.rootUri }) === sourceIdFor({ provider: removed.provider, rootUri: removed.rootUri }),
    );
    this.#scanController?.abort();
    this.invalidateSource(sourceId);
    const excluded = this.#context.globalState.get<string[]>(EXCLUDED_SOURCES_KEY, []);
    const nextExcluded = [...new Set([...excluded, sourceId, ...(sameDefault === undefined ? [] : [sourceIdFor(sameDefault)])])];
    const restoreExclusions = async (): Promise<void> => {
      const acquired = new Set(nextExcluded.filter(id => !excluded.includes(id)));
      const effective = this.#context.globalState.get<string[]>(EXCLUDED_SOURCES_KEY, []);
      const restored = effective.filter(id => !acquired.has(id));
      if (restored.length !== effective.length) await this.#context.globalState.update(EXCLUDED_SOURCES_KEY, restored);
    };
    const next = current.filter((setting) => sourceIdFor(setting) !== sourceId);
    const rollback = async (): Promise<void> => {
      try {
        if (publication.matches(next)) await publication.update(publication.previous);
      } finally { await restoreExclusions(); }
    };
    try {
      await this.#context.globalState.update(EXCLUDED_SOURCES_KEY, nextExcluded);
      if (this.#disposed || cancelled() || !publication.current() || !sameSourceSettings(this.configuredSources(), current)) {
        await restoreExclusions(); return false;
      }
      await publication.update(next);
      if (this.#disposed || cancelled()) { await rollback(); return false; }
      if (!publication.current() || this.configuredSources().some(setting => sourceIdFor(setting) === sourceId)) throw new Error('Source removal was not confirmed by the effective VS Code settings.');
    } catch (error) {
      await rollback();
      throw error;
    }
    this.#store?.syncSources(this.registeredSettings());
    this.#providers.delete(sourceId);
    this.#sourceStatus.delete(sourceId);
    this.#changed.fire(undefined);
    return true;
  }

  public setEmbeddedPanelState(viewId: string, active: boolean, visible: boolean): void {
    this.embeddedSessions.setPanelState(viewId, active, visible);
  }

  public attachEmbeddedPanel(viewId: string, active: boolean, visible: boolean): void {
    this.embeddedSessions.attach(viewId, active, visible);
  }

  public detachEmbeddedPanel(viewId: string): void {
    this.#panelRevealOrder.delete(viewId);
    this.setStudioIntakeOwner(viewId);
    this.embeddedSessions.detach(viewId);
  }

  /** Existing explicit source grants, independent of Navigator enablement. */
  public studioSourceGrant(uri: vscode.Uri): string | undefined {
    if (this.#disposed || uri.scheme !== 'file') return undefined;
    const target = resolve(uri.fsPath);
    const setting = this.configuredSources().find(candidate => {
      try { return isContainedFile(vscode.Uri.parse(candidate.rootUri).fsPath, target); }
      catch { return false; }
    });
    return setting === undefined ? undefined : sourceIdFor(setting);
  }

  /** Existing grants are reusable; new registration must pass the SPA confirmation flow. */
  public async authorizeStudioSource(uri: vscode.Uri, signal: AbortSignal, isCurrent: () => boolean): Promise<string | undefined> {
    if (this.#disposed || signal.aborted || !isCurrent()) return undefined;
    const canonical = await validateLocalSourceUri(uri.toString(true));
    if (signal.aborted || !isCurrent()) return undefined;
    return this.studioSourceGrant(canonical);
  }

  public async openTemporaryStudioUri(uri: vscode.Uri, signal: AbortSignal): Promise<boolean> {
    return await this.#intake.previewUri(uri, signal) !== undefined && !signal.aborted && !this.#disposed;
  }

  /** Compatibility entry routes to the SPA, where provider selection and confirmation live. */
  public async connectStudioAgent(signal: AbortSignal, isCurrent: () => boolean): Promise<IntakeStatusReply> {
    if (this.#disposed || signal.aborted || !isCurrent()) return createIntakeStatusReply('idle', 'Source connection cancelled.');
    await this.focusNavigatorView();
    return createIntakeStatusReply('idle', 'Choose and authorize a source in the Sessions left menu.');
  }

  public async openTemporaryStudioText(text: string, signal: AbortSignal): Promise<boolean> {
    return await this.#intake.previewText(text, signal) !== undefined && !signal.aborted && !this.#disposed;
  }

  private previewForId(id: string): SessionPreview | undefined { return this.previews.list().find(preview => preview.id === id); }

  private async registerSavedFileMetadata(): Promise<void> {
    const store = await this.ensureStore(false);
    if (this.#disposed) return;
    const settings = this.isEnabled() ? this.settings() : this.registeredSettings();
    const inputs: CatalogSourceInput[] = settings.map(setting => ({
      sourceId: sourceIdFor(setting), providerId: setting.provider, sourceKind: catalogSourceKind(setting),
      canonicalUri: setting.rootUri, displayLabel: sourceLabelFor(setting), configRevision: 'explicit-source-setting',
      authorizationState: 'authorized', availabilityState: 'unknown',
    }));
    store.reconcileSourceMetadata(inputs, this.isEnabled());
  }

  public constructor(context: vscode.ExtensionContext, revealRegistry: RevealIntentRegistry, previews = new SessionPreviews(), catalogOpener: SessionCatalogOpener = defaultCatalogOpener, confirmSplitRoot?: ConfirmSplitRoot) {
    this.#context = context;
    this.#revealRegistry = revealRegistry;
    this.previews = previews;
    this.catalogOpener = catalogOpener;
    this.#confirmSplitRoot = confirmSplitRoot;
    const embeddedPort: EmbeddedSessionsPort = {
      isDisposed: () => this.#disposed,
      isEnabled: () => this.isEnabled(),
      settings: () => this.settings(),
      registeredSettings: () => this.registeredSettings(),
      store: () => this.ensureStore(),
      status: (sourceId) => this.#sourceStatus.get(sourceId)?.phase,
      checkedAt: (sourceId) => this.#lastSourceChecks.get(sourceId),
      visibleEntities: (entities) => this.hideArchivedCollectionSessions() ? this.visibleSessionEntities(entities) : Promise.resolve(entities),
      refresh: async (viewId, sourceId) => {
        const flow = this.#embeddedBrowseFlows.get(viewId);
        if (this.#disposed || !this.isEnabled() || !this.#windowFocused || !this.embeddedSessions.isActiveConsumer(viewId) || this.embeddedSessions.selectedSourceId(viewId) !== sourceId
          || (flow?.sourceId !== undefined && flow.sourceId !== sourceId)) {
          if (flow !== undefined && this.clearEmbeddedBrowseFlow(viewId, flow.token)) this.handleSessionVisibility(false);
          return 'unavailable';
        }
        this.#metadataOnlySourceIds.delete(sourceId);
        this.#metadataOnlySourceSettings = undefined;
        try { return await this.refreshSource(sourceId); }
        finally {
          if (flow?.sourceId === sourceId && this.clearEmbeddedBrowseFlow(viewId, flow.token)) {
            this.handleSessionVisibility(false);
          }
        }
      },
      loadMore: async (source) => this.loadMoreSource(source),
      open: async (entity, current, signal, presentation) => {
        const result = await this.reveal({ entity }, current, signal, presentation);
        return result?.outcome;
      },
      enable: async (viewId, revision, scope, sourceId, current) => {
        if (!current() || this.embeddedSessions.selectedSourceId(viewId) !== sourceId) return false;
        const token = this.beginEmbeddedBrowseFlow(viewId, revision, scope, sourceId);
        try {
          const enabled = await this.setEnabled(true);
          if (!current()) {
            this.clearEmbeddedBrowseFlow(viewId, token);
            return false;
          }
          if (!enabled) this.clearEmbeddedBrowseFlow(viewId, token);
          return enabled;
        } catch (error) {
          this.clearEmbeddedBrowseFlow(viewId, token);
          throw error;
        }
      },
      attentionChanged: (viewId) => this.handleEmbeddedAttention(viewId),
      collections: (viewId, request, signal, current) => this.handleStudioCollections(request, signal, current, viewId),
      sortKey: () => this.sortKey(),
      setSort: value => this.setSort(value),
    };
    this.embeddedSessions = new EmbeddedSessions(embeddedPort);
    this.#intake = new SourcePreviewService(previews);
    this.#collections = new CollectionsMetadataService(context.globalStorageUri.fsPath, {
      labelForReference: (reference) => this.collectionReferenceLabel(reference),
      generationForReference: (reference) => reference.referenceKind === 'session'
        ? this.#store?.getEntity(reference.sourceId, reference.nativeId)?.generation
        : this.#store?.getSourcePageState(reference.sourceId)?.generation,
      changed: () => { if (this.hideArchivedCollectionSessions()) this.invalidateAllSources(); this.#changed.fire(); },
      openReference: async (reference, current, presentation, authority) => {
        if (this.collectionReferenceLabel(reference) === undefined || !current()) return false;
        if (reference.referenceKind === 'source' || reference.referenceKind === 'file') {
          return this.openCollectionSource(reference, current, presentation, authority);
        }
        const entity = this.#store?.getEntity(reference.sourceId, reference.nativeId);
        return entity !== undefined && (await this.reveal({ entity }, current, new AbortController().signal,
          presentation === undefined ? undefined : { section: 'document', ...presentation }, authority))?.outcome === 'shown';
      },
    }, context.globalState);
    this.#previewRegistration = previews.onDidChange(() => this.#changed.fire(undefined));
  }

  public start(): vscode.Disposable {
    this.#windowFocused = vscode.window.state.focused;
    const subscriptions: vscode.Disposable[] = [
      vscode.window.onDidChangeWindowState(event => {
        this.#windowFocused = event.focused;
        this.handleSessionVisibility(false);
      }),
      vscode.workspace.onDidChangeConfiguration(event => {
        if (!event.affectsConfiguration('jsonlView.sessionNavigator')) return;
        const sourceSettingsChanged = event.affectsConfiguration('jsonlView.' + SOURCES_SETTING);
        const enabledChanged = event.affectsConfiguration('jsonlView.' + ENABLED_SETTING);
        if (this.#embeddedBrowseFlows.size > 0 && (sourceSettingsChanged || enabledChanged)) {
          if (sourceSettingsChanged) this.#metadataOnlySourceSettings = undefined;
          this.#deferredEmbeddedSourceSettingsChange ||= sourceSettingsChanged;
          this.#deferredEmbeddedEnabledChange ||= enabledChanged;
          this.#changed.fire();
          return;
        }
        this.handleSessionNavigatorConfigurationChange(sourceSettingsChanged, enabledChanged);
      }),
    ];
    this.handleSessionVisibility(false);
    return { dispose: () => { for (const subscription of subscriptions) subscription.dispose(); } };
  }

  public async refresh(includeMetadataOnlySources = true): Promise<void> {
    if (this.#disposed || !this.isEnabled()) return;
    for (const setting of this.settings()) this.#pollingSources.add(sourceIdFor(setting));
    this.handleSessionVisibility(false);
    if (includeMetadataOnlySources && this.#metadataOnlySourceIds.size > 0) {
      this.#metadataOnlySourceIds.clear();
      this.#metadataOnlySourceSettings = undefined;
      // The active pass may have captured its source list before onboarding.
      // Keep its callers waiting for a new pass that admits the saved file.
      if (this.#refreshing !== undefined) this.#refreshAgain = true;
    }
    if (this.#refreshing !== undefined) {
      await this.#refreshing;
      return;
    }
    this.#queuedRefreshSources = null;
    this.invalidateAllSources();
    this.#changed.fire({ reason: 'catalog-refresh' });
    const flight = Promise.resolve(this.runRefreshes());
    this.#refreshing = flight;
    try { await flight; }
    finally {
      this.#refreshing = undefined;
      this.#changed.fire({ reason: 'catalog-refresh' });
    }
  }

  private async refreshSource(sourceId: string): Promise<EmbeddedRefreshOutcome> {
    if (this.#disposed || !this.isEnabled() || !this.settings().some(setting => sourceIdFor(setting) === sourceId)) return 'unavailable';
    this.#pollingSources.add(sourceId);
    this.handleSessionVisibility(false);
    let flight = this.#refreshing;
    if (flight !== undefined) {
      this.#queuedRefreshSources = this.#queuedRefreshSources === null ? null : new Set([...(this.#queuedRefreshSources ?? []), sourceId]);
      this.#refreshAgain = true;
    } else {
      this.#queuedRefreshSources = new Set([sourceId]);
      this.invalidateSource(sourceId);
      flight = Promise.resolve(this.runRefreshes()).finally(() => { this.#refreshing = undefined; this.#changed.fire({ reason: 'catalog-refresh' }); });
      this.#refreshing = flight;
    }
    const outcomes = await flight;
    if (!this.isEnabled() || !this.settings().some(setting => sourceIdFor(setting) === sourceId)) return 'unavailable';
    return outcomes.get(sourceId) ?? 'cancelled';
  }

  public async loadMoreSource(source: NavigatorSourceSummary): Promise<CatalogPageLoadResult> {
    if (this.#disposed) return { kind: 'cancelled' };
    if (!this.isEnabled() || this.#refreshing !== undefined) return { kind: 'unavailable' };
    const store = await this.ensureStore();
    if (this.#disposed) return { kind: 'cancelled' };
    if (!this.isEnabled() || this.#refreshing !== undefined) return { kind: 'unavailable' };
    const cursor = source.nextCursor;
    if (cursor === undefined) return { kind: 'unavailable' };
    const sourceId = source.sourceId;
    const state = store.getSourcePageState(sourceId);
    if (state?.generation !== source.generation || state.nextCursor !== cursor || state.fingerprint === undefined) return { kind: 'stale' };
    const fingerprint = state.fingerprint;
    const setting = this.settings().find((candidate) => sourceIdFor(candidate) === sourceId);
    if (setting === undefined) return { kind: 'unavailable' };
    const key = pageFlightKey(sourceId, state.generation, cursor);
    const existing = this.#pageFlights.get(key);
    if (existing !== undefined) return existing;
    const epoch = this.sourceEpoch(sourceId);
    const owner = {};
    const controller = new AbortController();
    this.#pageControllers.set(key, controller);
    this.#sourceControllers.add(sourceId, controller);
    const flight = Promise.resolve().then(() => this.runLoadMorePage(store, setting, sourceId, state.generation, fingerprint, cursor, epoch, controller, owner))
      .finally(() => {
        if (this.#pageControllers.get(key) === controller) this.#pageControllers.delete(key);
        this.#sourceControllers.delete(sourceId, controller);
        if (this.#pageFlights.get(key) === flight) this.#pageFlights.delete(key);
        const status = this.#sourceStatus.get(sourceId);
        if (status?.owner === owner && status.phase === 'loading') this.#sourceStatus.delete(sourceId);
      }).then(result => {
        // Reentrant observers can start another page only after this flight relinquishes its owners.
        if (result.kind === 'committed' && !this.#disposed) this.#changed.fire({ reason: 'catalog-page' });
        return result;
      });
    this.#pageFlights.set(key, flight);
    return flight;
  }

  private async runLoadMorePage(store: SessionCatalogPort, setting: AuthorizedSourceSetting, sourceId: string, generation: string, fingerprint: string, cursor: string, epoch: number, controller: AbortController, owner: object): Promise<CatalogPageLoadResult> {
    if (!this.canCommitPage(store, sourceId, generation, fingerprint, cursor, epoch, controller.signal)) return { kind: controller.signal.aborted ? 'cancelled' : 'stale' };
    this.#sourceStatus.set(sourceId, { phase: 'loading', owner });
    const sourceChanged = (): CatalogPageLoadResult => {
      if (store.invalidateContinuationIfCurrent(sourceId, { generation, cursor, fingerprint })) {
        store.markUpdateAvailable(sourceId, true);
        if (this.#sourceStatus.get(sourceId)?.owner === owner) this.#sourceStatus.delete(sourceId);
        this.#changed.fire({ reason: 'catalog-refresh' });
      }
      return { kind: 'source-changed' };
    };
    try {
      const provider = this.providerFor(setting);
      const page = provider.scanPage === undefined ? await provider.scan(controller.signal, DEFAULT_SESSION_NAVIGATOR_BUDGET) : await provider.scanPage(controller.signal, DEFAULT_SESSION_NAVIGATOR_BUDGET, cursor);
      if (!this.canCommitPage(store, sourceId, generation, fingerprint, cursor, epoch, controller.signal)) return { kind: controller.signal.aborted ? 'cancelled' : 'stale' };
      if (page.fingerprint !== fingerprint) return sourceChanged();
      const returnedCursor = page.nextCursor ?? page.snapshot.nextCursor;
      const nextCursor = returnedCursor === cursor ? undefined : returnedCursor;
      const { nextCursor: _pageCursor, ...pageSnapshot } = page.snapshot;
      const snapshot = {
        ...pageSnapshot,
        truncated: nextCursor !== undefined,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      };
      const guard: CatalogAppendGuard = {
        expectedGeneration: generation,
        expectedCursor: cursor,
        expectedFingerprint: fingerprint,
        signal: controller.signal,
      };
      const committed = store.appendSnapshot(sourceId, snapshot, page.fingerprint, guard);
      const receipt: CatalogPageCommit = {
        flightOwner: owner, sourceId, sourceEpoch: epoch, fromGeneration: generation, toGeneration: committed.sourceGeneration,
        expectedCursor: cursor, nextCursor: committed.nextCursor ?? null, fingerprint,
        isCurrent: () => {
          if (this.#disposed || !this.isEnabled() || controller.signal.aborted || this.sourceEpoch(sourceId) !== epoch
            || !this.settings().some(candidate => sourceIdFor(candidate) === sourceId)) return false;
          const current = store.getSourcePageState(sourceId);
          return current?.generation === committed.sourceGeneration && current.fingerprint === fingerprint
            && (current.nextCursor ?? null) === (committed.nextCursor ?? null)
            && store.listSources().some(candidate => candidate.sourceId === sourceId && !candidate.updateAvailable);
        },
      };
      return { kind: 'committed', receipt };
    } catch (error) {
      if (controller.signal.aborted || this.#disposed) return { kind: 'cancelled' };
      if (!this.canCommitPage(store, sourceId, generation, fingerprint, cursor, epoch, controller.signal)) return { kind: 'stale' };
      if (isSessionSourceChangedError(error)) return sourceChanged();
      if (this.#sourceStatus.get(sourceId)?.owner === owner) this.#sourceStatus.set(sourceId, { phase: 'error', detail: error instanceof Error ? error.message : String(error), owner });
      return { kind: 'failed' };
    }
  }

  private sourceEpoch(sourceId: string): number {
    return this.#sourceEpochs.get(sourceId) ?? 0;
  }

  private canCommitPage(store: SessionCatalogPort, sourceId: string, generation: string, fingerprint: string, cursor: string, epoch: number, signal: AbortSignal): boolean {
    if (signal.aborted || this.#disposed || !this.isEnabled() || this.sourceEpoch(sourceId) !== epoch) return false;
    if (!this.settings().some((setting) => sourceIdFor(setting) === sourceId)) return false;
    const state = store.getSourcePageState(sourceId);
    return state?.generation === generation && state.nextCursor === cursor && state.fingerprint === fingerprint;
  }

  private invalidateSource(sourceId: string): void {
    this.#sourceEpochs.set(sourceId, this.sourceEpoch(sourceId) + 1);
    this.#sourceControllers.abortSource(sourceId);
  }

  private invalidateAllSources(): void {
    const sourceIds = new Set<string>([
      ...this.#sourceEpochs.keys(),
      ...this.#sourceControllers.sourceIds(),
    ]);
    for (const sourceId of sourceIds) if (sourceId.length > 0) this.invalidateSource(sourceId);
  }

  private async runRefreshes(): Promise<ReadonlyMap<string, SourceRefreshOutcome>> {
    const outcomes = new Map<string, SourceRefreshOutcome>();
    do {
      this.#refreshAgain = false;
      const controller = new AbortController();
      this.#scanController = controller;
      const scope = this.#queuedRefreshSources;
      this.#queuedRefreshSources = undefined;
      try {
        const passOutcomes = await this.refreshSources(controller.signal, scope);
        for (const [sourceId, outcome] of passOutcomes) outcomes.set(sourceId, outcome);
      }
      finally { if (this.#scanController === controller) this.#scanController = undefined; }
      if (this.#refreshAgain && this.#queuedRefreshSources === undefined) this.#queuedRefreshSources = scope;
    } while (this.#refreshAgain && this.isSessionPollingEligible());
    return outcomes;
  }

  private async refreshSources(signal: AbortSignal, onlySourceIds?: ReadonlySet<string> | null): Promise<ReadonlyMap<string, SourceRefreshOutcome>> {
    const outcomes = new Map<string, SourceRefreshOutcome>();
    const settings = this.settings();
    const requestedSettings = onlySourceIds === undefined || onlySourceIds === null
      ? settings : settings.filter(setting => onlySourceIds.has(sourceIdFor(setting)));
    const settleRequested = (outcome: SourceRefreshOutcome): void => {
      for (const setting of requestedSettings) if (!outcomes.has(sourceIdFor(setting))) outcomes.set(sourceIdFor(setting), outcome);
    };
    try {
      const store = await this.ensureStore();
      if (signal.aborted || this.#disposed || !this.isEnabled()) {
        settleRequested('cancelled');
        return outcomes;
      }
      store.syncSources(settings);
      const activeSourceIds = new Set(settings.map(sourceIdFor));
      for (const id of this.#sourceStatus.keys()) if (!activeSourceIds.has(id)) this.#sourceStatus.delete(id);
      for (const id of this.#providers.keys()) if (!activeSourceIds.has(id)) this.#providers.delete(id);
      for (const id of this.#transientEmptyScans.keys()) if (!activeSourceIds.has(id)) this.#transientEmptyScans.delete(id);
      for (const id of this.#observedFingerprints.keys()) if (!activeSourceIds.has(id)) this.#observedFingerprints.delete(id);
      const scanSettings = settings.filter((setting) => !this.#metadataOnlySourceIds.has(sourceIdFor(setting))
        && (onlySourceIds === undefined || onlySourceIds === null || onlySourceIds.has(sourceIdFor(setting))));
      for (const setting of scanSettings) this.#sourceStatus.set(sourceIdFor(setting), { phase: 'loading' });
      this.#changed.fire({ reason: 'catalog-refresh' });
      const scanOrder = [...scanSettings].sort((left, right) => getSessionCatalogStrategy(left.provider).refreshPriority - getSessionCatalogStrategy(right.provider).refreshPriority);
      await forEachBounded(scanOrder, SOURCE_SCAN_CONCURRENCY, async (setting) => {
        const sourceId = sourceIdFor(setting);
        if (signal.aborted || this.#disposed || !this.isEnabled()) {
          outcomes.set(sourceId, 'cancelled');
          return;
        }
        try {
          const provider = this.providerFor(setting);
          let expectedFingerprint: string | undefined;
          // The catalog is durable and already contains the last coherent
          // projection. Probe it before scanning so reopening the view is a
          // read-only fingerprint check when the provider has not changed.
          // A changed source keeps its cached rows visible until replacement
          // succeeds; the loading status communicates that refresh is pending.
          const cachedFingerprint = store.getFingerprint(sourceId);
          if (cachedFingerprint !== undefined) {
            const observed = this.#observedFingerprints.get(sourceId);
            this.#observedFingerprints.delete(sourceId);
            const currentFingerprint = observed !== undefined && observed.baseline === cachedFingerprint
              ? observed.fingerprint
              : await provider.probe(signal);
            expectedFingerprint = currentFingerprint;
            if (signal.aborted || this.#disposed || !this.isEnabled()) {
              outcomes.set(sourceId, 'cancelled');
              return;
            }
            if (currentFingerprint === cachedFingerprint) {
              store.markUpdateAvailable(sourceId, false);
              this.#sourceStatus.delete(sourceId);
              this.#transientEmptyScans.delete(sourceId);
              this.#changed.fire({ reason: 'catalog-refresh' });
              outcomes.set(sourceId, 'accepted');
              return;
            }
            store.markUpdateAvailable(sourceId, true);
            this.#changed.fire({ reason: 'catalog-refresh' });
          }
          const scan = await provider.scan(signal, DEFAULT_SESSION_NAVIGATOR_BUDGET, expectedFingerprint);
          if (signal.aborted || this.#disposed || !this.isEnabled()) {
            outcomes.set(sourceId, 'cancelled');
            return;
          }
          if (!this.settings().some((current) => sourceIdFor(current) === sourceId)) {
            outcomes.set(sourceId, 'cancelled');
            return;
          }
          const strategy = getSessionCatalogStrategy(setting.provider);
          const emptyRetry = strategy.initialLoad.emptyTruncatedRetry;
          if (emptyRetry !== undefined && strategy.isRetryableEmptyScan(scan)) {
            const attempts = this.#transientEmptyScans.get(sourceId) ?? 0;
            if (attempts < emptyRetry.maxAttempts) {
              this.#transientEmptyScans.set(sourceId, attempts + 1);
              this.#sourceStatus.set(sourceId, { phase: 'loading', detail: emptyRetry.statusDetail });
              this.#refreshAgain = true;
              this.#changed.fire({ reason: 'catalog-refresh' });
              return;
            }
          }
          this.#transientEmptyScans.delete(sourceId);
          const snapshot = {
            ...scan.snapshot,
            entities: scan.snapshot.entities.map((entity) => ({ ...entity, sourceId })),
            relations: scan.snapshot.relations.map((relation) => ({ ...relation, sourceId })),
          };
          const expectedPageState = store.getSourcePageState(sourceId);
          const committed = store.replaceSnapshot(sourceId, { ...snapshot, ...(scan.nextCursor === undefined ? {} : { nextCursor: scan.nextCursor }) }, scan.fingerprint, expectedPageState === undefined ? undefined : {
            expectedGeneration: expectedPageState.generation,
            ...(expectedPageState.nextCursor === undefined ? {} : { expectedCursor: expectedPageState.nextCursor }),
            ...(expectedPageState.fingerprint === undefined ? {} : { expectedFingerprint: expectedPageState.fingerprint }),
            signal,
          });
          if (provider.scanPage !== undefined && strategy.initialLoad.maximumPages > 1) {
            let continuation = scan.nextCursor ?? scan.snapshot.nextCursor;
            let pages = 1;
            let generation = committed.sourceGeneration;
            let currentFingerprint = scan.fingerprint;
            while (continuation !== undefined && pages < strategy.initialLoad.maximumPages) {
              let page: Awaited<ReturnType<NonNullable<SessionNavigatorProvider['scanPage']>>>;
              try { page = await provider.scanPage(signal, DEFAULT_SESSION_NAVIGATOR_BUDGET, continuation); }
              catch (error) {
                if (signal.aborted || this.#disposed || !this.isEnabled()) {
                  outcomes.set(sourceId, 'cancelled');
                  return;
                }
                if (isSessionSourceChangedError(error)) {
                  if (store.invalidateContinuationIfCurrent(sourceId, { generation, cursor: continuation, fingerprint: currentFingerprint })) {
                    store.markUpdateAvailable(sourceId, true);
                  }
                  this.#changed.fire({ reason: 'catalog-refresh' });
                  break;
                }
                throw error;
              }
              if (signal.aborted || this.#disposed || !this.isEnabled()) {
                outcomes.set(sourceId, 'cancelled');
                return;
              }
              if (!this.settings().some((current) => sourceIdFor(current) === sourceId)) {
                outcomes.set(sourceId, 'cancelled');
                return;
              }
              const pageSnapshot = {
                ...page.snapshot,
                entities: page.snapshot.entities.map((entity) => ({ ...entity, sourceId })),
                relations: page.snapshot.relations.map((relation) => ({ ...relation, sourceId })),
              };
              const appended = store.appendSnapshot(sourceId, { ...pageSnapshot, ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }) }, page.fingerprint, {
                expectedGeneration: generation,
                expectedCursor: continuation,
                expectedFingerprint: currentFingerprint,
                signal,
              });
              generation = appended.sourceGeneration;
              currentFingerprint = page.fingerprint;
              continuation = page.nextCursor ?? page.snapshot.nextCursor;
              pages += 1;
            }
          }
          this.#sourceStatus.delete(sourceId);
          this.#changed.fire({ reason: 'catalog-refresh' });
          outcomes.set(sourceId, 'accepted');
        } catch (error) {
          if (signal.aborted || this.#disposed || !this.isEnabled()) {
            outcomes.set(sourceId, 'cancelled');
            return;
          }
          const detail = error instanceof Error ? error.message : String(error);
          if (detail === 'Catalog snapshot is stale.') {
            this.#refreshAgain = true;
            return;
          }
          this.#sourceStatus.set(sourceId, { phase: 'error', detail });
          this.#changed.fire({ reason: 'catalog-refresh' });
          outcomes.set(sourceId, 'failed');
        }
      });
      this.#changed.fire({ reason: 'catalog-refresh' });
    } catch {
      const outcome = signal.aborted || this.#disposed || !this.isEnabled() ? 'cancelled' : 'failed';
      settleRequested(outcome);
    } finally {
      for (const [id, status] of this.#sourceStatus) if (status.phase === 'loading') this.#sourceStatus.delete(id);
    }
    return outcomes;
  }

  public async reveal(node: EntitySelection, actionCurrent: () => boolean = () => true,
    signal: AbortSignal = new AbortController().signal,
    presentation?: StudioNavigationPresentation, additionalGrant?: () => boolean,
    openValidatedTarget?: SessionNavigatorValidatedTargetOpener): Promise<RevealOpenResult | undefined> {
    this.#acceptedOpenArrival = ++this.#openArrival;
    const sequence = ++this.#revealSequence;
    return this.revealSelected(node, actionCurrent, signal, presentation, additionalGrant, openValidatedTarget, () => sequence === this.#revealSequence);
  }
  private async revealSelected(node: EntitySelection, actionCurrent: () => boolean, signal: AbortSignal,
    presentation: StudioNavigationPresentation | undefined, additionalGrant: (() => boolean) | undefined,
    openValidatedTarget: SessionNavigatorValidatedTargetOpener | undefined, isLatest: () => boolean): Promise<RevealOpenResult | undefined> {
    this.#revealRegistry.retireUnauthorized('superseded');
    let dispatched = false;
    const currentIntent = (): boolean => isLatest() && !this.#disposed && this.isEnabled() && additionalGrant?.() !== false
      && (dispatched || (!signal.aborted && actionCurrent()));
    if (!currentIntent()) return;
    const store = await this.ensureStore();
    if (!currentIntent()) return;
    const location = store.getLocation({
      sourceId: node.entity.sourceId,
      generation: node.entity.generation,
      nativeId: node.entity.nativeId,
    });
    const rootUriString = store.getSourceRoot(node.entity.sourceId);
    if (location === undefined || rootUriString === undefined) {
      return;
    }
    // Persisted locations from older candidates may contain an absolute alias
    // path. Never join those to a source root; a refresh rebuilds the projection.
    if (location.relativePath.length === 0 || isAbsolute(location.relativePath)
      || /^[A-Za-z]:/u.test(location.relativePath) || /^[\\/]/u.test(location.relativePath)
      || location.relativePath.split(/[\\/]+/u).includes('..')) {
      return;
    }
    const setting = this.settings().find((candidate) => sourceIdFor(candidate) === node.entity.sourceId);
    if (setting === undefined) {
      return;
    }
    try {
      const currentFingerprint = await this.providerFor(setting).probe(signal);
      if (!currentIntent()) return;
      if (currentFingerprint !== store.getFingerprint(node.entity.sourceId)) {
        if (!getSessionCatalogStrategy(setting.provider).allowsStaleLocation(location)) {
          return;
        }
        store.markUpdateAvailable(node.entity.sourceId, true);
        this.#changed.fire({ reason: 'catalog-hint' });
      }
    } catch {
      if (!currentIntent()) return;
      return;
    }
    const configuredRoot = vscode.Uri.parse(rootUriString);
    const rootPath = getSessionCatalogStrategy(setting.provider).resolveLocationRoot(configuredRoot.fsPath);
    const root = rootPath === configuredRoot.fsPath ? configuredRoot : vscode.Uri.file(rootPath);
    const rootIsFile = await isRegularFile(root.fsPath);
    if (!currentIntent()) return;
    if (rootIsFile && basename(root.fsPath) !== location.relativePath) {
      return;
    }
    const target = rootIsFile ? root : vscode.Uri.joinPath(root, ...location.relativePath.split(/[\\/]+/u));
    const [canonicalRoot, canonicalTarget] = await Promise.all([realpath(root.fsPath).catch(() => undefined), realpath(target.fsPath).catch(() => undefined)]);
    if (!currentIntent()) return;
    if (canonicalRoot === undefined || canonicalTarget === undefined || !isContainedFile(canonicalRoot, canonicalTarget) || !(await isRegularFile(canonicalTarget))) {
      return;
    }
    if (!currentIntent()
      || !this.settings().some((current) => sourceIdFor(current) === node.entity.sourceId)
      || store.getLocation({ sourceId: node.entity.sourceId, generation: node.entity.generation, nativeId: node.entity.nativeId }) === undefined) return;
    const canonicalUri = vscode.Uri.file(canonicalTarget);
    const intent: RevealIntent = {
      ...(presentation === undefined ? {} : { presentation }),
      sourceId: node.entity.sourceId,
      catalogGeneration: node.entity.generation,
      nativeId: node.entity.nativeId,
      anchorOrdinal: location.rowOrdinal,
    };
    if (openValidatedTarget !== undefined) {
      const isAuthorized = (): boolean => !this.#disposed && this.isEnabled() && additionalGrant?.() !== false
        && this.settings().some((current) => sourceIdFor(current) === node.entity.sourceId);
      const catalogCurrent = (): boolean => store.getLocation({ sourceId: node.entity.sourceId,
        generation: node.entity.generation, nativeId: node.entity.nativeId }) !== undefined;
      const isCurrentAndAuthorized = (): boolean => currentIntent() && isAuthorized() && catalogCurrent();
      let transferred = false;
      const transferSelection = () => {
        if (transferred || !isCurrentAndAuthorized()) return undefined;
        transferred = true;
        let alive = true;
        return { isCurrentAndAuthorized: () => alive && isLatest() && isAuthorized() && catalogCurrent(), dispose: () => { alive = false; } };
      };
      if (!isCurrentAndAuthorized()) return;
      try {
        const result = await openValidatedTarget({ uri: canonicalUri, intent, signal, isAuthorized, isCurrentAndAuthorized,
          transferSelection });
        return isCurrentAndAuthorized() ? result : undefined;
      } catch {
        return;
      }
    }
    const ticket = this.#revealRegistry.set(canonicalUri.toString(), intent, () => currentIntent()
      && this.settings().some((current) => sourceIdFor(current) === node.entity.sourceId)
      && store.getLocation({ sourceId: node.entity.sourceId, generation: node.entity.generation, nativeId: node.entity.nativeId }) !== undefined);
    try {
      // The selection now belongs to the target editor handoff. Opening it may
      // deactivate the originating panel; catalog/source checks still apply.
      dispatched = true;
      await vscode.commands.executeCommand('vscode.openWith', canonicalUri, 'jsonlView.editor');
    } catch {
      ticket.clear();
    }
    if (!ticket.taken) ticket.clear();
    const result = await ticket.result;
    if (!currentIntent()) return result;
    return result;
  }

  /** Resolve a current, authorized session identity to a contained local file. */
  private async entityUri(entity: NavigatorEntity): Promise<vscode.Uri | undefined> {
    if (this.#disposed || !this.isEnabled()) return undefined;
    const store = await this.ensureStore();
    const current = store.getEntity(entity.sourceId, entity.nativeId);
    if (current?.generation !== entity.generation || current.provider !== entity.provider
      || !this.settings().some(setting => sourceIdFor(setting) === entity.sourceId)) return undefined;
    const location = store.getLocation({ sourceId: entity.sourceId, generation: entity.generation, nativeId: entity.nativeId });
    const rootUriString = store.getSourceRoot(entity.sourceId);
    if (location === undefined || rootUriString === undefined || location.relativePath.length === 0 || isAbsolute(location.relativePath)
      || /^[A-Za-z]:/u.test(location.relativePath) || location.relativePath.startsWith('/') || location.relativePath.startsWith('\\')
      || location.relativePath.split(/[\\/]+/u).includes('..')) return undefined;
    const configuredRoot = vscode.Uri.parse(rootUriString);
    const rootPath = getSessionCatalogStrategy(entity.provider).resolveLocationRoot(configuredRoot.fsPath);
    const root = rootPath === configuredRoot.fsPath ? configuredRoot : vscode.Uri.file(rootPath);
    if (await isRegularFile(root.fsPath)) return basename(root.fsPath) === location.relativePath ? root : undefined;
    const target = vscode.Uri.joinPath(root, ...location.relativePath.split(/[\\/]+/u));
    const [canonicalRoot, canonicalTarget] = await Promise.all([realpath(root.fsPath).catch(() => undefined), realpath(target.fsPath).catch(() => undefined)]);
    if (canonicalRoot === undefined || canonicalTarget === undefined || !isContainedFile(canonicalRoot, canonicalTarget) || !(await isRegularFile(canonicalTarget))) return undefined;
    if (store.getEntity(entity.sourceId, entity.nativeId)?.generation !== entity.generation) return undefined;
    return vscode.Uri.file(canonicalTarget);
  }

  public dispose(): void {
    this.#disposed = true;
    this.#revealRegistry.retireUnauthorized('cancelled');
    this.#pendingStudioSourceGrants.clear();
    this.#inlinePreviewOperations.clear();
    this.#completedStudioSourceGrants.clear();
    this.#pendingStudioIntakes.clear();
    this.#studioIntakeOwners.clear();
    this.#scanController?.abort();
    this.#probeController?.abort();
    this.invalidateAllSources();
    if (this.#probeTimer !== undefined) clearInterval(this.#probeTimer);
    this.#probeTimer = undefined;
    this.#store?.close();
    this.#store = undefined;
    this.#providers.clear();
    this.#collections.dispose();
    void this.#intake.dispose().catch(() => { /* Preserve any preview whose cleanup could not be verified. */ });
    this.#previewRegistration.dispose();
    void this.previews.dispose().catch(() => {});
    this.#changed.dispose();
  }

  private async ensureStore(syncConfiguredSources = true): Promise<SessionCatalogPort> {
    if (this.#store !== undefined) return this.#store;
    if (this.#openingStore !== undefined) return this.#openingStore;
    this.#openingStore = this.openStore(syncConfiguredSources);
    try { return await this.#openingStore; }
    finally { this.#openingStore = undefined; }
  }

  private async openStore(syncConfiguredSources: boolean): Promise<SessionCatalogPort> {
    const directory = vscode.Uri.joinPath(this.#context.globalStorageUri, 'session-navigator');
    await vscode.workspace.fs.createDirectory(directory);
    const store = await this.catalogOpener(vscode.Uri.joinPath(directory, 'catalog.sqlite').fsPath);
    if (this.#disposed) { store.close(); throw new Error('Session Navigator is disposed.'); }
    this.#store = store;
    if (syncConfiguredSources && this.isEnabled()) this.#store.syncSources(this.settings());
    return this.#store;
  }

  private configuredSources(): readonly AuthorizedSourceSetting[] {
    return parseAuthorizedSources(vscode.workspace.getConfiguration('jsonlView').get<unknown>(SOURCES_SETTING, []));
  }

  /** These settings have window scope; an explicit Workspace value overrides User. */
  private configurationTarget(setting: string): vscode.ConfigurationTarget {
    const inspected = vscode.workspace.getConfiguration('jsonlView').inspect<unknown>(setting);
    return inspected?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
  }

  private configurationMutation(setting: string, target = this.configurationTarget(setting)) {
    const read = () => {
      const inspected = vscode.workspace.getConfiguration('jsonlView').inspect<unknown>(setting);
      return target === vscode.ConfigurationTarget.Workspace ? inspected?.workspaceValue : inspected?.globalValue;
    };
    return {
      previous: read(),
      read,
      matches: (value: unknown) => JSON.stringify(read()) === JSON.stringify(value),
      current: () => this.configurationTarget(setting) === target,
      update: (value: unknown) => vscode.workspace.getConfiguration('jsonlView').update(setting, value, target),
    };
  }

  private settings(): readonly AuthorizedSourceSetting[] {
    return this.isEnabled() ? this.registeredSettings() : [];
  }

  private registeredSettings(): readonly AuthorizedSourceSetting[] {
    const configured = this.configuredSources();
    const excluded = new Set(this.#context.globalState.get<string[]>(EXCLUDED_SOURCES_KEY, []));
    return mergeSourceSettings(configured, []).filter((setting) => !excluded.has(sourceIdFor(setting)));
  }

  private hideArchivedCollectionSessions(): boolean {
    return vscode.workspace.getConfiguration('jsonlView').get<boolean>('sessionNavigator.hideArchivedCollectionSessions', false);
  }

  private async visibleSessionEntities(entities: readonly CatalogEntity[]): Promise<readonly CatalogEntity[]> {
    if (entities.length === 0) return entities;
    const identities = entities.map((entity) => ({
      providerId: entity.provider,
      sourceId: entity.sourceId,
      nativeId: entity.nativeId,
      referenceKind: 'session' as const,
    }));
    let archived: readonly CollectionReferenceIdentity[];
    try { archived = await this.#collections.archivedSessionReferences(identities); }
    catch { return entities; }
    const hidden = new Set(archived.map((identity) => JSON.stringify([identity.providerId, identity.sourceId, identity.nativeId])));
    return entities.filter((entity) => !hidden.has(JSON.stringify([entity.provider, entity.sourceId, entity.nativeId])));
  }

  private isEnabled(): boolean {
    return vscode.workspace.getConfiguration('jsonlView').get<boolean>(ENABLED_SETTING, false);
  }

  private async setEnabled(enabled: boolean): Promise<boolean> {
    const publication = this.configurationMutation(ENABLED_SETTING);
    let committed = false;
    try {
      await publication.update(enabled);
      committed = publication.current() && this.isEnabled() === enabled;
      return committed;
    } finally {
      try {
        if (!committed && publication.previous !== enabled && publication.read() === enabled) await publication.update(publication.previous);
      } finally { this.#changed.fire(undefined); }
    }
  }

  private providerFor(setting: AuthorizedSourceSetting): SessionNavigatorProvider {
    const id = sourceIdFor(setting);
    const existing = this.#providers.get(id);
    if (existing !== undefined) return existing;
    const provider = createSessionNavigatorProvider(setting);
    this.#providers.set(id, provider);
    return provider;
  }

  private collectionReferenceLabel(reference: CollectionReferenceIdentity): string | undefined {
    if (this.#disposed || this.#store === undefined) return undefined;
    const candidates = reference.referenceKind === 'file' ? this.configuredSources() : this.settings();
    const setting = candidates.find((source) => sourceIdFor(source) === reference.sourceId && source.provider === reference.providerId);
    if (setting === undefined) return undefined;
    if (reference.referenceKind === 'source') return reference.nativeId === '@source' ? sourceLabelFor(setting) : undefined;
    if (reference.referenceKind === 'file') {
      const metadata = this.#store.getSourceMetadata(reference.sourceId);
      return reference.nativeId === '@file' && metadata?.providerId === reference.providerId && metadata.sourceKind === 'exact_file'
        && metadata.authorizationState === 'authorized' && metadata.canonicalUri === setting.rootUri ? sourceLabelFor(setting) : undefined;
    }
    if (this.#store.getSourceProvider(reference.sourceId) !== reference.providerId) return undefined;
    const entity = this.#store.getEntity(reference.sourceId, reference.nativeId);
    return entity?.provider === reference.providerId ? entity.label : undefined;
  }

  private async openCollectionSource(reference: CollectionReferenceIdentity, isCurrent: () => boolean,
    presentation?: StudioResourceOpenPresentation, authority?: () => boolean): Promise<boolean> {
    const metadata = reference.referenceKind === 'file' ? this.#store?.getSourceMetadata(reference.sourceId) : undefined;
    const uri = reference.referenceKind === 'file' ? metadata?.canonicalUri : this.#store?.getSourceRoot(reference.sourceId);
    if (uri === undefined || this.collectionReferenceLabel(reference) === undefined) return false;
    const source = vscode.Uri.parse(uri);
    if (source.scheme !== 'file') return false;
    const canonical = await realpath(source.fsPath).catch(() => undefined);
    const currentUri = () => reference.referenceKind === 'file' ? this.#store?.getSourceMetadata(reference.sourceId)?.canonicalUri : this.#store?.getSourceRoot(reference.sourceId);
    if (!isCurrent() || canonical === undefined || !sameLocalPath(canonical, source.fsPath) || this.collectionReferenceLabel(reference) === undefined || currentUri() !== uri) return false;
    const file = await isRegularFile(canonical);
    if (!isCurrent() || this.collectionReferenceLabel(reference) === undefined || currentUri() !== uri) return false;
    if (reference.referenceKind === 'file' && !file) return false;
    const target = vscode.Uri.file(canonical);
    const finish = !file ? undefined : prepareResourcePresentation(this.#revealRegistry, target.toString(), presentation,
      () => !this.#disposed && this.collectionReferenceLabel(reference) !== undefined && currentUri() === uri && authority?.() !== false);
    try { await vscode.commands.executeCommand(file ? 'vscode.openWith' : 'revealInExplorer', target, ...(file ? ['jsonlView.editor'] : [])); finish?.(true); }
    catch (error) { finish?.(false); throw error; }
    return true;
  }

  private authorizeSourceSetting(setting: AuthorizedSourceSetting, cancelled = () => false, refreshAfterAuthorization = true, metadataOnly = false): Promise<boolean> {
    return this.authorizeSourceSettings([setting], cancelled, refreshAfterAuthorization, metadataOnly);
  }

  private serializeSourceMutation<T>(action: () => Promise<T>): Promise<T> {
    const next = this.#sourceMutationTail.then(action);
    this.#sourceMutationTail = next.catch(() => undefined);
    return next;
  }

  private configuredCodexSourcesForRoot(rootUri: string, settings = this.configuredSources()): readonly AuthorizedSourceSetting[] {
    const path = vscode.Uri.parse(rootUri).fsPath;
    return settings.filter(setting => setting.provider === 'codex' && sameLocalPath(vscode.Uri.parse(setting.rootUri).fsPath, path));
  }

  /** Validate every selection first, then publish one effective configuration write. */
  private authorizeSourceSettings(settings: readonly AuthorizedSourceSetting[], cancelled: () => boolean, refreshAfterAuthorization: boolean, metadataOnly: boolean, sourceKind?: PendingStudioSourceGrant['sourceKind'], consent?: DetectedCodexConsent, settingsTarget?: vscode.ConfigurationTarget): Promise<boolean> {
    return this.serializeSourceMutation(() => this.publishSourceSettings(settings, cancelled, refreshAfterAuthorization, metadataOnly, sourceKind, consent, settingsTarget));
  }

  private async publishSourceSettings(settings: readonly AuthorizedSourceSetting[], cancelled: () => boolean, refreshAfterAuthorization: boolean, metadataOnly: boolean, sourceKind?: PendingStudioSourceGrant['sourceKind'], consent?: DetectedCodexConsent, settingsTarget?: vscode.ConfigurationTarget): Promise<boolean> {
    const samePublicationSettings = consent === undefined ? sameSourceSettings : sameConsentSourceSettings;
    const consentCurrent = () => consent === undefined || sameConsentSourceSettings(this.configuredCodexSourcesForRoot(consent.rootUri), consent.previous);
    if (this.#disposed || cancelled() || !consentCurrent()) return false;
    for (const setting of settings) {
      const canonical = await recheckStudioSource(validateLocalSourceUri(setting.rootUri));
      if (canonical.toString(true) !== setting.rootUri) throw new StudioSourceUnavailableError();
      if (sourceKind !== undefined) {
        const details = await recheckStudioSource(lstat(canonical.fsPath));
        if (sourceKind === 'file' ? !details.isFile() : sourceKind === 'folder' ? !details.isDirectory() : !details.isFile() && !details.isDirectory()) throw new StudioSourceUnavailableError();
      }
      if (setting.stateRootUri !== undefined) {
        const state = await recheckStudioSource(validateLocalSourceUri(setting.stateRootUri));
        if (state.toString(true) !== setting.stateRootUri || !(await recheckStudioSource(lstat(state.fsPath))).isDirectory()) throw new StudioSourceUnavailableError();
      }
      if (this.#disposed || cancelled() || !consentCurrent()) return false;
    }
    const sourceIds = new Set(settings.map(sourceIdFor));
    const publication = this.configurationMutation(SOURCES_SETTING, settingsTarget);
    const current = this.configuredSources();
    const removedLegacy = consent?.previous.filter(setting => setting.stateRootUri === undefined) ?? [];
    const removedKeys = new Set(removedLegacy.map(consentSourceSettingKey));
    const addedKeys = new Set(settings.filter(setting => !current.some(previous => consentSourceSettingKey(previous) === consentSourceSettingKey(setting))).map(consentSourceSettingKey));
    const next = parseAuthorizedSources([...current.filter(setting => setting.stateRootUri !== undefined || !removedKeys.has(consentSourceSettingKey(setting))), ...settings]);
    const previousMetadataOnlySettings = this.#metadataOnlySourceSettings;
    const metadataOwner = Symbol('source authorization');
    const restoreMetadataOnly = async (): Promise<void> => {
      if (!metadataOnly) return;
      const effective = this.configuredSources();
      const effectiveIds = new Set(effective.map(sourceIdFor));
      // A rejected compensating write may leave permission effective. Retain
      // its suppression, but never recreate a marker retired by explicit refresh.
      for (const id of sourceIds) if (this.#metadataOnlySourceIds.get(id) === metadataOwner && !effectiveIds.has(id)) this.#metadataOnlySourceIds.delete(id);
      if (this.#metadataOnlySourceSettings === next) this.#metadataOnlySourceSettings = sameSourceSettings(effective, current) ? previousMetadataOnlySettings : effective;
      if ([...sourceIds].some(id => effectiveIds.has(id))) {
        // Failed/cancelled is the operation outcome; expose retained permission
        // separately through the existing catalog, without reading source bytes.
        try { await this.registerSavedFileMetadata(); } finally { this.#changed.fire(); }
      }
    };
    if (![...sourceIds].every(id => next.some(setting => sourceIdFor(setting) === id))) throw new Error('Source authorization exceeded the configured source bound.');
    const excluded = this.#context.globalState.get<string[]>(EXCLUDED_SOURCES_KEY, []);
    const nextExcluded = excluded.filter(id => !sourceIds.has(id));
    const removedExclusions = excluded.filter(id => sourceIds.has(id));
    const rollbackExclusions = async (): Promise<void> => {
      const effective = this.#context.globalState.get<string[]>(EXCLUDED_SOURCES_KEY, []);
      const restored = [...effective, ...removedExclusions.filter(id => !effective.includes(id))];
      if (restored.length !== effective.length) await this.#context.globalState.update(EXCLUDED_SOURCES_KEY, restored);
    };
    const rollbackSettings = async (): Promise<void> => {
      // VS Code settings have no CAS API. Compensate our exact write once;
      // otherwise merge only the removals owned by this disclosed replacement.
      const effective = parseAuthorizedSources(publication.read());
      if (publication.matches(next)) {
        await publication.update(publication.previous);
        if (consent !== undefined && removedLegacy.length > 0 && !sameConsentSourceSettings(this.configuredCodexSourcesForRoot(consent.rootUri, parseAuthorizedSources(publication.read())), this.configuredCodexSourcesForRoot(consent.rootUri, current))) throw new Error('Legacy Codex source restoration was not confirmed.');
      } else if (consent !== undefined && removedLegacy.length > 0) {
        // A same-root competitor is ambiguous; preserve it and fail the grant.
        if (!sameConsentSourceSettings(this.configuredCodexSourcesForRoot(consent.rootUri, effective), this.configuredCodexSourcesForRoot(consent.rootUri, next))) throw new Error('Concurrent Codex settings prevent legacy source restoration.');
        const restored = parseAuthorizedSources([...effective.filter(setting => !addedKeys.has(consentSourceSettingKey(setting))), ...removedLegacy]);
        await publication.update(restored);
        if (!sameConsentSourceSettings(this.configuredCodexSourcesForRoot(consent.rootUri, parseAuthorizedSources(publication.read())), this.configuredCodexSourcesForRoot(consent.rootUri, current))) throw new Error('Legacy Codex source restoration was not confirmed.');
      }
    };
    await this.#context.globalState.update(EXCLUDED_SOURCES_KEY, nextExcluded);
    if (this.#disposed || cancelled() || !publication.current() || !consentCurrent() || !samePublicationSettings(this.configuredSources(), current)) {
      await rollbackExclusions();
      return false;
    }
    if (metadataOnly) {
      for (const id of sourceIds) if (!this.#metadataOnlySourceIds.has(id)) this.#metadataOnlySourceIds.set(id, metadataOwner);
      this.#metadataOnlySourceSettings = next;
    }
    let committed = false;
    try {
      await publication.update(next);
      const effective = this.configuredSources();
      if (this.#disposed || cancelled()) return false;
      if (!publication.current() || ![...next].every(setting => effective.some(candidate => sourceIdFor(candidate) === sourceIdFor(setting)))) throw new Error('Source authorization was not confirmed by the effective VS Code settings.');
      if (consent !== undefined && !sameConsentSourceSettings(this.configuredCodexSourcesForRoot(consent.rootUri, effective), this.configuredCodexSourcesForRoot(consent.rootUri, next))) throw new Error('Codex source settings changed during confirmation.');
      committed = true;
    } finally {
      if (!committed) {
        try {
          await rollbackSettings();
        } finally {
          try { await rollbackExclusions(); } finally { await restoreMetadataOnly(); }
        }
      }
    }
    this.#changed.fire();
    if (refreshAfterAuthorization && this.isEnabled()) await this.refresh();
    return true;
  }

  private handleSessionVisibility(visible: boolean): void {
    void visible;
    const embeddedSourceIds = [...this.embeddedSessions.sourceIds()];
    const eligible = this.isSessionPollingEligible();
    const sourceIds = embeddedSourceIds.filter(sourceId => this.#pollingSources.has(sourceId));
    const scope = eligible ? 'spa:' + sourceIds.sort().join(',') : '';
    const scopeChanged = this.#pollingScope !== scope;
    if (scopeChanged) {
      this.#pollingScope = scope;
      this.#scanController?.abort();
      this.#probeController?.abort();
      this.invalidateAllSources();
      if (eligible && this.#refreshing !== undefined) {
        this.#refreshAgain = true;
        this.#queuedRefreshSources = new Set(sourceIds);
      }
    }
    if (eligible) {
      const pollingWasActive = this.#probeTimer !== undefined;
      if (!pollingWasActive) {
        this.#probeTimer = setInterval(() => { void this.probeVisibleSources(); }, PROBE_INTERVAL_MS);
      }
      if (!this.#initialized) {
        this.#initialized = true;
        if (this.#scanController?.signal.aborted) this.#refreshAgain = true;
        void this.probeVisibleSources();
      } else if (!pollingWasActive || scopeChanged) {
        void this.probeVisibleSources();
      }
    } else {
      if (this.#scanController !== undefined || [...this.#sourceStatus.values()].some((status) => status.phase === 'error')) this.#initialized = false;
      this.#scanController?.abort();
      this.#probeController?.abort();
      this.invalidateAllSources();
      if (this.#probeTimer !== undefined) clearInterval(this.#probeTimer);
      this.#probeTimer = undefined;
    }
  }

  private beginEmbeddedBrowseFlow(viewId: string, revision: number, scope: StudioSessionScope, sourceId?: string): symbol {
    const token = Symbol(viewId);
    this.#embeddedBrowseFlows.set(viewId, { token, revision, scope, ...(sourceId === undefined ? {} : { sourceId }) });
    return token;
  }

  private clearEmbeddedBrowseFlow(viewId: string, token?: symbol): boolean {
    const flow = this.#embeddedBrowseFlows.get(viewId);
    if (flow === undefined || (token !== undefined && flow.token !== token)) return false;
    this.#embeddedBrowseFlows.delete(viewId);
    if (this.#embeddedBrowseFlows.size === 0) this.replayDeferredEmbeddedConfigurationChanges();
    return true;
  }

  private replayDeferredEmbeddedConfigurationChanges(): void {
    if (!this.#deferredEmbeddedSourceSettingsChange && !this.#deferredEmbeddedEnabledChange) return;
    const sourceSettingsChanged = this.#deferredEmbeddedSourceSettingsChange;
    const enabledChanged = this.#deferredEmbeddedEnabledChange;
    this.#deferredEmbeddedSourceSettingsChange = false;
    this.#deferredEmbeddedEnabledChange = false;
    this.handleSessionNavigatorConfigurationChange(sourceSettingsChanged, enabledChanged);
  }

  private handleSessionNavigatorConfigurationChange(sourceSettingsChanged: boolean, enabledChanged: boolean): void {
    if (sourceSettingsChanged && !enabledChanged && this.#metadataOnlySourceSettings !== undefined
      && sameSourceSettings(this.configuredSources(), this.#metadataOnlySourceSettings)) return;
    if (sourceSettingsChanged) this.#metadataOnlySourceSettings = undefined;
    this.invalidateAllSources();
    if (sourceSettingsChanged || enabledChanged) {
      this.#scanController?.abort();
      this.#probeController?.abort();
      this.#refreshAgain = true;
      this.#initialized = false;
      for (const sourceId of this.#pollingSources) {
        if (!this.registeredSettings().some(setting => sourceIdFor(setting) === sourceId)) this.#pollingSources.delete(sourceId);
      }
      this.handleSessionVisibility(false);
    }
    this.#changed.fire(undefined);
  }

  private handleEmbeddedAttention(viewId: string): void {
    // SPA attention is only a consumer declaration. Explicit refresh is the
    // sole operation that admits a source into background probing.
    const flow = this.#embeddedBrowseFlows.get(viewId);
    if (flow !== undefined) {
      const declaration = this.embeddedSessions.declaration(viewId);
      if (!this.embeddedSessions.isActiveConsumer(viewId) || declaration?.active !== true) {
        this.clearEmbeddedBrowseFlow(viewId, flow.token);
      } else if (flow.revision === declaration.revision && sameSessionScope(flow.scope, declaration.scope)) {
        return;
      } else {
        this.clearEmbeddedBrowseFlow(viewId, flow.token);
      }
    }
    this.handleSessionVisibility(false);
  }

  private isSessionPollingEligible(): boolean {
    const hasActiveConsumer = this.embeddedSessions.hasActiveConsumer();
    const hasVisibleOwner = hasActiveConsumer && [...this.embeddedSessions.sourceIds()].some(sourceId => this.#pollingSources.has(sourceId));
    return !this.#disposed && hasVisibleOwner
      && this.#windowFocused && this.isEnabled() && this.settings().length > 0;
  }

  private sortKey(): SessionNavigatorSortKey {
    const value = vscode.workspace.getConfiguration('jsonlView').get<unknown>(SORT_SETTING, 'activity');
    return value === 'created' || value === 'title' ? value : 'activity';
  }

  private async setSort(value: SessionNavigatorSortKey): Promise<void> {
    await vscode.workspace.getConfiguration('jsonlView').update(SORT_SETTING, value, vscode.ConfigurationTarget.Global);
    this.#changed.fire(undefined);
  }

  public open(target?: NavigatorBridgeTarget): Promise<NavigatorBridgeResult> {
    if (this.#opening !== undefined) return this.#opening;
    const operation = this.openNavigator(target).finally(() => { this.#opening = undefined; });
    this.#opening = operation;
    return operation;
  }

  private async focusNavigatorView(): Promise<boolean> {
    try {
      await vscode.commands.executeCommand('jsonlView.sessionNavigator.openSessionsWorkbench');
    } catch {
      return false;
    }
    // Route callers directly to the editor-area SPA without a native view.
    return true;
  }

  private async openNavigator(target?: NavigatorBridgeTarget): Promise<NavigatorBridgeResult> {
    const disabled = (status: NavigatorBridgeResult['status'], errorCode?: NavigatorBridgeResult['errorCode']): NavigatorBridgeResult => ({
      version: 1, status, enabled: 'disabled', authorization: 'not-requested', authorizationReadback: 'not-requested', action: 'none',
      ...(errorCode === undefined ? {} : { errorCode }), stage: 'enablement', recoverable: status !== 'failed',
    });
    if (this.#disposed) return disabled('cancelled');
    if (!this.isEnabled()) return disabled('cancelled');
    if (this.#disposed) return disabled('cancelled');
    const sourceId = target === undefined ? undefined : this.sourceIdForTarget(target.sourceUri);
    if (target !== undefined && sourceId === undefined) return {
      version: 1, status: 'authorization-required', enabled: 'enabled', authorization: 'required', authorizationReadback: 'not-requested',
      action: 'focus-add-source', errorCode: 'AUTHORIZATION_REQUIRED', stage: 'authorization', recoverable: true,
    };
    const authorized = this.settings().length > 0;
    const opened = await this.focusNavigatorView();
    if (!opened) {
      return {
        version: 1, status: 'failed', enabled: 'enabled', authorization: 'granted', authorizationReadback: 'confirmed', action: 'focus-sessions',
        errorCode: 'OPEN_FAILED', stage: 'focus', recoverable: true,
      };
    }
    const authorization = authorized ? 'granted' : 'not-requested';
    const authorizationReadback = authorized ? 'confirmed' : 'not-requested';
    return {
      version: 1, status: 'opened', enabled: 'enabled', authorization, authorizationReadback, action: 'focus-sessions',
      ...(target === undefined ? {} : { targetDocumentId: target.documentId }),
      ...(sourceId === undefined ? {} : { sourceId }),
    };
  }

  private sourceIdForTarget(sourceUri: string): string | undefined {
    let sourcePath: string;
    try {
      sourcePath = resolve(vscode.Uri.parse(sourceUri).fsPath);
    } catch {
      return undefined;
    }
    for (const setting of this.settings()) {
      try {
        const rootPath = resolve(vscode.Uri.parse(setting.rootUri).fsPath);
        if (isContainedFile(rootPath, sourcePath)) return sourceIdFor(setting);
      } catch {
        // An invalid source setting is filtered by parseAuthorizedSources; keep
        // this bridge fail-closed if a host override is malformed at runtime.
      }
    }
    return undefined;
  }

  private probeVisibleSources(): Promise<void> {
    if (this.#embeddedBrowseFlows.size > 0 || !this.isSessionPollingEligible()) return Promise.resolve();
    if (this.#probeFlight !== undefined && !this.#probeController?.signal.aborted) return this.#probeFlight;
    const controller = new AbortController();
    this.#probeController = controller;
    const flight = this.runVisibleSourceProbe(controller.signal).finally(() => {
      if (this.#probeController === controller) this.#probeController = undefined;
      if (this.#probeFlight === flight) this.#probeFlight = undefined;
    });
    this.#probeFlight = flight;
    return flight;
  }

  private async runVisibleSourceProbe(signal: AbortSignal): Promise<void> {
    if (signal.aborted || !this.isSessionPollingEligible()) return;
    try {
      const store = await this.ensureStore();
      let detectedChange = false;
      const embeddedSourceIds = this.embeddedSessions.sourceIds();
      const pollingSourceIds = new Set([...embeddedSourceIds].filter(sourceId => this.#pollingSources.has(sourceId)));
      let needsInitialScan = false;
      for (const setting of this.settings()) {
        if (signal.aborted || !this.isSessionPollingEligible()) return;
        const sourceId = sourceIdFor(setting);
        if (!pollingSourceIds.has(sourceId)) continue;
        if (this.#metadataOnlySourceIds.has(sourceId)) continue;
        const provider = this.providerFor(setting);
        try {
          const fingerprint = await provider.probe(signal);
          if (signal.aborted || !this.isSessionPollingEligible()) return;
          this.#lastSourceChecks.set(sourceId, new Date().toISOString());
          const previous = store.getFingerprint(sourceId);
          if (previous !== undefined) {
            const changed = fingerprint !== previous;
            store.markUpdateAvailable(sourceId, changed);
            detectedChange ||= changed;
            if (changed) this.#observedFingerprints.set(sourceId, { baseline: previous, fingerprint });
            else this.#observedFingerprints.delete(sourceId);
          } else needsInitialScan = true;
        } catch {
          // Keep the current catalog on probe failure; a later probe or manual refresh can retry.
        }
      }
      if (signal.aborted || !this.isSessionPollingEligible()) return;
      if ((detectedChange || needsInitialScan) && !signal.aborted && this.isSessionPollingEligible()) {
        this.#changed.fire({ reason: 'catalog-refresh' });
        if (this.#refreshing !== undefined) this.#refreshAgain = true;
        else {
          if (this.#refreshing !== undefined) this.#refreshAgain = true;
          else {
            this.#queuedRefreshSources = pollingSourceIds;
            this.#refreshing = Promise.resolve(this.runRefreshes()).finally(() => { this.#refreshing = undefined; this.#changed.fire({ reason: 'catalog-refresh' }); });
            await this.#refreshing;
          }
        }
      }
    } catch {
      // A background hint must never surface an unhandled timer rejection.
    }
  }
}

// Consent owns exact configuration tuples; runtime IDs deliberately collapse
// an omitted metadata root and an explicit metadata root equal to the source.
function consentSourceSettingKey(setting: AuthorizedSourceSetting): string {
  return JSON.stringify([setting.provider, setting.rootUri, setting.stateRootUri ?? null]);
}

function sameConsentSourceSettings(left: readonly AuthorizedSourceSetting[], right: readonly AuthorizedSourceSetting[]): boolean {
  return JSON.stringify(left.map(consentSourceSettingKey).sort()) === JSON.stringify(right.map(consentSourceSettingKey).sort());
}

function sameSourceSettings(left: readonly AuthorizedSourceSetting[], right: readonly AuthorizedSourceSetting[]): boolean {
  const keys = (values: readonly AuthorizedSourceSetting[]) => values.map(sourceIdFor).sort();
  return JSON.stringify(keys(left)) === JSON.stringify(keys(right));
}

function safeStudioSourceDisplayName(uri: vscode.Uri): string {
  const value = basename(uri.fsPath).replace(/[\u0000-\u001f\u007f]/gu, '').trim();
  return (value || 'Local source').slice(0, 200);
}

function sameSessionScope(left: StudioSessionScope, right: StudioSessionScope): boolean {
  return left.provider === right.provider && left.sourceId === right.sourceId && left.sort === right.sort;
}

function isContainedFile(rootPath: string, targetPath: string): boolean {
  const root = resolve(rootPath);
  const target = resolve(targetPath);
  const suffix = relative(root, target);
  return suffix === '' || (!isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`));
}

function sameLocalPath(left: string, right: string): boolean {
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function pageFlightKey(sourceId: string, generation: string, cursor: string): string {
  return sourceId + '\u0000' + generation + '\u0000' + cursor;
}

async function isRegularFile(path: string): Promise<boolean> {
  try { return (await lstat(path)).isFile(); } catch { return false; }
}

async function forEachBounded<T>(values: readonly T[], concurrency: number, action: (value: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(values.length, concurrency) }, async () => {
    while (next < values.length) await action(values[next++]!);
  }));
}

