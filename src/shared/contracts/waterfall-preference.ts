/** One global presentation choice, independent of document, reader and source grants. */
export interface WaterfallViewPreferenceV1 { readonly version: 1; readonly expanded: boolean }
export interface WaterfallPreferenceSnapshot {
  readonly preference: WaterfallViewPreferenceV1;
  /** Host-session write ordering only; not durable document identity. */
  readonly revision: number;
  readonly persistence: 'default' | 'saved' | 'failed';
}
export const DEFAULT_WATERFALL_PREFERENCE: WaterfallPreferenceSnapshot = Object.freeze({
  preference: Object.freeze({ version: 1, expanded: false }), revision: 0, persistence: 'default',
});
export function isWaterfallViewPreference(value: unknown): value is WaterfallViewPreferenceV1 {
  return closed(value, ['version', 'expanded']) && value.version === 1 && typeof value.expanded === 'boolean';
}
export function isWaterfallPreferenceSnapshot(value: unknown): value is WaterfallPreferenceSnapshot {
  return closed(value, ['preference', 'revision', 'persistence']) && isWaterfallViewPreference(value.preference)
    && typeof value.revision === 'number' && Number.isSafeInteger(value.revision) && value.revision >= 0
    && (value.persistence === 'default' || value.persistence === 'saved' || value.persistence === 'failed');
}
export function readWaterfallPreferenceBootstrap(value: string | undefined): WaterfallPreferenceSnapshot {
  if (value === undefined || value.length > 256) return DEFAULT_WATERFALL_PREFERENCE;
  try { const parsed: unknown = JSON.parse(value); return isWaterfallPreferenceSnapshot(parsed) ? parsed : DEFAULT_WATERFALL_PREFERENCE; }
  catch { return DEFAULT_WATERFALL_PREFERENCE; }
}
function closed(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Reflect.ownKeys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}
