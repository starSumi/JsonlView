import { isAgentTimingProjectionV1, isCurrentRecordRef } from '@shared/types';
import type { AgentRowProjection, AgentTimingProjectionV1, ExplicitIntervalBasisV1, ModelTimingPhasesV1,
  RecordRef, RowProjection, TimingScopeV1 } from '@shared/types';
import { lineageToolEvidence, lineageToolKey } from '@shared/lineage-evidence';
import { recordRefKey } from '@webview/record-identity';
import { projectWaterfallDomain } from './waterfall-layout';

/** Same upper bound as the accepted query page; larger inputs are rejected, never truncated. */
export const MAX_WATERFALL_ROWS = 500;
export type WaterfallMode = 'sequence' | 'actual' | 'duration';
export type WaterfallLane = 'input' | 'model' | 'tools';
export type WaterfallScopeKey = string;
export type WaterfallModelKey = string;
export type WaterfallRefKey = string;

export interface WaterfallPageScope {
  readonly documentId: string;
  readonly readerKey: string;
  readonly generation: string;
  readonly snapshotEpoch?: number;
  readonly profileId: string;
  readonly profileVersion?: string;
  readonly profileEpoch?: number;
  readonly acceptedRowsRevision: number;
}

export interface WaterfallDomainRange { readonly start: number; readonly end: number }
export interface PageRowNode {
  readonly occurrenceId: string;
  readonly ref: RecordRef;
  readonly displayedIndex: number;
  readonly lane: WaterfallLane;
  readonly label: string;
  readonly isError: boolean;
  readonly profile?: AgentRowProjection;
  readonly timing?: AgentTimingProjectionV1;
}

export interface PageToolPair {
  readonly id: string;
  readonly callRef: RecordRef;
  readonly resultRef: RecordRef;
  readonly startedAtUnixNs: string;
  readonly endedAtUnixNs: string;
  readonly durationNs: string;
  readonly basis: 'paired-events';
}

export interface WaterfallSpan {
  readonly id: string;
  readonly kind: 'record' | 'tool-pair';
  readonly primaryRef: RecordRef;
  readonly partnerRef?: RecordRef;
  readonly lane: WaterfallLane;
  readonly label: string;
  readonly isError: boolean;
  readonly domain: WaterfallDomainRange;
  readonly basis: 'sequence' | 'source-point' | ExplicitIntervalBasisV1 | 'paired-events';
  readonly timingScope: TimingScopeV1;
  readonly sourceRange?: { readonly startUnixNs: string; readonly endUnixNs: string };
  readonly durationNs?: string;
  readonly phases?: ModelTimingPhasesV1;
}

export type WaterfallIssueCode = 'unavailable-time' | 'duration-not-anchored' | 'invalid-time'
  | 'duplicate-record-ref' | 'missing-tool-context' | 'unverified-tool-evidence' | 'unmatched-tool-pair'
  | 'ambiguous-tool-pair' | 'reversed-tool-time' | 'reversed-physical-pair' | 'explicit-interval-conflict';
export interface WaterfallIssue { readonly code: WaterfallIssueCode; readonly refs: readonly RecordRef[] }
export interface ModeCapability {
  readonly available: boolean;
  readonly reason?: 'no-located-time' | 'no-positive-interval';
}
export interface WaterfallCompressionSegment {
  readonly startUnixNs: string;
  readonly endUnixNs: string;
  readonly start: number;
  readonly end: number;
}
export interface PageWaterfallModel {
  readonly scope: WaterfallPageScope;
  readonly scopeKey: WaterfallScopeKey;
  readonly modelKey: WaterfallModelKey;
  readonly requestedMode: WaterfallMode;
  readonly effectiveMode: WaterfallMode;
  readonly capabilities: { readonly sequence: { readonly available: true }; readonly actual: ModeCapability; readonly duration: ModeCapability };
  readonly ordinalRange?: { readonly min: string; readonly max: string };
  /** Display domain can have padding; observedDomain and source durations never do. */
  readonly domain: WaterfallDomainRange;
  readonly observedDomain: WaterfallDomainRange;
  readonly originUnixNs?: string;
  readonly compression: readonly WaterfallCompressionSegment[];
  readonly nodes: readonly PageRowNode[];
  readonly pairs: readonly PageToolPair[];
  readonly spans: readonly WaterfallSpan[];
  readonly unplacedRefs: readonly RecordRef[];
  readonly issues: readonly WaterfallIssue[];
  readonly coverage: {
    readonly totalRows: number;
    readonly timeLocatedRows: number;
    readonly intervalRows: number;
    readonly durationWithoutAnchorRows: number;
    readonly pairedGroups: number;
  };
}
export interface PageWaterfallInput {
  readonly scope: WaterfallPageScope;
  readonly rows: readonly RowProjection[];
  readonly requestedMode?: WaterfallMode;
}

