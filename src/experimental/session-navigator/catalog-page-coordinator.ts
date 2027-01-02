import type { CatalogContinuationExpectation, SessionCatalogPort } from '@application/index';
import { loadCatalogContinuation } from './catalog-continuation';
import type { SourceControllerRegistry } from './source-controller-registry';
import type { CatalogPageCommit, CatalogPageLoadResult, SessionNavigatorProvider } from './types';

export interface CatalogSourceStatus {
  phase: 'loading' | 'error';
  detail?: string;
  readonly owner?: object;
}

interface CatalogPagePort {
  readonly sourceControllers: SourceControllerRegistry;
  readonly sourceStatus: Map<string, CatalogSourceStatus>;
  isDisposed(): boolean;
  onChange(reason: 'catalog-page' | 'catalog-refresh'): void;
}

interface CatalogPageRequest extends CatalogContinuationExpectation {
  readonly sourceId: string;
  readonly sourceEpoch: number;
  readonly isSourceCurrent: () => boolean;
}

/** Owns manual page coalescing, loading status and guarded commit receipts. */
export class CatalogPageCoordinator {
  readonly #port: CatalogPagePort;
  readonly #flights = new Map<string, Promise<CatalogPageLoadResult>>();

  constructor(port: CatalogPagePort) {
    this.#port = port;
  }

  load(
    store: SessionCatalogPort,
    request: CatalogPageRequest,
    getProvider: () => SessionNavigatorProvider,
  ): Promise<CatalogPageLoadResult> {
    const { sourceId, generation, cursor } = request;
    const key = sourceId + '\u0000' + generation + '\u0000' + cursor;
    const existing = this.#flights.get(key);
    if (existing !== undefined) return existing;

    const owner = {};
    const controller = new AbortController();
    const { sourceControllers, sourceStatus } = this.#port;
    sourceControllers.add(sourceId, controller);
    const flight = Promise.resolve()
      .then(() => this.run(store, request, controller.signal, owner, getProvider))
      .finally(() => {
        sourceControllers.delete(sourceId, controller);
        if (this.#flights.get(key) === flight) this.#flights.delete(key);
        const status = sourceStatus.get(sourceId);
        if (status?.owner === owner && status.phase === 'loading') sourceStatus.delete(sourceId);
      })
      .then(result => {
        // Reentrant observers can start another page after this flight releases its owners.
        if (result.kind === 'committed' && !this.#port.isDisposed()) this.#port.onChange('catalog-page');
        return result;
      });
    this.#flights.set(key, flight);
    return flight;
  }

  private async run(
    store: SessionCatalogPort,
    request: CatalogPageRequest,
    signal: AbortSignal,
    owner: object,
    getProvider: () => SessionNavigatorProvider,
  ): Promise<CatalogPageLoadResult> {
    const { sourceId, generation, cursor, fingerprint, sourceEpoch, isSourceCurrent } = request;
    const { sourceStatus } = this.#port;
    const result = await loadCatalogContinuation(store, { sourceId, generation, cursor, fingerprint, signal, isSourceCurrent }, () => {
      sourceStatus.set(sourceId, { phase: 'loading', owner });
      return getProvider();
    });
    if (result.kind === 'source-changed') {
      if (sourceStatus.get(sourceId)?.owner === owner) sourceStatus.delete(sourceId);
      this.#port.onChange('catalog-refresh');
    } else if (result.kind === 'failed' && sourceStatus.get(sourceId)?.owner === owner) {
      const { error } = result;
      sourceStatus.set(sourceId, { phase: 'error', detail: error instanceof Error ? error.message : String(error), owner });
    }
    if (result.kind !== 'committed') return { kind: result.kind };

    const { sourceGeneration, nextCursor } = result.snapshot;
    const receipt: CatalogPageCommit = {
      flightOwner: owner,
      sourceId,
      sourceEpoch,
      fromGeneration: generation,
      toGeneration: sourceGeneration,
      expectedCursor: cursor,
      nextCursor: nextCursor ?? null,
      fingerprint,
      isCurrent: () => {
        if (signal.aborted || !isSourceCurrent()) return false;
        const current = store.getSourcePageState(sourceId);
        return current?.generation === sourceGeneration && current.fingerprint === fingerprint
          && (current.nextCursor ?? null) === (nextCursor ?? null)
          && store.listSources().some(candidate => candidate.sourceId === sourceId && !candidate.updateAvailable);
      },
    };
    return { kind: 'committed', receipt };
  }
}
