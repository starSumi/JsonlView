import * as vscode from 'vscode';
import { discoverDefaultSources, parseAuthorizedSources, sourceIdFor } from './source-config';
import type { AuthorizedSourceSetting } from './types';

export const SOURCES_SETTING = 'sessionNavigator.sources';
export const EXCLUDED_SOURCES_KEY = 'sessionNavigator.excludedDefaultSources';

export interface DetectedCodexConsent {
  readonly rootUri: string;
  readonly previous: readonly AuthorizedSourceSetting[];
}

interface ConfigurationPublication {
  readonly previous: unknown;
  read(): unknown;
  matches(value: unknown): boolean;
  current(): boolean;
  update(value: unknown): Thenable<void>;
}

export interface SourceAuthorizationHost {
  readonly context: vscode.ExtensionContext;
  isDisposed(): boolean;
  configuredSources(): readonly AuthorizedSourceSetting[];
  registeredSettings(): readonly AuthorizedSourceSetting[];
  configurationMutation(setting: string, target?: vscode.ConfigurationTarget): ConfigurationPublication;
  sameSourceSettings(left: readonly AuthorizedSourceSetting[], right: readonly AuthorizedSourceSetting[]): boolean;
  sameLocalPath(left: string, right: string): boolean;
  validateSetting(setting: AuthorizedSourceSetting, sourceKind?: 'file' | 'folder' | 'agent'): Promise<void>;
  abortAndInvalidate(sourceId: string): void;
  afterRemovalCommitted(sourceId: string): void;
  registerSavedFileMetadata(): Promise<void>;
  fireChanged(): void;
  isEnabled(): boolean;
  refresh(): Promise<void>;
}

export class SourceAuthorizationTransactions {
  readonly #host: SourceAuthorizationHost;
  readonly #metadataOnlySourceIds = new Map<string, symbol>();
  #sourceMutationTail: Promise<void> = Promise.resolve();
  #metadataOnlySourceSettings: readonly AuthorizedSourceSetting[] | undefined;

  public constructor(host: SourceAuthorizationHost) {
    this.#host = host;
  }

  public isMetadataOnly(sourceId: string): boolean {
    return this.#metadataOnlySourceIds.has(sourceId);
  }

  public get metadataOnlySourceCount(): number {
    return this.#metadataOnlySourceIds.size;
  }

  public clearMetadataOnly(): void {
    this.#metadataOnlySourceIds.clear();
    this.#metadataOnlySourceSettings = undefined;
  }

  public admitMetadataOnly(sourceId: string): void {
    this.#metadataOnlySourceIds.delete(sourceId);
    this.#metadataOnlySourceSettings = undefined;
  }

  public noteSourceSettingsChanged(): void {
    this.#metadataOnlySourceSettings = undefined;
  }

  public metadataOnlySettingsMatch(settings: readonly AuthorizedSourceSetting[]): boolean {
    return this.#metadataOnlySourceSettings !== undefined
      && this.#host.sameSourceSettings(settings, this.#metadataOnlySourceSettings);
  }

  public removeSource(sourceId: string, cancelled: () => boolean): Promise<boolean> {
    return this.#enqueue(() => this.publishSourceRemoval(sourceId, cancelled));
  }

  public authorizeSourceSetting(
    setting: AuthorizedSourceSetting,
    cancelled = () => false,
    refreshAfterAuthorization = true,
    metadataOnly = false,
  ): Promise<boolean> {
    return this.authorizeSourceSettings([setting], cancelled, refreshAfterAuthorization, metadataOnly);
  }

  public authorizeSourceSettings(
    settings: readonly AuthorizedSourceSetting[],
    cancelled: () => boolean,
    refreshAfterAuthorization: boolean,
    metadataOnly: boolean,
    sourceKind?: 'file' | 'folder' | 'agent',
    consent?: DetectedCodexConsent,
    settingsTarget?: vscode.ConfigurationTarget,
  ): Promise<boolean> {
    return this.#enqueue(() => this.publishSourceSettings(settings, cancelled, refreshAfterAuthorization, metadataOnly, sourceKind, consent, settingsTarget));
  }

  public configuredCodexSourcesForRoot(
    rootUri: string,
    settings = this.#host.configuredSources(),
  ): readonly AuthorizedSourceSetting[] {
    const path = vscode.Uri.parse(rootUri).fsPath;
    return settings.filter(setting => setting.provider === 'codex'
      && this.#host.sameLocalPath(vscode.Uri.parse(setting.rootUri).fsPath, path));
  }

  #enqueue(action: () => Promise<boolean>): Promise<boolean> {
    const next = this.#sourceMutationTail.then(action);
    this.#sourceMutationTail = next.then(() => undefined, () => undefined);
    return next;
  }

