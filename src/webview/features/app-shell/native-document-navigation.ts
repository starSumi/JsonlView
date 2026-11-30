import { isNativeDocumentActivation, type NativeDocumentActivation } from '@shared/contracts/native-document-navigation';

/** An old HTML seed can survive reconstruction; compare only this view's monotonic intent. */
export function nativeDocumentActivationSeed(dataset?: Readonly<Record<string, string | undefined>>): NativeDocumentActivation | undefined {
  const encoded = dataset?.nativeDocumentActivation;
  if (encoded === undefined || encoded.length > 256) return undefined;
  try { const value: unknown = JSON.parse(encoded); return isNativeDocumentActivation(value) ? value : undefined; }
  catch { return undefined; }
}

export function newerNativeDocumentActivation(candidate: NativeDocumentActivation,
  consumed: NativeDocumentActivation | undefined): boolean {
  return consumed?.viewId !== candidate.viewId || consumed.revision < candidate.revision;
}
