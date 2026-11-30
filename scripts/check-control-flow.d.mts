export type ControlFlowRule = 'MAX_IF_DEPTH' | 'NO_NESTED_TERNARY' | 'NO_EMPTY_CATCH' | 'NO_DIRECT_MESSAGE_MATCH';

export interface ControlFlowViolation {
  file: string;
  line: number;
  rule: ControlFlowRule;
}

export function findControlFlowViolations(file: string, text: string): ControlFlowViolation[];
export function checkControlFlow(
  root: string,
  targets: Readonly<Record<string, readonly ControlFlowRule[]>>,
): Promise<ControlFlowViolation[]>;
