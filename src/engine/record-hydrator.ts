import type { FileHandle } from 'node:fs/promises';
import type { ParseState, ProblemRef, RecordRef } from '@shared/types';
import { JsonlEngineError } from './errors';
import type { ForwardPageReadWindow } from './forward-page-read-window';
import { withTrace, type QueryTimingContext } from './query-timing';
import { truncateCharacters } from './record-preview';
import type { InternalRecordRef } from './segment-index';
import { readFileHandle, type ReadWaitObserver } from './snapshot-fingerprint';

export interface HydratedRecord {
  internal: InternalRecordRef;
  ref: RecordRef;
  state: ParseState;
  rawPreview: string;
  rawComplete: boolean;
  value?: unknown;
  problems: ProblemRef[];
}

interface RecordHydratorOptions {
  readonly readChunkBytes: number;
  readonly maxRecordBytes: number;
  readonly fullRecordMaxBytes: number;
  readonly previewBytes: number;
  readonly rowPreviewCharacters: number;
}

type ObserveHydration = (internal: InternalRecordRef, state: 'valid' | 'problem', value?: unknown) => void;

/** Reads one framed record using the caller's guard and reports its parsed state. */
export class RecordHydrator {
  private readonly handle: FileHandle;
  private readonly options: RecordHydratorOptions;
  private readonly toPublic: (internal: InternalRecordRef) => RecordRef;
  private readonly observe: ObserveHydration;

  constructor(
    handle: FileHandle,
    options: RecordHydratorOptions,
    toPublic: (internal: InternalRecordRef) => RecordRef,
    observe: ObserveHydration,
  ) {
    this.handle = handle;
    this.options = options;
    this.toPublic = toPublic;
    this.observe = observe;
  }

  async hydrate(
    internal: InternalRecordRef,
    guard: () => void,
    full = false,
    readWindow?: ForwardPageReadWindow,
    timing?: QueryTimingContext,
    onReadWait?: ReadWaitObserver,
  ): Promise<HydratedRecord> {
    guard();
    const hydrationLimit = full ? this.options.fullRecordMaxBytes : this.options.maxRecordBytes;
    if (internal.contentByteLength > BigInt(hydrationLimit)) {
      internal.parseState = 'oversized';
      const previewLength = Number(internal.contentByteLength < BigInt(this.options.previewBytes)
        ? internal.contentByteLength
        : BigInt(this.options.previewBytes));
      const previewBytes = await this.readExactly(internal.byteStart, previewLength, guard, undefined, previewLength, onReadWait);
      const rawPreview = decodePreview(stripInitialBom(previewBytes, internal.ordinal));
      const ref = this.toPublic(internal);
      const problems: ProblemRef[] = [{
        code: 'OVERSIZED_RECORD',
        message: full
          ? `Record is ${internal.contentByteLength.toString()} bytes; explicit detail hydration is capped at ${String(hydrationLimit)} bytes.`
          : `Record is ${internal.contentByteLength.toString()} bytes; automatic hydration is capped at ${String(hydrationLimit)} bytes.`,
        severity: 'warning',
        ref,
      }];
      if (hasInitialBom(previewBytes, internal.ordinal)) {
        problems.push(nonStandardBomProblem(ref));
      }
      this.observe(internal, 'problem');
      return { internal, ref, state: 'oversized', rawPreview, rawComplete: false, problems };
    }

    const length = Number(internal.contentByteLength);
    const bytes = await this.readExactly(
      internal.byteStart,
      length,
      guard,
      readWindow,
      length + internal.delimiterByteLength,
      onReadWait,
    );
    const hasBom = hasInitialBom(bytes, internal.ordinal);
    const content = stripInitialBom(bytes, internal.ordinal);
    let text: string;
    try {
      text = withTrace(timing, 'parseMs', () => new TextDecoder('utf-8', { fatal: true }).decode(content));
    } catch (error) {
      internal.parseState = 'encoding_error';
      const ref = this.toPublic(internal);
      const problems: ProblemRef[] = [{
        code: 'INVALID_UTF8',
        message: 'Record is not valid UTF-8.',
        severity: 'error',
        ref,
      }];
      this.observe(internal, 'problem');
      return {
        internal,
        ref,
        state: 'encoding_error',
        rawPreview: decodePreview(content),
        rawComplete: true,
        problems,
      };
    }

    if (text.trim().length === 0) {
      internal.parseState = 'blank';
      const ref = this.toPublic(internal);
      const problems: ProblemRef[] = [{
        code: 'BLANK_RECORD',
        message: 'Physical JSONL record is blank.',
        severity: 'warning',
        ref,
      }];
      this.observe(internal, 'problem');
      return { internal, ref, state: 'blank', rawPreview: text, rawComplete: true, problems };
    }

    let value: unknown;
    try {
      value = withTrace(timing, 'parseMs', () => JSON.parse(text) as unknown);
    } catch (error) {
      internal.parseState = 'invalid_json';
      const ref = this.toPublic(internal);
      const details = error instanceof Error ? error.message : 'JSON parsing failed.';
      const problems: ProblemRef[] = [{
        code: 'INVALID_JSON',
        message: truncateCharacters(details, this.options.rowPreviewCharacters),
        severity: 'error',
        ref,
      }];
      this.observe(internal, 'problem');
      return {
        internal,
        ref,
        state: 'invalid_json',
        rawPreview: text,
        rawComplete: true,
        problems,
      };
    }

    internal.parseState = 'valid';
    const ref = this.toPublic(internal);
    this.observe(internal, 'valid', value);
    return {
      internal,
      ref,
      state: 'valid',
      rawPreview: text,
      rawComplete: true,
      value,
      problems: hasBom ? [nonStandardBomProblem(ref)] : [],
    };
  }

  async readExactly(
    start: bigint,
    length: number,
    guard: () => void,
    readWindow?: ForwardPageReadWindow,
    recordSpan = length,
    onReadWait?: ReadWaitObserver,
  ): Promise<Buffer> {
    if (length === 0) return Buffer.alloc(0);
    const cached = await readWindow?.read(start, length, recordSpan, guard, onReadWait);
    if (cached !== undefined) return cached;
    const result = Buffer.allocUnsafe(length);
    let offset = 0;
    while (offset < length) {
      guard();
      const readLength = Math.min(this.options.readChunkBytes, length - offset);
      const bytesRead = await readFileHandle(
        this.handle,
        result,
        offset,
        readLength,
        start + BigInt(offset),
        onReadWait,
      );
      guard();
      if (bytesRead <= 0) {
        throw new JsonlEngineError('UNEXPECTED_EOF', 'The JSONL record ended before its indexed byte boundary.');
      }
      offset += bytesRead;
    }
    return result;
  }
}

function hasInitialBom(buffer: Buffer, ordinal: bigint): boolean {
  return ordinal === 0n
    && buffer.length >= 3
    && buffer[0] === 0xef
    && buffer[1] === 0xbb
    && buffer[2] === 0xbf;
}

function stripInitialBom(buffer: Buffer, ordinal: bigint): Buffer {
  return hasInitialBom(buffer, ordinal)
    ? buffer.subarray(3)
    : buffer;
}

function nonStandardBomProblem(ref: RecordRef): ProblemRef {
  return {
    code: 'NON_STANDARD_BOM',
    message: 'A UTF-8 BOM was tolerated for recovery, but JSON Lines producers should not emit one.',
    severity: 'warning',
    ref,
  };
}

function decodePreview(buffer: Buffer): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(buffer);
}
