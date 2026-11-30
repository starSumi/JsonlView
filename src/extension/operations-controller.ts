import { isOperationsConfigurationSnapshot, type OperationsConfigurationReply, type OperationsConfigurationSnapshot } from '@shared/contracts/operations';

export type OperationsConfigurationReadResult =
  | { readonly kind: 'reply'; readonly payload: OperationsConfigurationReply }
  | { readonly kind: 'error'; readonly code: 'OPERATIONS_UNAVAILABLE' | 'OPERATIONS_INVALID_RESPONSE' | 'OPERATIONS_READ_FAILED' }
  | { readonly kind: 'suppressed' };

export interface OperationsConfigurationReadOptions {
  readonly read?: ((signal: AbortSignal, isCurrent: () => boolean) =>
    OperationsConfigurationSnapshot | Promise<OperationsConfigurationSnapshot>) | undefined;
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
}

/** Registry, identity and guarded delivery stay with the existing document owner. */
export async function readCurrentOperationsConfiguration({ read, signal, isCurrent }: OperationsConfigurationReadOptions): Promise<OperationsConfigurationReadResult> {
  const current = (): boolean => !signal.aborted && isCurrent();
  if (!current()) return { kind: 'suppressed' };
  if (read === undefined) return { kind: 'error', code: 'OPERATIONS_UNAVAILABLE' };
  try {
    const snapshot = await read(signal, current);
    if (!current()) return { kind: 'suppressed' };
    return isOperationsConfigurationSnapshot(snapshot)
      ? { kind: 'reply', payload: { version: 1, snapshot } }
      : { kind: 'error', code: 'OPERATIONS_INVALID_RESPONSE' };
  } catch {
    return current() ? { kind: 'error', code: 'OPERATIONS_READ_FAILED' } : { kind: 'suppressed' };
  }
}
