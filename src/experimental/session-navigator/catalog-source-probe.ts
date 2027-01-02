import type { SessionCatalogPort } from '@application/index';
import type { SessionNavigatorProvider } from './types';

interface ProbeTarget {
  readonly sourceId: string;
  getProvider(): Pick<SessionNavigatorProvider, 'probe'>;
}

interface CatalogSourceProbePort {
  isEligible(): boolean;
  openStore(): Promise<Pick<SessionCatalogPort, 'getFingerprint' | 'markUpdateAvailable'>>;
  scope(): ReadonlySet<string>;
  targets(scope: ReadonlySet<string>): Iterable<ProbeTarget>;
  refresh(scope: ReadonlySet<string>, signal: AbortSignal): Promise<void>;
}

interface ProbeFlight {
  readonly controller: AbortController;
  readonly result: Promise<void>;
}

interface ObservedFingerprint {
  readonly baseline: string;
  readonly fingerprint: string;
}

/** Owns the background probe flight and its one-use fingerprint observations. */
export class CatalogSourceProbe {
  readonly #port: CatalogSourceProbePort;
  readonly #checkedAt = new Map<string, string>();
  readonly #observed = new Map<string, ObservedFingerprint>();
  #flight: ProbeFlight | undefined;

  constructor(port: CatalogSourceProbePort) {
    this.#port = port;
  }

  checkedAt(sourceId: string): string | undefined {
    return this.#checkedAt.get(sourceId);
  }

  retainObservedSources(sourceIds: ReadonlySet<string>): void {
    for (const id of this.#observed.keys()) {
      if (!sourceIds.has(id)) this.#observed.delete(id);
    }
  }

  takeObservedFingerprint(sourceId: string, baseline: string): string | undefined {
    const observation = this.#observed.get(sourceId);
    this.#observed.delete(sourceId);
    return observation?.baseline === baseline ? observation.fingerprint : undefined;
  }

  start(): Promise<void> {
    if (!this.#port.isEligible()) return Promise.resolve();
    const existing = this.#flight;
    if (existing !== undefined && !existing.controller.signal.aborted) return existing.result;

    const controller = new AbortController();
    let complete!: (result: Promise<void>) => void;
    const result = new Promise<void>(resolve => { complete = resolve; });
    const flight = { controller, result };
    // Opening the store can synchronously reenter the Navigator.
    this.#flight = flight;
    complete(this.run(controller.signal).finally(() => {
      if (this.#flight === flight) this.#flight = undefined;
    }));
    return result;
  }

  abort(): void {
    // Abort listeners can synchronously request a refresh or start a new probe.
    this.#observed.clear();
    this.#flight?.controller.abort();
  }

  private async run(signal: AbortSignal): Promise<void> {
    const port = this.#port;
    try {
      const store = await port.openStore();
      const scope = port.scope();
      let needsRefresh = false;
      for (const { sourceId, getProvider } of port.targets(scope)) {
        if (signal.aborted || !port.isEligible()) return;
        const provider = getProvider();
        try {
          const fingerprint = await provider.probe(signal);
          if (signal.aborted || !port.isEligible()) return;
          this.#checkedAt.set(sourceId, new Date().toISOString());
          const baseline = store.getFingerprint(sourceId);
          if (baseline === undefined) {
            needsRefresh = true;
            continue;
          }
          const changed = fingerprint !== baseline;
          store.markUpdateAvailable(sourceId, changed);
          needsRefresh ||= changed;
          if (changed) this.#observed.set(sourceId, { baseline, fingerprint });
          else this.#observed.delete(sourceId);
        } catch {
          // Keep the current catalog on probe failure so a later probe or refresh can retry.
        }
      }
      if (needsRefresh && !signal.aborted && port.isEligible()) await port.refresh(scope, signal);
    } catch {
      // Background probing is best effort and must settle even when the catalog is unavailable.
    }
  }
}