  private async publishSourceRemoval(sourceId: string, cancelled: () => boolean): Promise<boolean> {
    if (this.#host.isDisposed() || cancelled()) return false;
    const publication = this.#host.configurationMutation(SOURCES_SETTING);
    const current = parseAuthorizedSources(vscode.workspace.getConfiguration('jsonlView').get<unknown>(SOURCES_SETTING, []));
    const removed = this.#host.registeredSettings().find(setting => sourceIdFor(setting) === sourceId);
    const sameDefault = removed === undefined ? undefined : discoverDefaultSources().find(setting =>
      sourceIdFor({ provider: setting.provider, rootUri: setting.rootUri })
        === sourceIdFor({ provider: removed.provider, rootUri: removed.rootUri }),
    );
    this.#host.abortAndInvalidate(sourceId);
    const excluded = this.#host.context.globalState.get<string[]>(EXCLUDED_SOURCES_KEY, []);
    const nextExcluded = [...new Set([
      ...excluded,
      sourceId,
      ...(sameDefault === undefined ? [] : [sourceIdFor(sameDefault)]),
    ])];
    const restoreExclusions = async (): Promise<void> => {
      const acquired = new Set(nextExcluded.filter(id => !excluded.includes(id)));
      const effective = this.#host.context.globalState.get<string[]>(EXCLUDED_SOURCES_KEY, []);
      const restored = effective.filter(id => !acquired.has(id));
      if (restored.length !== effective.length) await this.#host.context.globalState.update(EXCLUDED_SOURCES_KEY, restored);
    };
    const next = current.filter(setting => sourceIdFor(setting) !== sourceId);
    const rollback = async (): Promise<void> => {
      try {
        if (publication.matches(next)) await publication.update(publication.previous);
      } finally {
        await restoreExclusions();
      }
    };
    try {
      await this.#host.context.globalState.update(EXCLUDED_SOURCES_KEY, nextExcluded);
      if (this.#host.isDisposed() || cancelled() || !publication.current()
        || !this.#host.sameSourceSettings(this.#host.configuredSources(), current)) {
        await restoreExclusions();
        return false;
      }
      await publication.update(next);
      if (this.#host.isDisposed() || cancelled()) {
        await rollback();
        return false;
      }
      if (!publication.current() || this.#host.configuredSources().some(setting => sourceIdFor(setting) === sourceId)) {
        throw new Error('Source removal was not confirmed by the effective VS Code settings.');
      }
    } catch (error) {
      await rollback();
      throw error;
    }
    this.#host.afterRemovalCommitted(sourceId);
    return true;
  }

  private async publishSourceSettings(
    settings: readonly AuthorizedSourceSetting[],
    cancelled: () => boolean,
    refreshAfterAuthorization: boolean,
    metadataOnly: boolean,
    sourceKind?: 'file' | 'folder' | 'agent',
    consent?: DetectedCodexConsent,
    settingsTarget?: vscode.ConfigurationTarget,
  ): Promise<boolean> {
    const samePublicationSettings = consent === undefined
      ? this.#host.sameSourceSettings : sameConsentSourceSettings;
    const consentCurrent = () => consent === undefined || sameConsentSourceSettings(
      this.configuredCodexSourcesForRoot(consent.rootUri), consent.previous,
    );
    if (this.#host.isDisposed() || cancelled() || !consentCurrent()) return false;
    for (const setting of settings) {
      await this.#host.validateSetting(setting, sourceKind);
      if (this.#host.isDisposed() || cancelled() || !consentCurrent()) return false;
    }
    const sourceIds = new Set(settings.map(sourceIdFor));
    const publication = this.#host.configurationMutation(SOURCES_SETTING, settingsTarget);
    const current = this.#host.configuredSources();
    const removedLegacy = consent?.previous.filter(setting => setting.stateRootUri === undefined) ?? [];
    const removedKeys = new Set(removedLegacy.map(consentSourceSettingKey));
    const addedKeys = new Set(settings.filter(setting => !current.some(previous =>
      consentSourceSettingKey(previous) === consentSourceSettingKey(setting),
    )).map(consentSourceSettingKey));
    const next = parseAuthorizedSources([
      ...current.filter(setting => setting.stateRootUri !== undefined || !removedKeys.has(consentSourceSettingKey(setting))),
      ...settings,
    ]);
    const previousMetadataOnlySettings = this.#metadataOnlySourceSettings;
    const metadataOwner = Symbol('source authorization');
    const restoreMetadataOnly = async (): Promise<void> => {
      if (!metadataOnly) return;
      const effective = this.#host.configuredSources();
      const effectiveIds = new Set(effective.map(sourceIdFor));
      for (const id of sourceIds) {
        if (this.#metadataOnlySourceIds.get(id) === metadataOwner && !effectiveIds.has(id)) {
          this.#metadataOnlySourceIds.delete(id);
        }
      }
      if (this.#metadataOnlySourceSettings === next) {
        this.#metadataOnlySourceSettings = this.#host.sameSourceSettings(effective, current)
          ? previousMetadataOnlySettings : effective;
      }
      if ([...sourceIds].some(id => effectiveIds.has(id))) {
        try {
          await this.#host.registerSavedFileMetadata();
        } finally {
          this.#host.fireChanged();
        }
      }
    };
    if (![...sourceIds].every(id => next.some(setting => sourceIdFor(setting) === id))) {
      throw new Error('Source authorization exceeded the configured source bound.');
    }
    const excluded = this.#host.context.globalState.get<string[]>(EXCLUDED_SOURCES_KEY, []);
    const nextExcluded = excluded.filter(id => !sourceIds.has(id));
    const removedExclusions = excluded.filter(id => sourceIds.has(id));
    const rollbackExclusions = async (): Promise<void> => {
      const effective = this.#host.context.globalState.get<string[]>(EXCLUDED_SOURCES_KEY, []);
      const restored = [...effective, ...removedExclusions.filter(id => !effective.includes(id))];
      if (restored.length !== effective.length) await this.#host.context.globalState.update(EXCLUDED_SOURCES_KEY, restored);
    };
    const rollbackSettings = async (): Promise<void> => {
      const effective = parseAuthorizedSources(publication.read());
      if (publication.matches(next)) {
        await publication.update(publication.previous);
        if (consent !== undefined && removedLegacy.length > 0
          && !sameConsentSourceSettings(
            this.configuredCodexSourcesForRoot(consent.rootUri, parseAuthorizedSources(publication.read())),
            this.configuredCodexSourcesForRoot(consent.rootUri, current),
          )) throw new Error('Legacy Codex source restoration was not confirmed.');
      } else if (consent !== undefined && removedLegacy.length > 0) {
        if (!sameConsentSourceSettings(
          this.configuredCodexSourcesForRoot(consent.rootUri, effective),
          this.configuredCodexSourcesForRoot(consent.rootUri, next),
        )) throw new Error('Concurrent Codex settings prevent legacy source restoration.');
        const restored = parseAuthorizedSources([
          ...effective.filter(setting => !addedKeys.has(consentSourceSettingKey(setting))),
          ...removedLegacy,
        ]);
        await publication.update(restored);
        if (!sameConsentSourceSettings(
          this.configuredCodexSourcesForRoot(consent.rootUri, parseAuthorizedSources(publication.read())),
          this.configuredCodexSourcesForRoot(consent.rootUri, current),
        )) throw new Error('Legacy Codex source restoration was not confirmed.');
      }
    };
    await this.#host.context.globalState.update(EXCLUDED_SOURCES_KEY, nextExcluded);
    if (this.#host.isDisposed() || cancelled() || !publication.current() || !consentCurrent()
      || !samePublicationSettings(this.#host.configuredSources(), current)) {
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
      const effective = this.#host.configuredSources();
      if (this.#host.isDisposed() || cancelled()) return false;
      if (!publication.current() || ![...next].every(setting =>
        effective.some(candidate => sourceIdFor(candidate) === sourceIdFor(setting)),
      )) throw new Error('Source authorization was not confirmed by the effective VS Code settings.');
      if (consent !== undefined && !sameConsentSourceSettings(
        this.configuredCodexSourcesForRoot(consent.rootUri, effective),
        this.configuredCodexSourcesForRoot(consent.rootUri, next),
      )) throw new Error('Codex source settings changed during confirmation.');
      committed = true;
    } finally {
      if (!committed) {
        try {
          await rollbackSettings();
        } finally {
          try {
            await rollbackExclusions();
          } finally {
            await restoreMetadataOnly();
          }
        }
      }
    }
    this.#host.fireChanged();
    if (refreshAfterAuthorization && this.#host.isEnabled()) await this.#host.refresh();
    return true;
  }
}

// Consent uses exact configuration tuples. The runtime ID treats an omitted
// metadata root as equivalent to an explicit root equal to the source.
function consentSourceSettingKey(setting: AuthorizedSourceSetting): string {
  return JSON.stringify([setting.provider, setting.rootUri, setting.stateRootUri ?? null]);
}

export function sameConsentSourceSettings(left: readonly AuthorizedSourceSetting[], right: readonly AuthorizedSourceSetting[]): boolean {
  return JSON.stringify(left.map(consentSourceSettingKey).sort()) === JSON.stringify(right.map(consentSourceSettingKey).sort());
}
