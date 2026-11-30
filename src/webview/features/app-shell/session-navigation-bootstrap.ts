import { isStudioNavigationBootstrap, type StudioNavigationBootstrap } from '@shared/contracts/studio-sessions';
import type { PersistedWorkspaceState } from '../../state';

/** A static HTML seed may survive another hide/show. Only this target context may consume it once. */
export function initialSessionNavigation(saved: PersistedWorkspaceState | undefined,
  dataset: DOMStringMap, now = Date.now()): StudioNavigationBootstrap | undefined {
  const encoded = dataset.sessionNavigation;
  if (encoded === undefined || encoded.length > 4_096) return undefined;
  let value: unknown;
  try { value = JSON.parse(encoded); } catch { return undefined; }
  if (!isStudioNavigationBootstrap(value) || value.expiresAt <= now
    || value.intentId === saved?.studioConsumedNavigationId
    || value.documentId !== dataset.documentId || value.generation !== dataset.generation
    || (value.epoch === undefined ? dataset.epoch !== undefined : String(value.epoch) !== dataset.epoch)) return undefined;
  return value;
}
