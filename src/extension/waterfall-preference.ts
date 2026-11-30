import type * as vscode from 'vscode';
import { DEFAULT_WATERFALL_PREFERENCE, isWaterfallViewPreference } from '@shared/contracts/waterfall-preference';
import type { WaterfallPreferenceSnapshot, WaterfallViewPreferenceV1 } from '@shared/contracts/waterfall-preference';

export interface WaterfallPreferencePort {
  read(): WaterfallPreferenceSnapshot;
  set(preference: WaterfallViewPreferenceV1): Promise<WaterfallPreferenceSnapshot>;
  subscribe(listener: (snapshot: WaterfallPreferenceSnapshot) => void): () => void;
}
export const WATERFALL_PREFERENCE_KEY = 'jsonlView.pageWaterfall.v1';

/** One Extension globalState owner. Bootstrap and broadcasts never write storage. */
export class WaterfallPreferenceOwner implements WaterfallPreferencePort {
  private snapshot: WaterfallPreferenceSnapshot;
  private revision = 0;
  private pending = 0;
  private tail: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<(snapshot: WaterfallPreferenceSnapshot) => void>();
  private readonly storage: Pick<vscode.Memento, 'get' | 'update'>;
  constructor(storage: Pick<vscode.Memento, 'get' | 'update'>) {
    this.storage = storage;
    let saved: unknown;
    try { saved = storage.get<unknown>(WATERFALL_PREFERENCE_KEY); } catch { /* Missing storage uses the safe first-use default. */ }
    this.snapshot = isWaterfallViewPreference(saved)
      ? { preference: { ...saved }, revision: 0, persistence: 'saved' } : DEFAULT_WATERFALL_PREFERENCE;
  }
  read(): WaterfallPreferenceSnapshot { return this.snapshot; }
  subscribe(listener: (snapshot: WaterfallPreferenceSnapshot) => void): () => void {
    this.listeners.add(listener); return () => { this.listeners.delete(listener); };
  }
  set(preference: WaterfallViewPreferenceV1): Promise<WaterfallPreferenceSnapshot> {
    if (!isWaterfallViewPreference(preference)) return Promise.reject(new RangeError('Invalid waterfall preference'));
    if (this.pending >= 64 || this.revision >= Number.MAX_SAFE_INTEGER) {
      return Promise.resolve({ preference: { ...preference }, revision: this.revision, persistence: 'failed' });
    }
    const revision = ++this.revision;
    const choice = { ...preference };
    this.pending += 1;
    const operation = this.tail.then(async (): Promise<WaterfallPreferenceSnapshot> => {
      try {
        await this.storage.update(WATERFALL_PREFERENCE_KEY, choice);
        const saved: WaterfallPreferenceSnapshot = { preference: choice, revision, persistence: 'saved' };
        this.snapshot = saved;
        // An older completion cannot broadcast over a newer explicit queued choice.
        if (revision === this.revision) this.publish(saved);
        return saved;
      } catch {
        // The newest failed choice must release an earlier successful write to other panels.
        if (revision === this.revision) this.publish(this.snapshot);
        return { preference: choice, revision, persistence: 'failed' };
      }
      finally { this.pending -= 1; }
    });
    this.tail = operation.then(() => {}, () => {});
    return operation;
  }
  private publish(snapshot: WaterfallPreferenceSnapshot): void {
    for (const listener of this.listeners) {
      try { listener(snapshot); } catch { /* A closed panel cannot affect persistence or other panels. */ }
    }
  }
  dispose(): void { this.listeners.clear(); }
}

const owners = new WeakMap<object, WaterfallPreferenceOwner>();
/** Native and Studio compose the same owner from the same extension context. */
export function getWaterfallPreferenceOwner(context: Pick<vscode.ExtensionContext, 'globalState' | 'subscriptions'>): WaterfallPreferenceOwner {
  let owner = owners.get(context);
  if (owner === undefined) {
    owner = new WaterfallPreferenceOwner(context.globalState);
    owners.set(context, owner);
    context.subscriptions.push(owner);
  }
  return owner;
}
