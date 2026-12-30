import type {
  DatasetDetectionStageV1,
  DatasetDetectionTerminalStatusV1,
  DatasetDetectionTerminalV1,
  DatasetRuntimeProvenanceV1,
  ParseState,
  ProfileSuggestion,
} from '@shared/types';
import type { JsonlFileEngine } from '../../engine';
import type { AgentProfileRegistry, GenericRecordSample } from '../../profiles';
import { DatasetHeadInspection, terminalDatasetProvenance } from '@profiles/dataset-runtime';
import { throwIfAborted } from './session-cancellation';

const DETECTION_HEAD_SAMPLE_LIMIT = 32;
const DETECTION_TAIL_SAMPLE_LIMIT = 32;
const DETECTION_STRATUM_SAMPLE_LIMIT = 8;
const DETECTION_STRATUM_PERCENTAGES = [25n, 50n, 75n] as const;
const DETECTION_MAX_MILLISECONDS = 5_000;

/** Local metadata only; never carries values, paths, fingerprints or free-form errors. */
export interface DatasetDetectionReceipt {
  operationId: number;
  generation: string;
  sourceEpoch: number;
  profileEpoch: number;
  stage: DatasetDetectionStageV1;
  status: Exclude<DatasetRuntimeProvenanceV1['status'], 'pending'>;
  elapsedMs: number;
  code?: DatasetDetectionTerminalV1['code'];
}

export interface ProfileDetectionOptions {
  autoDetectProfiles?: boolean;
  /** Internal operation deadline, clamped to 1..30,000 ms; does not preempt synchronous CPU. */
  profileDetectionMaxMilliseconds?: number;
  onDatasetDetection?: (receipt: DatasetDetectionReceipt) => void;
}

export interface DetectedProfileState {
  profileId: string;
  suggestions: ProfileSuggestion[];
  datasetProvenance: DatasetRuntimeProvenanceV1;
}

export class ProfileDetection {
  private nextOperationId = 0;
  private readonly filePath: string;
  private readonly registry: AgentProfileRegistry;
  private readonly options: ProfileDetectionOptions;

  constructor(
    filePath: string,
    registry: AgentProfileRegistry,
    options: ProfileDetectionOptions,
  ) {
    this.filePath = filePath;
    this.registry = registry;
    this.options = options;
  }

  public async detect(
    engine: JsonlFileEngine,
    profileEpoch: number,
    signal?: AbortSignal,
    options: { includeTail?: boolean } = {},
  ): Promise<DetectedProfileState> {
    const startedAt = performance.now();
    const operationId = Math.min(Number.MAX_SAFE_INTEGER, this.nextOperationId + 1);
    this.nextOperationId = operationId;
    let stage: DatasetDetectionStageV1 = 'not-started';
    const terminalState = (status: DatasetDetectionTerminalStatusV1): DetectedProfileState => ({
      profileId: 'generic', suggestions: this.zeroScoreSuggestions(),
      datasetProvenance: terminalDatasetProvenance(status, stage),
    });
    let result: DetectedProfileState;
    if (this.options.autoDetectProfiles === false) {
      result = terminalState('disabled');
    } else {
      const requested = this.options.profileDetectionMaxMilliseconds ?? DETECTION_MAX_MILLISECONDS;
      const maxMilliseconds = Number.isFinite(requested)
        ? Math.max(1, Math.min(30_000, Math.floor(requested))) : DETECTION_MAX_MILLISECONDS;
      const controller = new AbortController();
      let interruptedState: DetectedProfileState | undefined;
      let interrupt!: (state: DetectedProfileState) => void;
      const interrupted = new Promise<DetectedProfileState>((resolve) => { interrupt = resolve; });
      const stop = (status: 'timeout' | 'cancelled'): void => {
        if (interruptedState !== undefined) return;
        interruptedState = terminalState(status);
        interrupt(interruptedState);
        controller.abort();
      };
      const cancel = (): void => stop('cancelled');
      signal?.addEventListener('abort', cancel, { once: true });
      const timer = setTimeout(() => stop('timeout'), maxMilliseconds);
      timer.unref();
      try {
        if (signal?.aborted) cancel();
        result = controller.signal.aborted ? interruptedState! : await Promise.race([
          this.inspectProfile(engine, controller.signal, options, (next) => { stage = next; }),
          interrupted,
        ]);
        if (interruptedState !== undefined) result = interruptedState;
        else if (performance.now() - startedAt >= maxMilliseconds) {
          stop('timeout');
          result = interruptedState!;
        }
      } catch {
        result = interruptedState ?? terminalState('failed');
        controller.abort();
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
      }
    }
    const provenance = result.datasetProvenance;
    if (provenance.status !== 'pending') {
      try {
        this.options.onDatasetDetection?.({
          operationId, generation: engine.snapshot.generation, sourceEpoch: engine.snapshot.epoch ?? 0,
          profileEpoch, stage, status: provenance.status,
          elapsedMs: Math.min(2_147_483_647, Math.max(0, Math.round(performance.now() - startedAt))),
          ...('terminal' in provenance ? { code: provenance.terminal.code } : {}),
        });
      } catch {
        // Observability cannot turn optional detection into a document failure.
      }
    }
    return result;
  }

