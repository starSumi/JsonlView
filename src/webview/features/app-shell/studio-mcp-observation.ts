import { MCP_OPS_FRESHNESS_MS, type OpsSnapshot } from '@shared/contracts/mcp-ops';
import { isStudioMcpChanged, type StudioMcpChanged } from '@shared/contracts/studio-mcp';

/** Owns only observation invalidation and one freshness timeout, never query or grant work. */
export class StudioMcpObservation {
  private readonly snapshot: () => void;
  private readonly cancel: () => void;
  private readonly now: () => number;
  private identity = '';
  private active = false;
  private revision = -1;
  private dirtyRevision = -1;
  private attemptedRevision = -1;
  private pending = false;
  private expiredAt: string | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(snapshot: () => void, cancel: () => void, now: () => number = Date.now) {
    this.snapshot = snapshot;
    this.cancel = cancel;
    this.now = now;
  }

  setContext(identity: string, active: boolean): void {
    if (identity === this.identity && active === this.active) return;
    this.clearTimer();
    this.cancel(); this.pending = false;
    if (identity !== this.identity) {
      this.revision = -1; this.dirtyRevision = -1; this.attemptedRevision = -1; this.expiredAt = undefined;
    }
    this.identity = identity; this.active = active && identity.length > 0;
    if (this.active) this.requestFull();
  }

  invalidate(change: StudioMcpChanged): void {
    if (!this.active || !isStudioMcpChanged(change) || change.revision <= this.revision) return;
    this.dirtyRevision = Math.max(this.dirtyRevision, change.revision);
    if (!this.pending && this.dirtyRevision > this.attemptedRevision) this.requestFull();
  }

  acceptSnapshot(value: OpsSnapshot): void {
    this.pending = false;
    if (value.revision < this.revision) return;
    this.revision = value.revision;
    this.clearTimer();
    if (!this.active) return;
    // A gap always settles through a full snapshot; never forward/apply an event.
    // At most one retry per announced revision prevents a broken producer loop.
    if (this.dirtyRevision > this.revision && this.dirtyRevision > this.attemptedRevision) this.requestFull();
    if (value.availability !== 'known' || value.observedAt === null || value.observedAt === this.expiredAt) return;
    const observedAt = value.observedAt;
    const remaining = Date.parse(observedAt) + MCP_OPS_FRESHNESS_MS + 1 - this.now();
    this.timer = setTimeout(() => {
      this.timer = undefined; this.expiredAt = observedAt;
      if (this.active) { this.pending = false; this.requestFull(); }
    }, Math.max(1, remaining));
  }

  failed(): void { this.pending = false; }

  dispose(): void {
    this.clearTimer(); this.cancel(); this.pending = false; this.active = false; this.identity = '';
    this.revision = -1; this.dirtyRevision = -1; this.attemptedRevision = -1; this.expiredAt = undefined;
  }

  private requestFull(): void {
    if (!this.active || this.pending) return;
    this.pending = true; this.attemptedRevision = this.dirtyRevision; this.snapshot();
  }
  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
