import type { JsonlFileEngine } from '../../engine';
import type { DetectedProfileState, ProfileDetection, ProfileDetectionOptions } from './profile-detection';

interface DeferredProfileOptions extends Pick<ProfileDetectionOptions, 'autoDetectProfiles'> {
  deferProfileDetection?: boolean;
}

interface ProfileSource {
  engine: JsonlFileEngine;
  profileId: string;
  profileEpoch: number;
  disposed: boolean;
}

interface DeferredProfileEffects {
  current: () => ProfileSource;
  profileVersion: (profileId: string) => string;
  publish: (detected: DetectedProfileState) => boolean;
  notifyProgress: () => void;
  startBackgroundIndexing: () => void;
}

export class DeferredProfileDetection {
  private readonly detection: ProfileDetection;
  private readonly options: DeferredProfileOptions;
  private readonly effects: DeferredProfileEffects;
  private inFlight: AbortController | undefined;
  private scheduled = false;
  private headGeneration: string | undefined;
  private tailGeneration: string | undefined;
  private tailRequested = false;

  public constructor(detection: ProfileDetection, options: DeferredProfileOptions, effects: DeferredProfileEffects) {
    this.detection = detection;
    this.options = options;
    this.effects = effects;
  }

  public recordHeadDetection(generation: string): void {
    this.headGeneration = generation;
  }

  public cancel(): void {
    this.inFlight?.abort();
  }

  public schedule(): void {
    if (
      this.options.deferProfileDetection !== true
      || this.options.autoDetectProfiles === false
      || this.scheduled
      || this.inFlight !== undefined
      || this.effects.current().disposed
    ) return;
    this.scheduled = true;
    setImmediate(() => {
      this.scheduled = false;
      this.start();
      this.effects.startBackgroundIndexing();
    });
  }

  public start(forceRetry = false): void {
    const { engine, profileId, profileEpoch, disposed } = this.effects.current();
    if (this.options.autoDetectProfiles === false || disposed || profileEpoch >= Number.MAX_SAFE_INTEGER) return;
    if (this.inFlight !== undefined) {
      if (engine.getSummary().indexingComplete && this.tailGeneration !== engine.snapshot.generation) {
        this.tailRequested = true;
      }
      return;
    }
    const { documentId, generation, epoch, prefixFingerprint } = engine.snapshot;
    const profileVersion = this.effects.profileVersion(profileId);
    const includeTail = engine.getSummary().indexingComplete && this.tailGeneration !== generation;
    if (!forceRetry && !includeTail && this.headGeneration === generation && !this.tailRequested) return;
    if (!includeTail && this.options.deferProfileDetection !== true) return;
    if (includeTail) {
      this.tailGeneration = generation;
      this.tailRequested = false;
    }
    const controller = new AbortController();
    this.inFlight = controller;
    void this.detection.detect(engine, profileEpoch, controller.signal, { includeTail })
      .then((detected) => {
        const current = this.effects.current();
        if (current.profileEpoch >= Number.MAX_SAFE_INTEGER || this.inFlight !== controller) return;
        if (
          controller.signal.aborted
          || current.disposed
          || current.engine !== engine
          || current.engine.snapshot.documentId !== documentId
          || current.engine.snapshot.generation !== generation
          || current.engine.snapshot.epoch !== epoch
          || current.engine.snapshot.prefixFingerprint !== prefixFingerprint
          || current.profileId !== profileId
          || this.effects.profileVersion(current.profileId) !== profileVersion
          || current.profileEpoch !== profileEpoch
        ) {
          this.tailRequested = true;
          return;
        }
        if ('terminal' in detected.datasetProvenance) {
          // A failed optional detector must not restart on every visible page.
          this.tailGeneration = generation;
          this.tailRequested = false;
        }
        if (!this.effects.publish(detected)) return;
        this.recordHeadDetection(generation);
        this.effects.notifyProgress();
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.inFlight !== controller) return;
        this.inFlight = undefined;
        if (this.tailRequested && !this.effects.current().disposed) {
          this.tailRequested = false;
          setImmediate(() => this.start(true));
        }
      });
  }
}
