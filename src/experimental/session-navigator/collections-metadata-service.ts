import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { CollectionsError, type CollectionReferenceIdentity, type CollectionsPort, type UserCollection } from '@application/index';
import { CollectionsStore, type CollectionsMutationInput } from '@infrastructure/navigator/collections-store';
import { isStudioResourceOpenPresentation, type StudioCollectionEntryRow, type StudioCollectionMutation, type StudioResourceOpenPresentation } from '@shared/contracts/studio-sessions';
import { CollectionsMutationRecovery, type CollectionsMutationState } from './collections-recovery';

export interface CollectionsHost {
  /** Reads the authorized catalog only. Collection membership never grants source access. */
  readonly labelForReference: (reference: CollectionReferenceIdentity) => string | undefined;
  readonly generationForReference?: (reference: CollectionReferenceIdentity) => string | undefined;
  readonly openReference: (reference: CollectionReferenceIdentity, isCurrent: () => boolean,
    presentation?: StudioResourceOpenPresentation, isReferenceCurrent?: () => boolean) => Promise<boolean>;
  readonly changed?: () => void;
}
type StoreOpener = (path: string) => Promise<CollectionsPort>;

/** Headless metadata and durable mutation owner. The SPA owns every collection interaction. */
export class CollectionsMetadataService {
  readonly #path: string;
  readonly #host: CollectionsHost;
  readonly #open: StoreOpener;
  readonly #recovery: CollectionsMutationRecovery;
  #store: CollectionsPort | undefined;
  #opening: Promise<CollectionsPort | undefined> | undefined;
  #disposed = false;

