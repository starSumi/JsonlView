import { JsonlEngineError } from './errors';
import type { JsonlEngineQueueOperation } from './jsonl-engine-types';

interface SerialExecutorTask {
  name: JsonlEngineQueueOperation;
  operation: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  blockedBy: JsonlEngineQueueOperation;
  enqueuedAt: number | undefined;
  onTiming: ((queueWaitMs: number, engineExecMs: number, blockedBy: JsonlEngineQueueOperation) => void) | undefined;
}

export type QueuePriority = 'interactive' | 'background';

export class SerialExecutor {
  private pending = 0;
  private activeOperation: JsonlEngineQueueOperation | undefined;
  private readonly interactiveQueue: SerialExecutorTask[] = [];
  private readonly backgroundQueue: SerialExecutorTask[] = [];
  private readonly idleWaiters: Array<() => void> = [];
  private readonly maximumPending: number;

  constructor(maximumPending: number) {
    this.maximumPending = maximumPending;
  }

  run<T>(
    name: JsonlEngineQueueOperation,
    operation: () => Promise<T>,
    onTiming?: (queueWaitMs: number, engineExecMs: number, blockedBy: JsonlEngineQueueOperation) => void,
    priority: QueuePriority = name === 'index_more' ? 'background' : 'interactive',
  ): Promise<T> {
    if (this.pending >= this.maximumPending) {
      return Promise.reject(new JsonlEngineError(
        'QUEUE_FULL',
        `The JSONL engine already has ${String(this.pending)} pending operations.`,
      ));
    }
    const isBackground = priority === 'background';
    const blockedBy = isBackground
      ? this.backgroundQueue.at(-1)?.name
        ?? this.interactiveQueue.at(-1)?.name
        ?? this.activeOperation
        ?? 'none'
      : this.interactiveQueue.at(-1)?.name ?? this.activeOperation ?? 'none';
    const enqueuedAt = onTiming === undefined ? undefined : performance.now();
    this.pending += 1;

    return new Promise<T>((resolve, reject) => {
      const task: SerialExecutorTask = {
        name,
        operation,
        resolve: (value) => resolve(value as T),
        reject,
        blockedBy,
        enqueuedAt,
        onTiming,
      };
      (isBackground ? this.backgroundQueue : this.interactiveQueue).push(task);
      this.dispatch();
    });
  }

  idle(): Promise<void> {
    if (this.pending === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private dispatch(): void {
    if (this.activeOperation !== undefined) return;
    const task = this.interactiveQueue.shift() ?? this.backgroundQueue.shift();
    if (task === undefined) return;

    this.activeOperation = task.name;
    const startedAt = task.onTiming === undefined ? undefined : performance.now();
    const queueWaitMs = task.enqueuedAt === undefined || startedAt === undefined
      ? undefined
      : startedAt - task.enqueuedAt;
    let result: Promise<unknown>;
    try {
      result = task.operation();
    } catch (error) {
      result = Promise.reject(error);
    }
    void result.then(
      (value) => this.complete(task, startedAt, queueWaitMs, () => task.resolve(value)),
      (error: unknown) => this.complete(task, startedAt, queueWaitMs, () => task.reject(error)),
    );
  }

  private complete(
    task: SerialExecutorTask,
    startedAt: number | undefined,
    queueWaitMs: number | undefined,
    settle: () => void,
  ): void {
    this.activeOperation = undefined;
    try {
      if (queueWaitMs !== undefined && startedAt !== undefined) {
        try {
          const engineExecMs = performance.now() - startedAt;
          task.onTiming?.(queueWaitMs, engineExecMs, task.blockedBy);
        } catch {
          // A diagnostic callback must never change the operation result.
        }
      }
    } finally {
      settle();
      this.pending -= 1;
      if (this.pending === 0) {
        for (const resolve of this.idleWaiters.splice(0)) resolve();
      }
      this.dispatch();
    }
  }
}
