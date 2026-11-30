import type { SnapshotIdentity, WebviewRequest } from '@shared/types';
import type { StudioResourceNavigationPresentation } from '@shared/contracts/studio-sessions';
import type { PendingRevealIntent, PresentationOpenResult } from '@experimental/session-navigator/reveal-intents';

type Identity = Pick<SnapshotIdentity, 'documentId' | 'generation' | 'epoch'>;
type Guard = Pick<PendingRevealIntent, 'intentId' | 'retired' | 'isAuthorized'>;
type Failure = Exclude<PresentationOpenResult['outcome'], 'accepted'>;
interface Pending { guard: Guard; identity: Identity; aborted: () => void; resolve: (result: PresentationOpenResult) => void }
const same = (a: Identity, b: Identity): boolean => a.documentId === b.documentId && a.generation === b.generation && a.epoch === b.epoch;

/** Target-local adoption handshake. The registry alone owns expiry and authorization lifetime. */
export class ResourcePresentationDelivery {
  #pending: Pending | undefined;
  private readonly identity: () => Identity;
  private readonly post: (presentation: StudioResourceNavigationPresentation, intentId: string, identity: Identity) => Promise<boolean>;
  public constructor(identity: () => Identity,
    post: (presentation: StudioResourceNavigationPresentation, intentId: string, identity: Identity) => Promise<boolean>) {
    this.identity = identity; this.post = post;
  }

  public deliver(presentation: StudioResourceNavigationPresentation, guard: Guard): Promise<PresentationOpenResult> {
    this.cancel('superseded');
    if (guard.retired.aborted || !guard.isAuthorized()) return Promise.resolve({ kind: 'presentation-only', intentId: guard.intentId, outcome: 'unauthorized' });
    const identity = { ...this.identity() };
    return new Promise(resolve => {
      const pending: Pending = { guard, identity, resolve, aborted: () => { if (this.#pending === pending) this.cancel('cancelled'); } };
      this.#pending = pending;
      guard.retired.addEventListener('abort', pending.aborted, { once: true });
      if (guard.retired.aborted) { pending.aborted(); return; }
      void this.post(presentation, guard.intentId, identity).then(delivered => {
        if (!delivered && this.#pending === pending) this.cancel('no-view');
      }, () => { if (this.#pending === pending) this.cancel('no-view'); });
    });
  }

  public accept(request: Extract<WebviewRequest, { type: 'STUDIO_PRESENTATION_ACK' }>): void {
    const pending = this.#pending;
    if (pending === undefined || request.payload.intentId !== pending.guard.intentId) return;
    if (!same(pending.identity, this.identity())) { this.cancel('stale'); return; }
    if (!same(request, pending.identity)) return;
    if (pending.guard.retired.aborted || !pending.guard.isAuthorized()) { this.cancel('unauthorized'); return; }
    this.#pending = undefined;
    pending.guard.retired.removeEventListener('abort', pending.aborted);
    pending.resolve({ kind: 'presentation-only', intentId: pending.guard.intentId, outcome: 'accepted', ...pending.identity });
  }

  public cancel(outcome: Failure): void {
    const pending = this.#pending;
    if (pending === undefined) return;
    this.#pending = undefined;
    pending.guard.retired.removeEventListener('abort', pending.aborted);
    pending.resolve({ kind: 'presentation-only', intentId: pending.guard.intentId, outcome });
  }
}
