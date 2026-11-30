export type EngineErrorCode =
  | 'ABORTED'
  | 'DISPOSED'
  | 'INVALID_ARGUMENT'
  | 'INVALID_RECORD_REF'
  | 'NOT_A_FILE'
  | 'SOURCE_TOO_LARGE'
  | 'QUEUE_FULL'
  | 'READ_BUDGET_EXCEEDED'
  | 'SOURCE_CHANGED'
  | 'STALE_GENERATION'
  | 'UNEXPECTED_EOF';

export class JsonlEngineError extends Error {
  readonly code: EngineErrorCode;
  readonly sourceUpdating: boolean;

  constructor(code: EngineErrorCode, message: string, options?: ErrorOptions & { sourceUpdating?: boolean }) {
    super(message, options);
    this.name = 'JsonlEngineError';
    this.code = code;
    this.sourceUpdating = options?.sourceUpdating === true;
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof JsonlEngineError && error.code === 'ABORTED';
}