export function waterfallScopeKey(scope: WaterfallPageScope): WaterfallScopeKey {
  return JSON.stringify([scope.documentId, scope.readerKey, scope.generation, scope.snapshotEpoch ?? null,
    scope.profileId, scope.profileVersion ?? null, scope.profileEpoch ?? null, scope.acceptedRowsRevision]);
}

/** Scope is a page identity, not source authorization. Preserve the existing complete physical key. */
export function waterfallRefKey(scopeKey: WaterfallScopeKey, ref: RecordRef): WaterfallRefKey {
  return JSON.stringify([scopeKey, recordRefKey(ref)]);
}

/** Only projects accepted metadata; deliberately never touches cells, conversation or Raw. */
export function buildPageWaterfall(input: PageWaterfallInput): PageWaterfallModel {
  validatePage(input);
  const { scope, rows } = input;
  const requestedMode = input.requestedMode ?? 'duration';
  const issues: WaterfallIssue[] = [];
  const nodes = rows.map((row, displayedIndex) => pageNode(row, displayedIndex, issues));
  const pairing = pairPageTools(nodes);
  issues.push(...pairing.issues);
  const located = nodes.filter((node) => node.timing !== undefined && node.timing.measurement.kind !== 'duration-only');
  const positive = nodes.some((node) => node.timing?.measurement.kind === 'interval' && BigInt(node.timing.measurement.durationNs) > 0n)
    || pairing.pairs.some((pair) => BigInt(pair.durationNs) > 0n);
  const capabilities: PageWaterfallModel['capabilities'] = {
    sequence: { available: true },
    actual: located.length > 0 ? { available: true } : { available: false, reason: 'no-located-time' },
    duration: positive ? { available: true } : { available: false, reason: 'no-positive-interval' },
  };
  const effectiveMode = capabilities[requestedMode].available ? requestedMode : capabilities.actual.available ? 'actual' : 'sequence';
  const scopeKey = waterfallScopeKey(scope);
  const spans = emitSpans(nodes, pairing.pairs, effectiveMode);
  const projection = projectWaterfallDomain(spans, effectiveMode, nodes.length);
  return {
    scope, scopeKey, modelKey: JSON.stringify([scopeKey, effectiveMode]), requestedMode, effectiveMode, capabilities,
    ...ordinalRange(nodes), ...projection, nodes, pairs: pairing.pairs,
    unplacedRefs: effectiveMode === 'sequence' ? [] : nodes.filter((node) => node.timing === undefined
      || node.timing.measurement.kind === 'duration-only').map((node) => node.ref),
    issues,
    coverage: { totalRows: nodes.length, timeLocatedRows: located.length,
      intervalRows: nodes.filter((node) => node.timing?.measurement.kind === 'interval').length + pairing.pairs.length * 2,
      durationWithoutAnchorRows: nodes.filter((node) => node.timing?.measurement.kind === 'duration-only'
        || (node.timing?.measurement.kind === 'point' && node.timing.measurement.durationNs !== undefined)).length,
      pairedGroups: pairing.pairs.length },
  };
}

function validatePage({ scope, rows, requestedMode }: PageWaterfallInput): void {
  const nonempty = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0;
  const revision = (value: number | undefined): boolean => value === undefined || (Number.isSafeInteger(value) && value >= 0);
  if (!nonempty(scope.documentId) || !nonempty(scope.readerKey) || !nonempty(scope.generation) || !nonempty(scope.profileId)
    || !Number.isSafeInteger(scope.acceptedRowsRevision) || scope.acceptedRowsRevision < 0
    || !revision(scope.snapshotEpoch) || !revision(scope.profileEpoch)
    || (scope.profileVersion !== undefined && !nonempty(scope.profileVersion))) throw new RangeError('Invalid accepted-page scope');
  if (requestedMode !== undefined && requestedMode !== 'sequence' && requestedMode !== 'actual' && requestedMode !== 'duration') {
    throw new RangeError('Invalid waterfall mode');
  }
  if (rows.length > MAX_WATERFALL_ROWS) throw new RangeError('Waterfall exceeds accepted-page limit');
  if (rows.some((row) => !isCurrentRecordRef(row.ref, scope.generation))) throw new RangeError('Invalid or stale accepted-page reference');
}