  public constructor(storageRoot: string, host: CollectionsHost, state: CollectionsMutationState, open: StoreOpener = CollectionsStore.open) {
    this.#path = join(storageRoot, 'collections', 'metadata.sqlite');
    this.#host = host;
    this.#open = open;
    this.#recovery = new CollectionsMutationRecovery(state, () => !this.#disposed, command => {
      if ((command.action === 'addEntry' || command.action === 'rebindEntry') && this.#host.labelForReference(command.payload.identity) === undefined) throw new CollectionsError('SOURCE_UNAVAILABLE');
    });
  }

  public async listForStudio(collectionId?: string, cursor?: string): Promise<{
    readonly metadataRevision: string;
    readonly collections: readonly UserCollection[];
    readonly entries: readonly StudioCollectionEntryRow[];
    readonly nextCursor?: string;
  }> {
    const store = await this.store(false);
    if (store === undefined) return { metadataRevision: '0', collections: [], entries: [] };
    const request = cursor === undefined ? {} : { cursor };
    if (collectionId === undefined) {
      const page = store.listCollections(request);
      return { metadataRevision: page.metadataRevision, collections: page.items, entries: [], ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }) };
    }
    const page = store.listEntries(collectionId, request);
    const collection = store.getCollection(collectionId);
    if (collection === undefined) throw new CollectionsError('NOT_FOUND');
    const entries: StudioCollectionEntryRow[] = page.items.map(entry => {
      const retained = { entryId: entry.entryId, collectionId: entry.collectionId, referenceKind: entry.referenceKind,
        ...(entry.localArchivedAtMs === undefined ? {} : { localArchivedAtMs: entry.localArchivedAtMs }) };
      const label = this.#host.labelForReference(entry);
      if (label === undefined) return { ...retained, available: false };
      const generation = this.#host.generationForReference?.(entry);
      return { ...retained, available: true, ...(entry.displayAlias === undefined ? {} : { displayAlias: entry.displayAlias }), providerId: entry.providerId, sourceId: entry.sourceId, nativeId: entry.nativeId,
        label, ...(generation === undefined ? {} : { generation }) };
    });
    return { metadataRevision: page.metadataRevision, collections: [collection], entries, ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }) };
  }

  public async mutateForStudio(mutation: StudioCollectionMutation, expectedRevision: string, operationId: string): Promise<void> {
    const store = await this.store(true);
    if (store === undefined || this.#disposed) throw new CollectionsError('METADATA_UNAVAILABLE');
    const input = this.inputFor(mutation, expectedRevision);
    // Receipt replay precedes guards in the store, so an acknowledged operation remains idempotent.
    const guard = (): void => {
      if (this.#disposed) throw new CollectionsError('METADATA_UNAVAILABLE');
      if (mutation.action === 'addEntry') this.assertReference(mutation.identity, mutation.expectedGeneration);
      else if (mutation.action === 'rebindEntry') {
        this.assertEntry(store, mutation.collectionId, mutation.entryId, mutation.expectedOriginalGeneration);
        this.assertReference(mutation.identity, mutation.expectedGeneration);
      } else if ('entryId' in mutation) this.assertEntry(store, mutation.collectionId, mutation.entryId, mutation.expectedGeneration);
    };
    await this.#recovery.execute(store, input, guard, operationId);
    this.#host.changed?.();
  }

  private inputFor(mutation: StudioCollectionMutation, expectedRevision: string): CollectionsMutationInput {
    switch (mutation.action) {
      case 'createCollection': return { expectedRevision, action: 'createCollection', payload: { displayName: mutation.displayName } };
      case 'renameCollection': return { expectedRevision, action: 'renameCollection', payload: { collectionId: mutation.collectionId, displayName: mutation.displayName } };
      case 'deleteCollection': return { expectedRevision, action: 'deleteCollection', payload: { collectionId: mutation.collectionId } };
      case 'removeEntry': return { expectedRevision, action: 'removeEntry', payload: { collectionId: mutation.collectionId, entryId: mutation.entryId } };
      case 'setAlias': return { expectedRevision, action: 'setAlias', payload: { entryId: mutation.entryId, displayAlias: mutation.displayAlias } };
      case 'setLocalArchive': return { expectedRevision, action: 'setLocalArchive', payload: { entryId: mutation.entryId, archived: mutation.archived } };
      case 'addEntry': return { expectedRevision, action: 'addEntry', payload: { collectionId: mutation.collectionId, identity: mutation.identity } };
      case 'rebindEntry': return { expectedRevision, action: 'rebindEntry', payload: { entryId: mutation.entryId, identity: mutation.identity } };
    }
  }

  private assertReference(identity: CollectionReferenceIdentity, generation?: string): void {
    if (this.#host.labelForReference(identity) === undefined || (generation !== undefined && this.#host.generationForReference?.(identity) !== generation)) throw new CollectionsError('SOURCE_UNAVAILABLE');
  }

  private assertEntry(store: CollectionsPort, collectionId: string, entryId: string, generation?: string): void {
    const entry = store.getEntry(collectionId, entryId);
    if (entry === undefined) throw new CollectionsError('NOT_FOUND');
    if (generation !== undefined && this.#host.generationForReference?.(entry) !== generation) throw new CollectionsError('SOURCE_UNAVAILABLE');
  }

  public async openForStudio(collectionId: string, entryId: string, isCurrent: () => boolean = () => true,
    presentation?: StudioResourceOpenPresentation): Promise<boolean> {
    const store = await this.store(false);
    const entry = store?.getEntry(collectionId, entryId);
    if (store === undefined || entry === undefined || this.#host.labelForReference(entry) === undefined || this.#disposed || !isCurrent()) return false;
    if (presentation === undefined) return this.#host.openReference(entry, isCurrent);
    if (!isStudioResourceOpenPresentation(presentation) || presentation.origin.route !== 'collections') return false;
    const origin = presentation.origin;
    if (origin.collectionId !== collectionId || origin.entryId !== entryId) return false;
    const cursor = origin.cursors.at(-1);
    const page = store.listEntries(collectionId, cursor === null || cursor === undefined ? {} : { cursor });
    if (page.metadataRevision !== origin.metadataRevision || !page.items.some(item => item.entryId === entry.entryId)) return false;
    const authority = (): boolean => {
      if (this.#disposed || this.#host.labelForReference(entry) === undefined) return false;
      const current = store.getEntry(collectionId, entryId);
      return current !== undefined && current.sourceId === entry.sourceId && current.nativeId === entry.nativeId
        && current.providerId === entry.providerId && current.referenceKind === entry.referenceKind
        && store.listEntries(collectionId, { limit: 1 }).metadataRevision === origin.metadataRevision;
    };
    return this.#host.openReference(entry, isCurrent, { leftPaneWidth: presentation.leftPaneWidth,
      origin: { ...origin, collectionId: entry.collectionId, entryId: entry.entryId, metadataRevision: page.metadataRevision,
        cursors: [...origin.cursors], ...(origin.anchor === undefined ? {} : { anchor: { ...origin.anchor } }) } }, authority);
  }

  public async archivedSessionReferences(identities: readonly CollectionReferenceIdentity[]): Promise<readonly CollectionReferenceIdentity[]> {
    return (await this.store(false))?.listArchivedSessionReferences(identities) ?? [];
  }

  public async retryForStudio(): Promise<void> {
    const store = await this.store(false);
    if (!this.#disposed && store !== undefined) await this.#recovery.recover(store);
    this.#host.changed?.();
  }

  private async store(create: boolean): Promise<CollectionsPort | undefined> {
    if (this.#disposed) return undefined;
    if (this.#store !== undefined) return this.#store;
    if (this.#opening !== undefined) {
      await this.#opening;
      return this.#store ?? (create && !this.#disposed ? this.store(true) : undefined);
    }
    const opening = this.openStore(create);
    this.#opening = opening;
    try { return await opening; } finally { if (this.#opening === opening) this.#opening = undefined; }
  }

  private async openStore(create: boolean): Promise<CollectionsPort | undefined> {
    if (!create || this.#recovery.hasPending()) {
      try { await stat(this.#path); } catch (error) {
        if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT' && !this.#recovery.hasPending()) return undefined;
        throw new CollectionsError('METADATA_UNAVAILABLE');
      }
    }
    if (this.#disposed) return undefined;
    const store = await this.#open(this.#path);
    if (this.#disposed) { store.close(); return undefined; }
    try { await this.#recovery.recover(store); } catch { /* Readable metadata remains available; pending recovery blocks new writes. */ }
    if (this.#disposed) { store.close(); return undefined; }
    this.#store = store;
    return store;
  }

  public dispose(): void { this.#disposed = true; this.#store?.close(); this.#store = undefined; }
}
