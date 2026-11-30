import type { AgentRowProjection } from '@shared/types';
import type { AgentProfile, DetectionResult, GenericRecordSample, HydratedRecord, ProjectionContext } from './profile-contract';
import { boundedSummary, createProjection, keyPath } from './utils';

export const DATASET_PROFILE_ID = 'dataset' as const;

/** Explicit record semantics, independent of recognized training-data shapes. */
export class DatasetProfile implements AgentProfile {
  public readonly id = DATASET_PROFILE_ID;
  public readonly displayName = 'Dataset';
  public readonly version = '1';

  public detect(sample: readonly GenericRecordSample[]): DetectionResult {
    return {
      profileId: this.id,
      profileVersion: this.version,
      score: 0,
      reasons: [],
      requiredEvidenceMet: false,
      sampledRecords: sample.length,
    };
  }

  public project(record: HydratedRecord, _context: ProjectionContext): AgentRowProjection {
    // The root is the summary's evidence, not an inferred actor or event envelope.
    return createProjection(this.id, 'other', boundedSummary(record.value), undefined, keyPath());
  }
}
