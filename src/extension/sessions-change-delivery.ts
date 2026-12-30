import type { SnapshotIdentity } from '@shared/types';
import {
  mergeStudioSessionsChangeReason,
  studioSessionsChangeReason,
  type StudioSessionsChange,
  type StudioSessionsChangeReason,
} from '@shared/contracts/studio-sessions';

export type SessionsChangeIdentity = Readonly<Pick<SnapshotIdentity, 'documentId' | 'generation' | 'epoch'>>;

interface ChangeOwner {
  readonly identity: SessionsChangeIdentity;
  pending: StudioSessionsChangeReason | undefined;
  inFlight: StudioSessionsChangeReason | undefined;
  delivery: Promise<boolean> | undefined;
  flight: Promise<void> | undefined;
}

export class SessionsChangeDelivery {
  private owner: ChangeOwner | undefined;
  private readonly isDisposed: () => boolean;
  private readonly captureIdentity: () => SessionsChangeIdentity;
  private readonly isCurrentIdentity: (identity: SessionsChangeIdentity) => boolean;
  private readonly broadcast: (identity: SessionsChangeIdentity, reason: StudioSessionsChangeReason) => Promise<boolean>;

  constructor(
    isDisposed: () => boolean,
    captureIdentity: () => SessionsChangeIdentity,
    isCurrentIdentity: (identity: SessionsChangeIdentity) => boolean,
    broadcast: (identity: SessionsChangeIdentity, reason: StudioSessionsChangeReason) => Promise<boolean>,
  ) {
    this.isDisposed = isDisposed;
    this.captureIdentity = captureIdentity;
    this.isCurrentIdentity = isCurrentIdentity;
    this.broadcast = broadcast;
  }

  public publish(change?: StudioSessionsChange): Promise<void> {
    if (this.isDisposed()) return Promise.resolve();
    if (this.owner === undefined || !this.isCurrentIdentity(this.owner.identity)) {
      this.owner = { identity: this.captureIdentity(), pending: undefined, inFlight: undefined, delivery: undefined, flight: undefined };
    }
    this.owner.pending = mergeStudioSessionsChangeReason(this.owner.pending, studioSessionsChangeReason(change));
    return this.flushPending();
  }

  public authorityPending(): boolean {
    const owner = this.owner;
    return owner !== undefined && this.isCurrentIdentity(owner.identity)
      && (owner.pending === 'authority' || owner.inFlight === 'authority');
  }

  public async flushAuthority(): Promise<void> {
    const owner = this.owner;
    const flight = this.flushPending();
    void flight.catch(() => undefined);
    // A later hint may still be draining after the last authority post was admitted.
    while (owner && this.owner === owner && this.isCurrentIdentity(owner.identity) && this.authorityPending()) {
      if (!owner.delivery) { await flight; return; }
      if (!await owner.delivery) return;
    }
  }

  public dispose(): void {
    this.owner = undefined;
  }

  public flushPending(): Promise<void> {
    const owner = this.owner;
    if (!owner || this.isDisposed() || !this.isCurrentIdentity(owner.identity)) return Promise.resolve();
    if (owner.flight) return owner.flight;
    const current = () => !this.isDisposed() && this.owner === owner && this.isCurrentIdentity(owner.identity);
    let failed = false;
    const run = async (): Promise<void> => {
      while (current() && owner.pending) {
        const reason = owner.pending;
        owner.pending = undefined;
        owner.inFlight = reason;
        const retain = () => {
          if (current()) owner.pending = mergeStudioSessionsChangeReason(owner.pending, reason);
        };
        try {
          owner.delivery = this.broadcast(owner.identity, reason);
          if (!await owner.delivery) { failed = true; retain(); return; }
        } catch (error) { failed = true; retain(); throw error; }
        finally { owner.inFlight = undefined; owner.delivery = undefined; }
      }
    };
    const flight = run().finally(() => { owner.flight = undefined; })
      .then(() => { if (!failed && current() && owner.pending) return this.flushPending(); });
    owner.flight = flight;
    return flight;
  }
}
