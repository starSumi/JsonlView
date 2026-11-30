import type { DomainErrorCode, ExecutionContext } from './ports.js';

export class SessionDomainError extends Error {
  public readonly code: DomainErrorCode;
  public constructor(code: DomainErrorCode) { super(code); this.name = 'SessionDomainError'; this.code = code; }
}
export function checkSessionContext(context: ExecutionContext): void {
  if (context.signal.aborted) throw new SessionDomainError('CANCELLED');
  if (context.nowMonoMs() >= context.deadlineMonoMs) throw new SessionDomainError('BUDGET_EXCEEDED');
}
