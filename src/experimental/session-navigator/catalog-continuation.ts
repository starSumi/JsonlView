import type { CatalogContinuationExpectation, CatalogStoredSnapshot, SessionCatalogPort } from '@application/index';
import { isSessionSourceChangedError } from './provider-errors';
import { DEFAULT_SESSION_NAVIGATOR_BUDGET, type SessionNavigatorProvider } from './types';

interface CatalogContinuation extends CatalogContinuationExpectation {
  readonly sourceId: string;
  readonly signal: AbortSignal;
  readonly isSourceCurrent: () => boolean;
}

type ContinuationResult =
  | { readonly kind: 'committed'; readonly snapshot: CatalogStoredSnapshot }
  | { readonly kind: 'cancelled' | 'stale' | 'source-changed' }
  | { readonly kind: 'failed'; readonly error: unknown };

export async function loadCatalogContinuation(
  store: SessionCatalogPort,
  continuation: CatalogContinuation,
  getProvider: () => SessionNavigatorProvider,
): Promise<ContinuationResult> {
  const { sourceId, generation, cursor, fingerprint, signal, isSourceCurrent } = continuation;
  const interruption = (): 'cancelled' | 'stale' | undefined => {
    if (signal.aborted) return 'cancelled';
    if (!isSourceCurrent()) return 'stale';
    const state = store.getSourcePageState(sourceId);
    if (state?.generation !== generation || state.nextCursor !== cursor || state.fingerprint !== fingerprint) return 'stale';
  };
  const sourceChanged = (): ContinuationResult => {
    if (!store.invalidateContinuationIfCurrent(sourceId, { generation, cursor, fingerprint })) return { kind: 'stale' };
    store.markUpdateAvailable(sourceId, true);
    return { kind: 'source-changed' };
  };

  const beforeScan = interruption();
  if (beforeScan !== undefined) return { kind: beforeScan };
  try {
    const provider = getProvider();
    const page = provider.scanPage === undefined
      ? await provider.scan(signal, DEFAULT_SESSION_NAVIGATOR_BUDGET)
      : await provider.scanPage(signal, DEFAULT_SESSION_NAVIGATOR_BUDGET, cursor);
    const afterScan = interruption();
    if (afterScan !== undefined) return { kind: afterScan };
    if (page.fingerprint !== fingerprint) return sourceChanged();

    const { nextCursor: snapshotCursor, ...snapshot } = page.snapshot;
    const returnedCursor = page.nextCursor ?? snapshotCursor;
    const nextCursor = returnedCursor === cursor ? undefined : returnedCursor;
    return {
      kind: 'committed',
      snapshot: store.appendSnapshot(sourceId, {
        ...snapshot,
        // A cursor that cannot advance still indicates incomplete coverage.
        truncated: snapshot.truncated || returnedCursor !== undefined,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      }, fingerprint, { expectedGeneration: generation, expectedCursor: cursor, expectedFingerprint: fingerprint, signal }),
    };
  } catch (error) {
    const interrupted = interruption();
    if (interrupted !== undefined) return { kind: interrupted };
    if (isSessionSourceChangedError(error)) return sourceChanged();
    return { kind: 'failed', error };
  }
}
