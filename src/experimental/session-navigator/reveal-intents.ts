import { randomUUID } from 'node:crypto';
import type { PresentationOnlyIntent, RevealIntent } from './types';
import type { RevealResult } from '@shared/protocol/reveal';

const DEFAULT_MAX_PENDING = 128;
const DEFAULT_TTL_MS = 5_000;

export type PresentationOpenResult = { readonly kind: 'presentation-only'; readonly intentId: string } & (
  | { readonly outcome: 'accepted'; readonly documentId: string; readonly generation: string; readonly epoch?: number }
  | { readonly outcome: 'no-view' | 'timeout' | 'superseded' | 'cancelled' | 'unauthorized' | 'stale' }
);
export type RevealOpenResult = ((RevealResult | { readonly outcome: 'no-view' | 'timeout' | 'superseded' | 'cancelled'; readonly anchorOrdinal: string })
  & { readonly kind: 'session-reveal' }) | PresentationOpenResult;
interface PendingDelivery {
  readonly intentId: string;
  readonly expiresAt: number;
  readonly retired: AbortSignal;
  readonly complete: (result: RevealResult | PresentationOpenResult) => void;
  readonly isAuthorized: () => boolean;
}
export type PendingRevealIntent = ((RevealIntent & { readonly kind: 'session-reveal' }) | PresentationOnlyIntent) & PendingDelivery;
export type PendingSessionRevealIntent = Extract<PendingRevealIntent, { kind: 'session-reveal' }>;
export type PendingPresentationIntent = Extract<PendingRevealIntent, { kind: 'presentation-only' }>;
export interface RevealTicket {
  readonly result: Promise<RevealOpenResult>;
  readonly taken: boolean;
  readonly clear: () => void;
}
interface Entry { intent: PendingRevealIntent; taken: boolean; timer: ReturnType<typeof setTimeout>;
  lifetime: AbortController; hasGrant: () => boolean; resolve: (result: RevealOpenResult) => void }

export interface RevealIntentRegistryOptions {
  readonly maxPending?: number;
  readonly ttlMs?: number;
  readonly now?: () => number;
}

/** Host-local handoff; no URI or source bytes cross the Webview boundary. */
export class RevealIntentRegistry {
  readonly #pending = new Map<string, Entry>();
  readonly #listeners = new Set<(uri: string) => void>();
  readonly #maxPending: number;
  readonly #ttlMs: number;
  readonly #now: () => number;

  public constructor(options: RevealIntentRegistryOptions = {}) {
    this.#maxPending = Math.max(1, Math.floor(options.maxPending ?? DEFAULT_MAX_PENDING));
    this.#ttlMs = Math.max(1, options.ttlMs ?? DEFAULT_TTL_MS);
    this.#now = options.now ?? Date.now;
  }

  public set(uri: string, intent: RevealIntent | PresentationOnlyIntent, isAuthorized: () => boolean = () => true): RevealTicket {
    const now = this.#now();
    this.#pruneExpired(now);
    this.finish(uri, 'superseded');
    while (this.#pending.size >= this.#maxPending) {
      const oldest = this.#pending.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.finish(oldest, 'superseded');
    }
    let resolve!: (result: RevealOpenResult) => void;
    const result = new Promise<RevealOpenResult>((settle) => { resolve = settle; });
    const hasGrant = (): boolean => { try { return isAuthorized(); } catch { return false; } };
    const expiresAt = now + this.#ttlMs;
    const lifetime = new AbortController();
    const delivery: PendingDelivery = { intentId: randomUUID(), expiresAt, retired: lifetime.signal,
      isAuthorized: () => this.#pending.get(uri) === entry && entry.taken && this.#now() < expiresAt && hasGrant(), complete: (receipt) => {
      if (this.#pending.get(uri) !== entry) return;
      if (!entry.taken) return;
      if (this.#now() >= expiresAt) { this.finish(uri, 'timeout'); return; }
      if (entry.intent.kind === 'presentation-only') {
        if (!('kind' in receipt) || receipt.kind !== 'presentation-only' || receipt.intentId !== entry.intent.intentId) return;
      } else if ('kind' in receipt) return;
      this.#pending.delete(uri); clearTimeout(entry.timer);
      if ('kind' in receipt) resolve(receipt.outcome === 'accepted' && !hasGrant() ? { ...receipt, outcome: 'unauthorized' } : receipt);
      else resolve({ ...receipt, kind: 'session-reveal', ...(receipt.outcome === 'shown' && !hasGrant() ? { outcome: 'unauthorized' } : {}) });
      lifetime.abort();
    } };
    const bound: PendingRevealIntent = 'kind' in intent && intent.kind === 'presentation-only'
      ? { ...intent, ...delivery } : { ...intent as RevealIntent, kind: 'session-reveal', ...delivery };
    const entry: Entry = { intent: bound, taken: false, lifetime, hasGrant, resolve,
    timer: setTimeout(() => this.finish(uri, entry.taken ? 'timeout' : 'no-view'), this.#ttlMs) };
    this.#pending.set(uri, entry);
    for (const listener of this.#listeners) {
      try { listener(uri); } catch { /* One observer cannot break delivery or its watchdog. */ }
    }
    return { result, get taken() { return entry.taken; }, clear: () => {
      if (this.#pending.get(uri) === entry) this.finish(uri, 'no-view');
    } };
  }

  public take(uri: string): PendingRevealIntent | undefined {
    const now = this.#now();
    this.#pruneExpired(now);
    const entry = this.#pending.get(uri);
    if (entry === undefined || entry.taken) return undefined;
    entry.taken = true;
    return entry.intent;
  }

  public clear(uri: string): void { this.finish(uri, 'no-view'); }

  public clearAll(): void { for (const uri of this.#pending.keys()) this.finish(uri, 'cancelled'); }

  public retireUnauthorized(outcome: 'superseded' | 'cancelled'): void {
    for (const [uri, entry] of this.#pending) if (!entry.hasGrant()) this.finish(uri, outcome);
  }
  public onQueued(listener: (uri: string) => void): { dispose(): void } {
    this.#listeners.add(listener); return { dispose: () => { this.#listeners.delete(listener); } };
  }
  private finish(uri: string, outcome: 'no-view' | 'timeout' | 'superseded' | 'cancelled'): void {
    const entry = this.#pending.get(uri);
    if (entry === undefined) return;
    this.#pending.delete(uri); clearTimeout(entry.timer);
    entry.resolve(entry.intent.kind === 'presentation-only'
      ? { kind: 'presentation-only', intentId: entry.intent.intentId, outcome }
      : { kind: 'session-reveal', outcome, anchorOrdinal: entry.intent.anchorOrdinal });
    entry.lifetime.abort();
  }

  #pruneExpired(now: number): void {
    for (const [uri, entry] of this.#pending) {
      if (entry.intent.expiresAt <= now) this.finish(uri, 'no-view');
    }
  }
}
