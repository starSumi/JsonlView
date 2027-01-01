import type { RequestRegistry } from './request-registry';

const limits = {
  studio: 1024,
  material: 1024,
  sessions: 4096,
  mcp: 4096,
  operations: 4096,
  waterfall: 4096,
} as const;

type RequestFamily = keyof typeof limits;

/** Retains each admitted ID for the life of its view, including after cancellation. */
export class DocumentRequestAdmission {
  private readonly claimed = new Map<RequestFamily, Set<string>>();
  private readonly requests: RequestRegistry;

  public constructor(requests: RequestRegistry) {
    this.requests = requests;
  }

  public start(family: RequestFamily, requestId: string, latestLane?: string): AbortSignal | undefined {
    let ids = this.claimed.get(family);
    if (ids === undefined) {
      ids = new Set();
      this.claimed.set(family, ids);
    }
    if (ids.has(requestId) || ids.size >= limits[family]) return undefined;

    // startLatest can invoke the predecessor's abort listeners synchronously.
    ids.add(requestId);
    try {
      return latestLane === undefined ? this.requests.start(requestId) : this.requests.startLatest(latestLane, requestId);
    } catch (error) {
      ids.delete(requestId);
      throw error;
    }
  }
}
