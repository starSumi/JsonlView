import { describe, expect, it } from 'vitest';
import { exceedsScanByteBudget } from '../../src/shared/scan-budget';

describe('exceedsScanByteBudget', () => {
  it('admits a record that lands exactly on the byte limit', () => {
    expect(exceedsScanByteBudget(7n, 3n, 10n)).toBe(false);
  });

  it('rejects a record that would cross the byte limit', () => {
    expect(exceedsScanByteBudget(8n, 3n, 10n)).toBe(true);
  });

  it('admits a record when no byte limit is configured', () => {
    expect(exceedsScanByteBudget(8n, 3n, undefined)).toBe(false);
  });
});
