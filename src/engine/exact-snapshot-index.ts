import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import type { ExactSnapshotIndexCache } from './jsonl-engine-types';
import { MAX_PERSISTED_SEGMENTS, type AdaptiveSegmentIndex } from './segment-index';
import type { SegmentIndexOptions, SegmentMeta } from './segment-index-types';
import { fingerprintWholeRange, type FullSourceFingerprint } from './snapshot-fingerprint';

type SegmentPolicy = Pick<SegmentIndexOptions, 'segmentTargetBytes' | 'segmentTargetRecords' | 'maxRecordBytes'>;

function createExactDirectoryCollector(policy: SegmentPolicy) {
  const segments: SegmentMeta[] = [];
  let offset = 0;
  let byteStart = 0;
  let lineEnd = 0;
  let ordinal = 0;
  let count = 0;
  const flush = () => {
    segments.push({ id: segments.length, firstOrdinal: BigInt(ordinal), recordCount: count,
      byteStart: BigInt(byteStart), physicalEndExclusive: BigInt(lineEnd) });
    ordinal += count;
    byteStart = lineEnd;
    count = 0;
  };
  return {
    visitChunk(bytes: Buffer) {
      for (let newline = bytes.indexOf(0x0a); newline !== -1; newline = bytes.indexOf(0x0a, newline + 1)) {
        if (segments.length > MAX_PERSISTED_SEGMENTS) return;
        lineEnd = offset + newline + 1;
        count += 1;
        if (count >= policy.segmentTargetRecords || lineEnd - byteStart >= policy.segmentTargetBytes) flush();
      }
      offset += bytes.length;
    },
    finish(): readonly SegmentMeta[] | undefined {
      if (segments.length > MAX_PERSISTED_SEGMENTS) return undefined;
      if (lineEnd < offset) {
        lineEnd = offset;
        count += 1;
      }
      if (count > 0) flush();
      return segments.length <= MAX_PERSISTED_SEGMENTS ? segments : undefined;
    },
  };
}

export function createExactSnapshotIndexWork(
  cache: ExactSnapshotIndexCache | undefined,
  baseline: FullSourceFingerprint | undefined,
  handle: FileHandle,
  filePath: string,
  stats: BigIntStats,
  policy: SegmentPolicy,
  index: AdaptiveSegmentIndex,
  validate: () => Promise<boolean>,
) {
  if (cache === undefined || baseline === undefined || stats.ino === 0n) return undefined;
  const key = createHash('sha256').update(JSON.stringify([
    'jsonlview-segment-directory-v1', filePath, String(stats.dev), String(stats.ino),
    String(stats.mtimeNs), String(stats.ctimeNs), String(baseline.length), baseline.hash,
    policy.segmentTargetBytes, policy.segmentTargetRecords, policy.maxRecordBytes,
  ])).digest('hex');
  let pending = true;
  return {
    async restore(guard: () => void) {
      if (!pending || index.indexingComplete || index.indexedBytes !== 0n || !await validate()) return;
      guard();
      let directory: readonly SegmentMeta[] | undefined;
      try { directory = cache.load(key); } catch { pending = false; return; }
      if (directory === undefined || directory.length > MAX_PERSISTED_SEGMENTS || !await validate()) return;
      const collector = createExactDirectoryCollector(policy);
      let verified: FullSourceFingerprint;
      try {
        verified = await fingerprintWholeRange(handle, baseline.length, undefined, guard, undefined, collector.visitChunk);
      } catch {
        guard();
        return;
      }
      if (verified.length !== baseline.length || verified.hash !== baseline.hash || !await validate()) return;
      guard();
      const verifiedDirectory = collector.finish();
      if (directory.length === verifiedDirectory?.length && verifiedDirectory.every((segment, position) => {
        const reported = directory[position];
        return reported?.id === segment.id && reported.firstOrdinal === segment.firstOrdinal
          && reported.recordCount === segment.recordCount && reported.byteStart === segment.byteStart
          && reported.physicalEndExclusive === segment.physicalEndExclusive;
      }) && index.restoreCompleteDirectory(verifiedDirectory)) pending = false;
    },
    async save(guard: () => void) {
      if (!pending || !index.indexingComplete) return;
      const directory = index.exportCompleteDirectory();
      const unchanged = directory !== undefined && await validate();
      guard();
      pending = false;
      if (!unchanged || directory === undefined) return;
      try { cache.save(key, directory); } catch { return; }
    },
  };
}
