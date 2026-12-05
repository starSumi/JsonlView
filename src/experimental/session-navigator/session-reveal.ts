import type * as vscode from 'vscode';
import { getSessionCatalogStrategy } from './session-catalog-strategy';
import { resolveSessionLocation, sessionLocationSegments } from './session-location';
import { sourceIdFor } from './source-config';
import type { RevealIntent, SessionNavigatorProvider, NavigatorEntity, AuthorizedSourceSetting } from './types';
import type { SessionCatalogPort } from '@application/index';
import type { RevealIntentRegistry, RevealOpenResult } from './reveal-intents';
import type { StudioNavigationPresentation, StudioSessionsChange } from '@shared/contracts/studio-sessions';

export interface ValidatedSessionOpenTarget {
  readonly uri: vscode.Uri;
  readonly intent: RevealIntent;
  readonly signal: AbortSignal;
  readonly isAuthorized: () => boolean;
  readonly isCurrentAndAuthorized: () => boolean;
  readonly transferSelection: () => { isCurrentAndAuthorized: () => boolean; dispose: () => void } | undefined;
}

export type SessionNavigatorValidatedTargetOpener = (target: ValidatedSessionOpenTarget) =>
  Promise<Extract<RevealOpenResult, { readonly kind: 'session-reveal' }> | undefined>;

export interface SessionRevealDependencies {
  readonly ensureStore: () => Promise<SessionCatalogPort>;
  readonly settings: () => readonly AuthorizedSourceSetting[];
  readonly providerFor: (setting: AuthorizedSourceSetting) => SessionNavigatorProvider;
  readonly isEnabled: () => boolean;
  readonly isDisposed: () => boolean;
  readonly currentSequence: () => number;
  readonly revealRegistry: RevealIntentRegistry;
  readonly onCatalogHint: (change: StudioSessionsChange) => void;
  readonly openWithEditor: (uri: vscode.Uri) => Thenable<unknown>;
}

export class SessionRevealService {
  private readonly dependencies: SessionRevealDependencies;

  constructor(dependencies: SessionRevealDependencies) {
    this.dependencies = dependencies;
  }

  public async reveal(
    entity: NavigatorEntity,
    actionCurrent: () => boolean,
    signal: AbortSignal,
    presentation: StudioNavigationPresentation | undefined,
    additionalGrant: (() => boolean) | undefined,
    openValidatedTarget: SessionNavigatorValidatedTargetOpener | undefined,
    sequence: number,
    isLatestOverride?: () => boolean,
  ): Promise<RevealOpenResult | undefined> {
    const { dependencies } = this;
    const isLatest = isLatestOverride ?? (() => sequence === dependencies.currentSequence());
    dependencies.revealRegistry.retireUnauthorized('superseded');
    let dispatched = false;
    const currentIntent = (): boolean => isLatest()
      && !dependencies.isDisposed() && dependencies.isEnabled() && additionalGrant?.() !== false
      && (dispatched || (!signal.aborted && actionCurrent()));
    if (!currentIntent()) return;

    const store = await dependencies.ensureStore();
    if (!currentIntent()) return;
    const locationKey = { sourceId: entity.sourceId, generation: entity.generation, nativeId: entity.nativeId };
    const location = store.getLocation(locationKey);
    const rootUriString = store.getSourceRoot(entity.sourceId);
    if (location === undefined || rootUriString === undefined) return;
    const segments = sessionLocationSegments(location.relativePath);
    if (segments === undefined) return;
    const setting = dependencies.settings().find((candidate) => sourceIdFor(candidate) === entity.sourceId);
    if (setting === undefined) return;

    try {
      const currentFingerprint = await dependencies.providerFor(setting).probe(signal);
      if (!currentIntent()) return;
      if (currentFingerprint !== store.getFingerprint(entity.sourceId)) {
        if (!getSessionCatalogStrategy(setting.provider).allowsStaleLocation(location)) return;
        store.markUpdateAvailable(entity.sourceId, true);
        dependencies.onCatalogHint({ reason: 'catalog-hint' });
      }
    } catch {
      if (!currentIntent()) return;
      return;
    }

    const canonicalUri = await resolveSessionLocation(rootUriString, setting.provider, location.relativePath, segments, currentIntent);
    if (canonicalUri === undefined || !currentIntent()
      || !dependencies.settings().some((current) => sourceIdFor(current) === entity.sourceId)
      || store.getLocation(locationKey) === undefined) return;
    const intent: RevealIntent = {
      ...(presentation === undefined ? {} : { presentation }),
      sourceId: entity.sourceId,
      catalogGeneration: entity.generation,
      nativeId: entity.nativeId,
      anchorOrdinal: location.rowOrdinal,
    };
    if (openValidatedTarget !== undefined) {
      const isAuthorized = (): boolean => !dependencies.isDisposed() && dependencies.isEnabled()
        && additionalGrant?.() !== false && dependencies.settings().some((current) => sourceIdFor(current) === entity.sourceId);
      const catalogCurrent = (): boolean => store.getLocation(locationKey) !== undefined;
      const isCurrentAndAuthorized = (): boolean => currentIntent() && isAuthorized() && catalogCurrent();
      let transferred = false;
      const transferSelection = () => {
        if (transferred || !isCurrentAndAuthorized()) return undefined;
        transferred = true;
        let alive = true;
        return {
          isCurrentAndAuthorized: () => alive && isLatest() && isAuthorized() && catalogCurrent(),
          dispose: () => { alive = false; },
        };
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

    const ticket = dependencies.revealRegistry.set(canonicalUri.toString(), intent, () => currentIntent()
      && dependencies.settings().some((current) => sourceIdFor(current) === entity.sourceId)
      && store.getLocation(locationKey) !== undefined);
    try {
      // The selection belongs to the target editor handoff after openWith is dispatched.
      dispatched = true;
      await dependencies.openWithEditor(canonicalUri);
    } catch {
      ticket.clear();
    }
    if (!ticket.taken) ticket.clear();
    const result = await ticket.result;
    return result;
  }

  public async entityUri(entity: NavigatorEntity): Promise<vscode.Uri | undefined> {
    const { dependencies } = this;
    if (dependencies.isDisposed() || !dependencies.isEnabled()) return undefined;
    const store = await dependencies.ensureStore();
    const current = store.getEntity(entity.sourceId, entity.nativeId);
    if (current?.generation !== entity.generation || current.provider !== entity.provider
      || !dependencies.settings().some((setting) => sourceIdFor(setting) === entity.sourceId)) return undefined;
    const location = store.getLocation({ sourceId: entity.sourceId, generation: entity.generation, nativeId: entity.nativeId });
    const rootUriString = store.getSourceRoot(entity.sourceId);
    if (location === undefined || rootUriString === undefined) return undefined;
    const segments = sessionLocationSegments(location.relativePath);
    if (segments === undefined) return undefined;
    return resolveSessionLocation(rootUriString, entity.provider, location.relativePath, segments,
      undefined, () => store.getEntity(entity.sourceId, entity.nativeId)?.generation === entity.generation);
  }
}