function pageNode(row: RowProjection, displayedIndex: number, issues: WaterfallIssue[]): PageRowNode {
  const candidate = row.profile?.timing;
  const timing = candidate !== undefined && isAgentTimingProjectionV1(candidate) ? candidate : undefined;
  if (candidate !== undefined && timing === undefined) issues.push({ code: 'invalid-time', refs: [row.ref] });
  else if (timing === undefined) issues.push({ code: 'unavailable-time', refs: [row.ref] });
  if (timing?.measurement.kind === 'duration-only' || (timing?.measurement.kind === 'point' && timing.measurement.durationNs !== undefined)) {
    issues.push({ code: 'duration-not-anchored', refs: [row.ref] });
  }
  return { occurrenceId: JSON.stringify([recordRefKey(row.ref), displayedIndex]), ref: row.ref, displayedIndex,
    lane: rowLane(row.profile, timing), label: row.profile?.summary ?? row.genericSummary,
    isError: row.ref.parseState === 'invalid_json' || row.ref.parseState === 'encoding_error' || row.ref.parseState === 'oversized'
      || row.profile?.eventKind === 'error' || row.profile?.severity === 'error' || row.problems?.some((problem) => problem.severity === 'error') === true,
    ...(row.profile === undefined ? {} : { profile: row.profile }), ...(timing === undefined ? {} : { timing }) };
}

function rowLane(profile: AgentRowProjection | undefined, timing: AgentTimingProjectionV1 | undefined): WaterfallLane {
  if (profile === undefined) return 'input';
  if (profile.actor === 'tool' || ((profile.eventKind === 'tool_call' || profile.eventKind === 'tool_result')
    && lineageToolEvidence(profile) !== undefined) || (profile.confidence === 'source'
    && (profile.eventKind === 'action' || profile.eventKind === 'test' || profile.eventKind === 'patch' || profile.eventKind === 'subagent'))) return 'tools';
  if ((profile.actor === 'assistant' && (profile.eventKind === 'message' || profile.eventKind === 'reasoning'))
    || (profile.confidence === 'source' && timing?.phases !== undefined)) return 'model';
  return 'input';
}

interface ToolGroup { readonly calls: PageRowNode[]; readonly results: PageRowNode[] }

/** Count both sides before emitting; a reversed display page cannot consume a result twice. */
export function pairPageTools(nodes: readonly PageRowNode[]): { readonly pairs: readonly PageToolPair[]; readonly issues: readonly WaterfallIssue[] } {
  const issues: WaterfallIssue[] = [];
  const occurrences = new Map<string, PageRowNode[]>();
  const groups = new Map<string, ToolGroup>();
  for (const node of nodes) {
    const key = recordRefKey(node.ref);
    const members = occurrences.get(key) ?? [];
    members.push(node);
    occurrences.set(key, members);
  }
  for (const members of occurrences.values()) {
    if (members.length > 1) issues.push({ code: 'duplicate-record-ref', refs: members.map((node) => node.ref) });
  }
  for (const node of nodes) {
    const profile = node.profile;
    if (profile === undefined || (profile.eventKind !== 'tool_call' && profile.eventKind !== 'tool_result')) continue;
    if (lineageToolEvidence(profile) === undefined) { issues.push({ code: 'unverified-tool-evidence', refs: [node.ref] }); continue; }
    const key = profile.toolCallId === undefined ? undefined : lineageToolKey(node.ref.generation, profile, profile.toolCallId);
    if (key === undefined) { issues.push({ code: 'missing-tool-context', refs: [node.ref] }); continue; }
    const group = groups.get(key) ?? { calls: [], results: [] };
    (profile.eventKind === 'tool_call' ? group.calls : group.results).push(node);
    groups.set(key, group);
  }
  const pairs: PageToolPair[] = [];
  for (const group of groups.values()) {
    const members = [...group.calls, ...group.results];
    if (group.calls.length > 1 || group.results.length > 1 || members.some((node) => occurrences.get(recordRefKey(node.ref))!.length > 1)) {
      issues.push({ code: 'ambiguous-tool-pair', refs: members.map((node) => node.ref) }); continue;
    }
    const call = group.calls[0];
    const result = group.results[0];
    if (call === undefined || result === undefined) { issues.push({ code: 'unmatched-tool-pair', refs: members.map((node) => node.ref) }); continue; }
    const refs = [call.ref, result.ref];
    if (recordRefKey(call.ref) === recordRefKey(result.ref) || BigInt(call.ref.ordinal) >= BigInt(result.ref.ordinal)) {
      issues.push({ code: 'reversed-physical-pair', refs }); continue;
    }
    const start = call.timing?.measurement;
    const end = result.timing?.measurement;
    if (start?.kind === 'interval' || end?.kind === 'interval') { issues.push({ code: 'explicit-interval-conflict', refs }); continue; }
    if (start?.kind !== 'point' || end?.kind !== 'point' || start.role !== 'event' || end.role !== 'event') {
      issues.push({ code: 'unavailable-time', refs }); continue;
    }
    const duration = BigInt(end.atUnixNs) - BigInt(start.atUnixNs);
    if (duration < 0n) { issues.push({ code: 'reversed-tool-time', refs }); continue; }
    pairs.push({ id: JSON.stringify(['pair', recordRefKey(call.ref), recordRefKey(result.ref)]), callRef: call.ref, resultRef: result.ref,
      startedAtUnixNs: start.atUnixNs, endedAtUnixNs: end.atUnixNs, durationNs: String(duration), basis: 'paired-events' });
  }
  return { pairs, issues };
}

