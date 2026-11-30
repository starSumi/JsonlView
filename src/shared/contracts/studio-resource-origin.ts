/** Locators for a later authorized resource read, never rows, grants or document state. */
export interface StudioResourceAnchor { readonly id: string; readonly offset: number }
export type StudioResourceOrigin =
  | { readonly route: 'collections'; readonly collectionId: string; readonly entryId: string;
      readonly metadataRevision: string; readonly cursors: readonly (string | null)[]; readonly anchor?: StudioResourceAnchor }
  | { readonly route: 'previews'; readonly previewId: string; readonly anchor?: StudioResourceAnchor };
export interface StudioResourceOpenPresentation { readonly leftPaneWidth: number; readonly origin: StudioResourceOrigin }
export interface StudioResourceNavigationPresentation extends StudioResourceOpenPresentation { readonly section: 'document' }
/** HTML display seed only. The live ticket must confirm every locator. */
export interface StudioResourceNavigationBootstrap {
  readonly intentId: string; readonly expiresAt: number; readonly documentId: string;
  readonly generation: string; readonly epoch?: number;
  readonly presentation: { readonly section: 'document'; readonly leftPaneWidth: number };
  readonly resourcePending: true;
}
export interface StudioPresentationAck { readonly intentId: string }
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean =>
  required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const text = (value: unknown, max = 256): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
const width = (value: unknown): boolean => typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 16_384;
const uuid = (value: unknown): boolean => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value);
export function isStudioResourceOrigin(value: unknown): value is StudioResourceOrigin {
  if (!object(value)) return false;
  if (Object.hasOwn(value, 'anchor')) {
    const anchor = value.anchor;
    if (!object(anchor) || !exact(anchor, ['id', 'offset']) || !text(anchor.id)
      || typeof anchor.offset !== 'number' || !Number.isFinite(anchor.offset) || Math.abs(anchor.offset) > 16_384) return false;
  }
  if (value.route === 'previews') return exact(value, ['route', 'previewId'], ['anchor']) && uuid(value.previewId);
  return value.route === 'collections' && exact(value, ['route', 'collectionId', 'entryId', 'metadataRevision', 'cursors'], ['anchor'])
    && text(value.collectionId) && text(value.entryId) && text(value.metadataRevision, 64)
    && Array.isArray(value.cursors) && value.cursors.length >= 1 && value.cursors.length <= 8
    && value.cursors[0] === null && value.cursors.slice(1).every(cursor => text(cursor, 2_048));
}
export function isStudioResourceOpenPresentation(value: unknown): value is StudioResourceOpenPresentation {
  return object(value) && exact(value, ['leftPaneWidth', 'origin']) && width(value.leftPaneWidth) && isStudioResourceOrigin(value.origin);
}
export function isStudioResourceNavigationPresentation(value: unknown): value is StudioResourceNavigationPresentation {
  return object(value) && exact(value, ['section', 'leftPaneWidth', 'origin']) && value.section === 'document'
    && width(value.leftPaneWidth) && isStudioResourceOrigin(value.origin);
}
export function isStudioResourceNavigationBootstrap(value: unknown): value is StudioResourceNavigationBootstrap {
  return object(value) && exact(value, ['intentId', 'expiresAt', 'documentId', 'generation', 'presentation', 'resourcePending'], ['epoch'])
    && text(value.intentId, 128) && text(value.documentId) && text(value.generation)
    && typeof value.expiresAt === 'number' && Number.isSafeInteger(value.expiresAt) && value.expiresAt > 0
    && (!Object.hasOwn(value, 'epoch') || (typeof value.epoch === 'number' && Number.isSafeInteger(value.epoch) && value.epoch >= 0))
    && value.resourcePending === true && object(value.presentation) && exact(value.presentation, ['section', 'leftPaneWidth'])
    && value.presentation.section === 'document' && width(value.presentation.leftPaneWidth);
}
export function isStudioPresentationAck(value: unknown): value is StudioPresentationAck {
  return object(value) && exact(value, ['intentId']) && text(value.intentId, 128);
}
