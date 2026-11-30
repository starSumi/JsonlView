/** Presentation intent for this native editor only; never source authority or a physical reveal. */
export interface NativeDocumentActivation {
  readonly version: 1;
  readonly viewId: string;
  readonly revision: number;
}

export function isNativeDocumentActivation(value: unknown): value is NativeDocumentActivation {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return Object.keys(candidate).length === 3 && candidate.version === 1
    && typeof candidate.viewId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(candidate.viewId)
    && typeof candidate.revision === 'number' && Number.isSafeInteger(candidate.revision) && candidate.revision > 0;
}
