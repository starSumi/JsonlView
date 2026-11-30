import type { StudioSessionProvider } from '@shared/contracts/studio-sessions';

// Default-home discovery is an entry point, not evidence that a local source exists.
// Explicit-root adapters remain available for registered sources and import consent.
export const sessionProviders: readonly { id: StudioSessionProvider; label: string; defaultDiscovery: boolean }[] = [
  { id: 'codex', label: 'Codex', defaultDiscovery: true },
  { id: 'claude', label: 'Claude', defaultDiscovery: true },
  { id: 'pi', label: 'pi', defaultDiscovery: true },
  { id: 'kimi', label: 'Kimi Code', defaultDiscovery: true },
  { id: 'gemini', label: 'Gemini (JSONL/NDJSON · explicit root)', defaultDiscovery: false },
  { id: 'opencode', label: 'OpenCode (JSONL/NDJSON · explicit root)', defaultDiscovery: false },
  { id: 'agentsview', label: 'AgentsView (JSONL/NDJSON · explicit root)', defaultDiscovery: false },
  { id: 'generic', label: 'Generic JSONL', defaultDiscovery: false },
];
export const discoveryProviders = sessionProviders.filter(provider => provider.defaultDiscovery);
export function hasDefaultSessionDiscovery(providerId: StudioSessionProvider): boolean {
  return discoveryProviders.some(provider => provider.id === providerId);
}
