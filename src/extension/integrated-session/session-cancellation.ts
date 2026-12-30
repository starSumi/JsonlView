export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted === true) {
    throw new Error('Operation cancelled.');
  }
}

export function linkAbort(source: AbortSignal, target: AbortController): () => void {
  const abort = (): void => target.abort();
  if (source.aborted) {
    target.abort();
    return () => undefined;
  }
  source.addEventListener('abort', abort, { once: true });
  return () => source.removeEventListener('abort', abort);
}

export function waitForOperation<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('Operation cancelled.'));
  return new Promise<T>((resolveOperation, rejectOperation) => {
    const onAbort = (): void => rejectOperation(new Error('Operation cancelled.'));
    signal.addEventListener('abort', onAbort, { once: true });
    void operation.then(resolveOperation, rejectOperation).finally(() => {
      signal.removeEventListener('abort', onAbort);
    });
  });
}
