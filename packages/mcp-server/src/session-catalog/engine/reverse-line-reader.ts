import type { ExecutionContext, RecordLocator } from '../application/ports.js';
import { checkSessionContext, SessionDomainError } from '../application/errors.js';

export const SESSION_SCAN_MAX_BYTES = 67_108_864;
export const SESSION_RECORD_MAX_BYTES = 1_048_576;
const BLOCK_BYTES = 65_536;
export interface SessionByteReader {
  read(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
}
export interface ReverseScanState { examinedBytes: number; reachedStart: boolean; budgetExhausted: boolean }
export interface PhysicalSessionLine { readonly bytes: Buffer; readonly locator: RecordLocator }

/** Reverse physical scan bounded by the observed EOF. Delimiters belong to the preceding record. */
export async function* reverseSessionLines(reader: SessionByteReader, beforeByteOffset: number, context: ExecutionContext,
  state: ReverseScanState, maxScanBytes = SESSION_SCAN_MAX_BYTES): AsyncGenerator<PhysicalSessionLine> {
  if (!Number.isSafeInteger(beforeByteOffset) || beforeByteOffset < 0) throw new SessionDomainError('SOURCE_UNAVAILABLE');
  let position = beforeByteOffset; let lineEnd = position; let carry = Buffer.alloc(0); let trailingBoundary = true;
  const block = Buffer.allocUnsafe(BLOCK_BYTES);
  while (position > 0) {
    checkSessionContext(context);
    const length = Math.min(BLOCK_BYTES, position, maxScanBytes - state.examinedBytes);
    if (length <= 0) { state.budgetExhausted = true; return; }
    const start = position - length;
    const { bytesRead } = await reader.read(block, 0, length, start);
    checkSessionContext(context);
    if (bytesRead !== length) throw new SessionDomainError('SOURCE_CHANGED');
    state.examinedBytes += bytesRead;
    let segmentEnd = length;
    for (let index = length - 1; index >= 0; index--) {
      if (block[index] !== 10) continue;
      const byteStart = start + index + 1;
      const segment = block.subarray(index + 1, segmentEnd);
      if (!(trailingBoundary && byteStart === beforeByteOffset && carry.length === 0)) {
        if (lineEnd - byteStart > SESSION_RECORD_MAX_BYTES) throw new SessionDomainError('RECORD_TOO_LARGE');
        yield { bytes: Buffer.concat([segment, carry]), locator: { byteStart: String(byteStart), byteEndExclusive: String(lineEnd), byteSpace: 'physical', ordinal: null } };
      }
      trailingBoundary = false; carry = Buffer.alloc(0); lineEnd = byteStart; segmentEnd = index;
    }
    const segment = block.subarray(0, segmentEnd);
    if (segment.length + carry.length > SESSION_RECORD_MAX_BYTES) throw new SessionDomainError('RECORD_TOO_LARGE');
    carry = Buffer.concat([segment, carry]); position = start;
  }
  checkSessionContext(context);
  state.reachedStart = true;
  if (lineEnd > 0) {
    if (lineEnd > SESSION_RECORD_MAX_BYTES) throw new SessionDomainError('RECORD_TOO_LARGE');
    yield { bytes: carry, locator: { byteStart: '0', byteEndExclusive: String(lineEnd), byteSpace: 'physical', ordinal: '0' } };
  }
}
