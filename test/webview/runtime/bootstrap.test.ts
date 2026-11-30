import { describe, expect, it } from 'vitest';
import { readLegacyDocumentBootstrap } from '../../../src/webview/runtime/bootstrap';

describe('legacy document bootstrap', () => {
  it('keeps the existing compatibility identity without claiming an authorized source', () => {
    const bootstrap = readLegacyDocumentBootstrap({});
    expect(bootstrap.session).toEqual({ documentId: 'jsonl-view-bootstrap', generation: 'bootstrap' });
    expect(bootstrap.pageSize).toBe(100);
    expect(bootstrap.rowOrder).toBe('asc');
    expect(bootstrap.startupId).toBe('');
    expect(bootstrap.runtimeIdentity.extensionMode).toBe('unknown');
    expect(Object.isFrozen(bootstrap)).toBe(true);
    expect(Object.isFrozen(bootstrap.session)).toBe(true);
  });

  it.each([
    [undefined, 100], ['', 20], ['19', 20], ['20', 20], ['500', 500], ['501', 500],
    ['2.5', 100], ['NaN', 100], ['Infinity', 100], ['9007199254740992', 100],
  ])('uses legacy page-size rules for %s', (pageSize, expected) => {
    expect(readLegacyDocumentBootstrap({ pageSize }).pageSize).toBe(expected);
  });

  it.each([
    [undefined, undefined], ['', 0], ['0', 0], ['9', 9], ['-1', undefined],
    ['1.5', undefined], ['Infinity', undefined], ['9007199254740992', undefined],
  ])('does not invent an epoch for %s', (epoch, expected) => {
    expect(readLegacyDocumentBootstrap({ epoch }).session.epoch).toBe(expected);
  });

  it('preserves identity priority, row direction and immutable execution identity', () => {
    const dataset = {
      documentId: 'document-a', uri: 'file:///original.jsonl', generation: 'generation-a', epoch: '3',
      pageSize: '250', rowOrder: 'desc', startupId: 'startup-a',
      runtimeIdentity: JSON.stringify({ extensionId: 'Sumi.JsonlView', extensionVersion: '0.2.12', extensionMode: 'test' }),
    };
    const bootstrap = readLegacyDocumentBootstrap(dataset);
    dataset.documentId = 'changed';
    expect(bootstrap.session).toEqual({ documentId: 'document-a', generation: 'generation-a', epoch: 3 });
    expect(bootstrap.rowOrder).toBe('desc');
    expect(bootstrap.startupId).toBe('startup-a');
    expect(bootstrap.runtimeIdentity).toEqual({ extensionId: 'Sumi.JsonlView', extensionVersion: '0.2.12', extensionMode: 'test' });
    expect(bootstrap.executionIdentity.buildMode).toBe('test');
    expect(Object.isFrozen(bootstrap.runtimeIdentity)).toBe(true);
    expect(readLegacyDocumentBootstrap({ uri: 'file:///fallback.jsonl', rowOrder: 'other' }).session.documentId).toBe('file:///fallback.jsonl');
    expect(readLegacyDocumentBootstrap({ documentId: '', generation: '' }).session).toEqual({ documentId: '', generation: '' });
  });

  it.each(['{', '{}', 'x'.repeat(1025), JSON.stringify({ extensionId: 'invalid', extensionVersion: '0.2.12', extensionMode: 'other' })])(
    'uses unknown runtime identity for malformed or oversized metadata', (runtimeIdentity) => {
      expect(readLegacyDocumentBootstrap({ runtimeIdentity }).runtimeIdentity).toEqual({
        extensionId: 'unknown', extensionVersion: 'unknown', extensionMode: 'unknown',
      });
    },
  );
});