  private async inspectProfile(
    engine: JsonlFileEngine, signal: AbortSignal, options: { includeTail?: boolean },
    setStage: (stage: DatasetDetectionStageV1) => void,
  ): Promise<DetectedProfileState> {
    setStage('head-hydration');
    const samples: GenericRecordSample[] = [];
    const datasetHead = new DatasetHeadInspection();
    const sampledOrdinals = new Set<string>();
    const headPage = await engine.inspectBackgroundRows({
      limit: DETECTION_HEAD_SAMPLE_LIMIT,
      generation: engine.snapshot.generation,
      onHydrated: (record) => {
        if (signal.aborted) return;
        datasetHead.accept(record);
        appendDetectionSample(
          samples,
          sampledOrdinals,
          record,
          this.filePath,
          DETECTION_HEAD_SAMPLE_LIMIT,
        );
      },
      ...(signal === undefined ? {} : { signal }),
    });
    throwIfAborted(signal);
    setStage('head-inspection');
    const datasetProvenance = datasetHead.finish(headPage, engine.getSummary().indexingComplete);
    // Once the physical index is complete, add a bounded newest suffix. This
    // catches files whose producer changes shape over time without forcing an
    // O(n) tail scan on the first paint. The registry still applies its own
    // sample cap and confidence rules.
    if (options.includeTail === true && engine.getSummary().indexingComplete) {
      setStage('profile-sampling');
      await engine.inspectBackgroundRows({
        direction: 'backward',
        limit: DETECTION_TAIL_SAMPLE_LIMIT,
        scanBudget: {
          maxExaminedRecords: DETECTION_TAIL_SAMPLE_LIMIT,
          maxExaminedBytes: String(8 * 1024 * 1024),
          deadlineEpochMs: Date.now() + 2_000,
        },
        generation: engine.snapshot.generation,
        onHydrated: (record) => {
          if (signal.aborted) return;
          appendDetectionSample(
            samples,
            sampledOrdinals,
            record,
            this.filePath,
            DETECTION_HEAD_SAMPLE_LIMIT + DETECTION_TAIL_SAMPLE_LIMIT,
          );
        },
        ...(signal === undefined ? {} : { signal }),
      });
      throwIfAborted(signal);
      // A head/tail-only probe can miss a producer schema transition in the
      // middle of a long file. Three small ordinal windows add coverage while
      // keeping random reads and hydration strictly bounded.
      const totalRecords = BigInt(engine.getSummary().indexedRecords);
      for (const percentage of DETECTION_STRATUM_PERCENTAGES) {
        if (totalRecords < 2n) break;
        const center = (totalRecords * percentage) / 100n;
        const anchor = center > 0n ? center - 1n : undefined;
        await engine.inspectBackgroundRows({
          ...(anchor === undefined ? {} : { anchorOrdinal: anchor.toString() }),
          direction: 'forward',
          limit: DETECTION_STRATUM_SAMPLE_LIMIT,
          scanBudget: {
            maxExaminedRecords: DETECTION_STRATUM_SAMPLE_LIMIT,
            maxExaminedBytes: String(2 * 1024 * 1024),
            deadlineEpochMs: Date.now() + 500,
          },
          generation: engine.snapshot.generation,
          onHydrated: (record) => {
            if (signal.aborted) return;
            appendDetectionSample(
              samples,
              sampledOrdinals,
              record,
              this.filePath,
              DETECTION_HEAD_SAMPLE_LIMIT + DETECTION_TAIL_SAMPLE_LIMIT + DETECTION_STRATUM_PERCENTAGES.length * DETECTION_STRATUM_SAMPLE_LIMIT,
            );
          },
          ...(signal === undefined ? {} : { signal }),
        });
        throwIfAborted(signal);
      }
    }
    throwIfAborted(signal);
    setStage('profile-classification');
    const decision = this.registry.detect(samples);
    const suggested = new Map(decision.suggestions.map((item) => [item.id, item]));
    const detected = new Map(decision.detections.map((item) => [item.profileId, item]));
    const suggestions = this.registry.list()
      .filter((profile) => profile.id !== 'generic')
      .map((profile) => {
        const direct = suggested.get(profile.id);
        const detection = detected.get(profile.id);
        return {
          id: profile.id,
          displayName: profile.displayName,
          score: direct?.score ?? detection?.score ?? 0,
          reasons: direct?.reasons ?? detection?.reasons.map((reason) => reason.observation) ?? [],
        };
      })
      .sort((left, right) => right.score - left.score || left.displayName.localeCompare(right.displayName));
    return { profileId: decision.selectedProfileId, suggestions, datasetProvenance };
  }

  public zeroScoreSuggestions(): ProfileSuggestion[] {
    return this.registry.list()
      .filter((profile) => profile.id !== 'generic')
      .map((profile) => ({
        id: profile.id,
        displayName: profile.displayName,
        score: 0,
        reasons: [],
      }));
  }
}

function appendDetectionSample(
  samples: GenericRecordSample[],
  sampledOrdinals: Set<string>,
  record: { value?: unknown; ref: { ordinal: string }; parseState: ParseState },
  sourcePathHint: string,
  limit: number,
): void {
  if (samples.length >= limit || sampledOrdinals.has(record.ref.ordinal)) return;
  sampledOrdinals.add(record.ref.ordinal);
  // Keep invalid physical rows in the denominator. Specialized profiles can
  // reject them while still seeing the producer path and corpus integrity.
  samples.push({
    value: record.value,
    ordinal: record.ref.ordinal,
    parseState: record.parseState,
    sourcePathHint,
  });
}
