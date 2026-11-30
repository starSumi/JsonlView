import type { ExecutionContext, OpenedSessionSource, ReadCursorPosition, SessionTurn, ThreadReadPage } from '../application/ports.js';
import { SessionDomainError } from '../application/errors.js';
import { reverseSessionLines, type ReverseScanState, type SessionByteReader } from './reverse-line-reader.js';
import { makeSessionTurn, projectCodexSessionLine, type ProjectedSessionLine } from './turn-projector.js';

export async function readCodexSessionTurns(reader: SessionByteReader, source: OpenedSessionSource,
  options: { readonly turnLimit: number; readonly maxOutputCharsPerItem: number; readonly includeToolOutput: boolean; readonly nextPosition?: ReadCursorPosition },
  context: ExecutionContext): Promise<ThreadReadPage> {
  const observedEnd = Number(source.snapshot.observedSizeBytes);
  const before = options.nextPosition ? Number(options.nextPosition.beforeByteOffset) : observedEnd;
  if (!Number.isSafeInteger(before) || before < 0 || before > observedEnd) throw new SessionDomainError('STALE_CURSOR');
  const state: ReverseScanState = { examinedBytes: 0, reachedStart: false, budgetExhausted: false };
  const turns: SessionTurn[] = []; let pending: ProjectedSessionLine[] = [];
  let pendingBytes = 0; let nextPosition: ReadCursorPosition | null = null;
  let truncatedBy: ThreadReadPage['truncatedBy'] = 'source-end';
  function addTurn(confidence: SessionTurn['boundaryConfidence']): void {
    if (!pending.length) return;
    turns.unshift(makeSessionTurn(pending, confidence)); pending = []; pendingBytes = 0;
  }
  for await (const physical of reverseSessionLines(reader, before, context, state)) {
    const projected = projectCodexSessionLine(physical, options.maxOutputCharsPerItem, options.includeToolOutput);
    // A terminal encountered before a start belongs to an older turn, never to an open tail.
    if ((projected.boundary === 'complete' || projected.boundary === 'failed' || projected.boundary === 'fallback-start')
      && pending.some((line) => line.boundary === 'fallback-start')) {
      const boundaryIndex = pending.findIndex((line) => line.boundary === 'fallback-start');
      const older = pending.slice(boundaryIndex + 1);
      pending = pending.slice(0, boundaryIndex + 1);
      addTurn('provider-fallback');
      if (turns.length >= options.turnLimit) {
        const oldest = turns[0]?.records[0];
        if (oldest) nextPosition = { beforeByteOffset: oldest.locator.byteStart, lastIncludedTurnOrdinal: null };
        truncatedBy = 'turn-limit'; break;
      }
      pending = older; pendingBytes = Buffer.byteLength(JSON.stringify(older));
    }
    pending.push(projected); pendingBytes += Buffer.byteLength(JSON.stringify(projected));
    if (pending.length > 512 || pendingBytes > 524_288) {
      if (!turns.length) throw new SessionDomainError('RECORD_TOO_LARGE');
      const oldest = turns[0]?.records[0];
      if (!oldest) throw new SessionDomainError('RECORD_TOO_LARGE');
      nextPosition = { beforeByteOffset: oldest.locator.byteStart, lastIncludedTurnOrdinal: null };
      pending = []; pendingBytes = 0; truncatedBy = 'output-budget'; break;
    }
    if (projected.boundary === 'start') {
      addTurn('explicit');
      if (turns.length >= options.turnLimit) { nextPosition = Number(physical.locator.byteStart) > 0 ? { beforeByteOffset: physical.locator.byteStart, lastIncludedTurnOrdinal: null } : null; truncatedBy = nextPosition ? 'turn-limit' : 'source-end'; break; }
    }
  }
  if (state.budgetExhausted) {
    truncatedBy = 'scan-budget';
    // Discard unbounded prefix; continuation starts before the oldest whole returned turn.
    const oldest = turns[0]?.records[0];
    if (oldest) nextPosition = { beforeByteOffset: oldest.locator.byteStart, lastIncludedTurnOrdinal: null };
    if (!turns.length) throw new SessionDomainError('BUDGET_EXCEEDED');
  } else if (state.reachedStart && pending.length) {
    // No explicit marker: versioned fallback only on public user event boundaries.
    addTurn(pending.some((line) => line.boundary === 'fallback-start') ? 'provider-fallback' : 'unknown');
  }
  return { snapshot: source.snapshot, turns, nextPosition, truncatedBy, examinedBytes: String(state.examinedBytes) };
}
