interface HydrationLimits {
  readonly maxRecordBytes: number;
  readonly pageHydrationMaxBytes: number;
  readonly fullRecordMaxBytes: number;
}

export const DEFAULT_HYDRATION_LIMITS: HydrationLimits = Object.freeze({
  maxRecordBytes: 1024 * 1024,
  pageHydrationMaxBytes: 8 * 1024 * 1024,
  fullRecordMaxBytes: 16 * 1024 * 1024,
});

export const MAX_HYDRATION_LIMITS: HydrationLimits = Object.freeze({
  maxRecordBytes: 64 * 1024 * 1024,
  pageHydrationMaxBytes: 256 * 1024 * 1024,
  fullRecordMaxBytes: 256 * 1024 * 1024,
});
