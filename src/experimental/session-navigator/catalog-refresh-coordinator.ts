export type SourceRefreshOutcome = 'accepted' | 'failed' | 'cancelled';

type RefreshScope = ReadonlySet<string> | null;
type RefreshOutcomes = ReadonlyMap<string, SourceRefreshOutcome>;

interface CatalogRefreshPort {
  runPass(signal: AbortSignal, scope: RefreshScope): Promise<RefreshOutcomes>;
  canRepeat(): boolean;
  onSettled(): void;
}

/** Owns the shared refresh promise and the lifetime of each catalog scan pass. */
export class CatalogRefreshCoordinator {
  readonly #port: CatalogRefreshPort;
  #active: Promise<RefreshOutcomes> | undefined;
  #scan: AbortController | undefined;
  #refreshAgain = false;
  #queuedScope: RefreshScope | undefined;

  constructor(port: CatalogRefreshPort) {
    this.#port = port;
  }

  get active(): Promise<RefreshOutcomes> | undefined {
    return this.#active;
  }

  get scanSignal(): AbortSignal | undefined {
    return this.#scan?.signal;
  }

  abortScan(): void {
    this.#scan?.abort();
  }

  requestAnotherPass(scope?: RefreshScope): void {
    this.#refreshAgain = true;
    if (scope !== undefined) this.#queuedScope = scope;
  }

  queueSource(sourceId: string): void {
    this.requestAnotherPass(this.#queuedScope === null
      ? null : new Set([...(this.#queuedScope ?? []), sourceId]));
  }

  start(scope: RefreshScope, prepare?: () => void): Promise<RefreshOutcomes> {
    if (this.#active !== undefined) return this.#active;
    this.#refreshAgain = false;
    this.#queuedScope = undefined;
    let complete!: (result: Promise<RefreshOutcomes>) => void;
    const active = new Promise<RefreshOutcomes>(resolve => { complete = resolve; });
    // Invalidation and notifications can call back into the service synchronously.
    this.#active = active;
    complete(this.run(scope, active, prepare));
    return active;
  }

  private async run(initialScope: RefreshScope, active: Promise<RefreshOutcomes>, prepare?: () => void): Promise<RefreshOutcomes> {
    const outcomes = new Map<string, SourceRefreshOutcome>();
    let scope = initialScope;
    let prepareFirstPass = prepare;
    try {
      while (true) {
        const controller = new AbortController();
        this.#scan = controller;
        try {
          // Preparation can synchronously cancel or rescope this pass.
          prepareFirstPass?.();
          prepareFirstPass = undefined;
          const passOutcomes = await this.#port.runPass(controller.signal, scope);
          for (const [sourceId, outcome] of passOutcomes) outcomes.set(sourceId, outcome);
        } finally {
          if (this.#scan === controller) this.#scan = undefined;
        }
        if (!this.#refreshAgain || !this.#port.canRepeat()) return outcomes;
        if (this.#queuedScope !== undefined) scope = this.#queuedScope;
        this.#refreshAgain = false;
        this.#queuedScope = undefined;
      }
    } finally {
      if (this.#active === active) {
        this.#active = undefined;
        this.#port.onSettled();
      }
    }
  }
}