function ordinalRange(nodes: readonly PageRowNode[]): { ordinalRange?: { min: string; max: string } } {
  let min: string | undefined;
  let max: string | undefined;
  for (const { ref } of nodes) {
    if (min === undefined || BigInt(ref.ordinal) < BigInt(min)) min = ref.ordinal;
    if (max === undefined || BigInt(ref.ordinal) > BigInt(max)) max = ref.ordinal;
  }
  return min === undefined || max === undefined ? {} : { ordinalRange: { min, max } };
}

function emitSpans(nodes: readonly PageRowNode[], pairs: readonly PageToolPair[], mode: WaterfallMode): WaterfallSpan[] {
  const byRef = new Map<string, PageToolPair>();
  const nodesByRef = new Map(nodes.map((node) => [recordRefKey(node.ref), node]));
  for (const pair of pairs) { byRef.set(recordRefKey(pair.callRef), pair); byRef.set(recordRefKey(pair.resultRef), pair); }
  const emitted = new Set<string>();
  const spans: WaterfallSpan[] = [];
  for (const node of nodes) {
    const pair = mode === 'sequence' ? undefined : byRef.get(recordRefKey(node.ref));
    if (pair !== undefined) {
      if (!emitted.has(pair.id)) {
        const call = nodesByRef.get(recordRefKey(pair.callRef))!;
        const result = nodesByRef.get(recordRefKey(pair.resultRef))!;
        spans.push({ id: pair.id, kind: 'tool-pair', primaryRef: pair.callRef, partnerRef: pair.resultRef,
          lane: 'tools', label: call.label, isError: call.isError || result.isError, domain: { start: 0, end: 0 },
          timingScope: 'operation', basis: 'paired-events', durationNs: pair.durationNs,
          sourceRange: { startUnixNs: pair.startedAtUnixNs, endUnixNs: pair.endedAtUnixNs } });
        emitted.add(pair.id);
      }
      continue;
    }
    const measurement = node.timing?.measurement;
    if (mode !== 'sequence' && (measurement === undefined || measurement.kind === 'duration-only')) continue;
    const sourceRange = measurement?.kind === 'interval' ? { startUnixNs: measurement.startUnixNs, endUnixNs: measurement.endUnixNs }
      : measurement?.kind === 'point' ? { startUnixNs: measurement.atUnixNs, endUnixNs: measurement.atUnixNs } : undefined;
    spans.push({ id: node.occurrenceId, kind: 'record', primaryRef: node.ref, lane: node.lane, label: node.label,
      isError: node.isError, domain: { start: node.displayedIndex, end: node.displayedIndex + 1 },
      basis: mode === 'sequence' ? 'sequence' : measurement?.kind === 'interval' ? measurement.basis : 'source-point',
      timingScope: node.timing?.scope ?? 'event', ...(sourceRange === undefined ? {} : { sourceRange }),
      ...(measurement?.durationNs === undefined ? {} : { durationNs: measurement.durationNs }),
      ...(mode === 'sequence' || node.timing?.phases === undefined ? {} : { phases: node.timing.phases }) });
  }
  return spans;
}
