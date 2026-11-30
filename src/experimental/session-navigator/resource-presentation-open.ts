import type { StudioResourceOpenPresentation } from '@shared/contracts/studio-sessions';
import type { RevealIntentRegistry } from './reveal-intents';

/** Called by the existing URI owner immediately before its native Open. Does not perform that Open. */
export function prepareResourcePresentation(registry: RevealIntentRegistry, targetUri: string,
  presentation: StudioResourceOpenPresentation | undefined, isAuthorized: () => boolean): ((opened: boolean) => void) | undefined {
  if (presentation === undefined) return undefined;
  const ticket = registry.set(targetUri, { kind: 'presentation-only', presentation: { section: 'document', ...presentation } }, isAuthorized);
  return opened => { if (!opened || !ticket.taken) ticket.clear(); };
}
