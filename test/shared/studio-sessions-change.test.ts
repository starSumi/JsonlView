import { describe, expect, it } from 'vitest';
import { isStudioSessionsChangedPayload, mergeStudioSessionsChangeReason, studioSessionsChangeReason } from '../../src/shared/contracts/studio-sessions';
import { isSessionsWorkbenchChangedMessage } from '../../src/shared/contracts/sessions-workbench';
import { isExtensionMessage } from '../../src/shared/contracts/extension-message';
import { createProtocolEnvelope } from '../../src/shared/transport';

const generation = 'a'.repeat(32);
const native = (payload: unknown) => createProtocolEnvelope({ type: 'SESSIONS_CHANGED', direction: 'host-to-webview',
  delivery: 'broadcast', documentId: 'doc', generation, epoch: 1, requestId: '', payload });
const workbench = { type: 'SESSIONS_WORKBENCH_CHANGED', protocolVersion: 1, generation };

describe('Sessions change reason compatibility', () => {
  it.each([undefined, 'authority', 'catalog-hint', 'catalog-page', 'future-unknown', 'x'.repeat(64)])('validates the exact optional reason and normalizes %s conservatively', reason => {
    const payload = { version: 1, ...(reason === undefined ? {} : { reason }) };
    expect(isStudioSessionsChangedPayload(payload)).toBe(true);
    expect(isExtensionMessage(native(payload))).toBe(true);
    expect(isSessionsWorkbenchChangedMessage({ ...workbench, ...(reason === undefined ? {} : { reason }) })).toBe(true);
    expect(studioSessionsChangeReason(payload)).toBe(reason === 'catalog-hint' || reason === 'catalog-page' ? reason : 'authority');
  });
  it.each([null, 1, {}, [], true, '', 'x'.repeat(65)])('rejects malformed or unbounded reasons: %j', reason => {
    expect(isExtensionMessage(native({ version: 1, reason }))).toBe(false);
    expect(isSessionsWorkbenchChangedMessage({ ...workbench, reason })).toBe(false);
  });
  it('preserves version, broadcast, address and exact-key checks', () => {
    expect(isExtensionMessage(native({ version: 2, reason: 'catalog-hint' }))).toBe(false);
    expect(isExtensionMessage(native({ version: 1, reason: 'catalog-hint', extra: true }))).toBe(false);
    expect(isExtensionMessage({ ...native({ version: 1 }), requestId: 'not-broadcast' })).toBe(false);
    expect(isSessionsWorkbenchChangedMessage({ ...workbench, protocolVersion: 2, reason: 'catalog-hint' })).toBe(false);
    expect(isSessionsWorkbenchChangedMessage({ ...workbench, generation: 'wrong', reason: 'catalog-hint' })).toBe(false);
    expect(isSessionsWorkbenchChangedMessage({ ...workbench, reason: 'catalog-hint', extra: true })).toBe(false);
  });
  it('keeps authority strongest in either event order and rejects unknown internal exemptions', () => {
    expect(mergeStudioSessionsChangeReason('authority', 'catalog-hint')).toBe('authority');
    expect(mergeStudioSessionsChangeReason('catalog-hint', 'authority')).toBe('authority');
    expect(mergeStudioSessionsChangeReason(undefined, 'catalog-hint')).toBe('catalog-hint');
    expect(studioSessionsChangeReason(undefined)).toBe('authority');
    expect(studioSessionsChangeReason({ reason: 'collections' })).toBe('authority');
    expect(studioSessionsChangeReason({ reason: 'source-loading' })).toBe('authority');
  });
  it('keeps catalog-page above hints and below authority in every delivery order', () => {
    expect(mergeStudioSessionsChangeReason(undefined, 'catalog-page')).toBe('catalog-page');
    expect(mergeStudioSessionsChangeReason('catalog-page', 'catalog-hint')).toBe('catalog-page');
    expect(mergeStudioSessionsChangeReason('catalog-hint', 'catalog-page')).toBe('catalog-page');
    expect(mergeStudioSessionsChangeReason('catalog-page', 'authority')).toBe('authority');
    expect(mergeStudioSessionsChangeReason('authority', 'catalog-page')).toBe('authority');
  });
});
