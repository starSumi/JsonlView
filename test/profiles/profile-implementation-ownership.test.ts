import { describe, expect, it } from 'vitest';

import * as productDatasetAdapter from '../../src/profiles/dataset-adapter';
import * as packageDatasetAdapter from '../../packages/mcp-server/src/profiles/dataset-adapter';
import * as productShapeDiscovery from '../../src/profiles/shape-discovery';
import * as packageShapeDiscovery from '../../packages/mcp-server/src/profiles/shape-discovery';

function expectSameRuntimeExports(
  productExports: object,
  packageExports: object,
) {
  const productNames = Object.keys(productExports).sort();
  const packageNames = Object.keys(packageExports).sort();
  const productValues = new Map(Object.entries(productExports));

  expect(productNames).toEqual(packageNames);
  for (const [name, packageValue] of Object.entries(packageExports)) {
    expect(productValues.get(name), name).toBe(packageValue);
  }
}

describe('profile implementation ownership', () => {
  it('keeps product dataset imports on the MCP package implementation', () => {
    expectSameRuntimeExports(productDatasetAdapter, packageDatasetAdapter);
  });

  it('keeps product shape discovery imports on the MCP package implementation', () => {
    expectSameRuntimeExports(productShapeDiscovery, packageShapeDiscovery);
  });
});
