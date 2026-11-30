export interface ScannerCapabilityV1 {
  version: 1;
  backend: 'node' | 'native';
}

export function isScannerCapabilityV1(value: unknown): value is ScannerCapabilityV1 {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 2 || !keys.includes('version') || !keys.includes('backend')) return false;
  const capability = value as Record<string, unknown>;
  return capability.version === 1 && (capability.backend === 'node' || capability.backend === 'native');
}
