import { isExtensionMessage } from './extension-message';
import { validateWebviewRequest } from './webview-request';
import { isStartupStageReceipt } from './errors';
import type { HostExtensionMessage } from './envelope';
import type { StudioSessionSelection } from './studio-sessions';
import { isWaterfallPreferenceSnapshot, type WaterfallPreferenceSnapshot } from './waterfall-preference';
import { RECORD_PAGE_LIMITS } from '../record-page-limits';

export const STUDIO_READER_VERSION = 1 as const;
export interface StudioReaderAddress {
  readonly generation: string;
  readonly attachmentId: string;
  readonly navigationRevision: number;
}
export interface StudioReaderSource {
  readonly uri: string;
  readonly documentId: string;
  readonly generation: string;
  readonly epoch?: number;
  readonly pageSize: number;
  readonly waterfallPreference?: WaterfallPreferenceSnapshot;
}
export interface StudioReaderAttached extends StudioReaderAddress {
  readonly type: 'STUDIO_READER_ATTACHED';
  readonly protocolVersion: typeof STUDIO_READER_VERSION;
  readonly source: StudioReaderSource;
}
export interface StudioReaderRetired extends StudioReaderAddress {
  readonly type: 'STUDIO_READER_RETIRED';
  readonly protocolVersion: typeof STUDIO_READER_VERSION;
  readonly reason?: 'superseded' | 'unavailable';
}
export interface StudioReaderShown extends StudioReaderAddress {
  readonly type: 'STUDIO_READER_SHOWN';
  readonly protocolVersion: typeof STUDIO_READER_VERSION;
  readonly selected: StudioSessionSelection;
  readonly source: Pick<StudioReaderSource, 'documentId' | 'generation' | 'epoch'>;
}
export interface StudioReaderRequest extends StudioReaderAddress {
  readonly type: 'STUDIO_READER_REQUEST';
  readonly protocolVersion: typeof STUDIO_READER_VERSION;
  readonly payload: unknown;
}
export interface StudioReaderMessage extends StudioReaderAddress {
  readonly type: 'STUDIO_READER_MESSAGE';
  readonly protocolVersion: typeof STUDIO_READER_VERSION;
  readonly payload: HostExtensionMessage;
}
export function sameStudioReaderAddress(a: StudioReaderAddress, b: StudioReaderAddress): boolean {
  return a.generation === b.generation && a.attachmentId === b.attachmentId && a.navigationRevision === b.navigationRevision;
}

export function confirmsStudioReader(shown: StudioReaderShown, attached: StudioReaderAttached): boolean {
  return sameStudioReaderAddress(shown, attached) && shown.source.documentId === attached.source.documentId
    && shown.source.generation === attached.source.generation && shown.source.epoch === attached.source.epoch;
}
export function isStudioReaderEnvelope(value: unknown): value is StudioReaderRequest | StudioReaderMessage | StudioReaderAttached | StudioReaderRetired | StudioReaderShown {
  if (!record(value) || value.protocolVersion !== STUDIO_READER_VERSION
    || typeof value.generation !== 'string' || !/^[a-f0-9]{32}$/u.test(value.generation)
    || typeof value.attachmentId !== 'string' || !/^[a-f0-9-]{36}$/u.test(value.attachmentId)
    || !Number.isSafeInteger(value.navigationRevision) || Number(value.navigationRevision) < 1) return false;
  if (value.type === 'STUDIO_READER_RETIRED') return (Object.keys(value).length === 5 && value.reason === undefined)
    || (Object.keys(value).length === 6 && (value.reason === 'superseded' || value.reason === 'unavailable'));
  if (value.type === 'STUDIO_READER_SHOWN') return Object.keys(value).length === 7 && record(value.selected)
    && record(value.source) && typeof value.source.documentId === 'string' && value.source.documentId.length > 0 && value.source.documentId.length <= 256
    && typeof value.source.generation === 'string' && value.source.generation.length > 0 && value.source.generation.length <= 256
    && (value.source.epoch === undefined || (Number.isSafeInteger(value.source.epoch) && Number(value.source.epoch) >= 0))
    && Object.keys(value.source).every(key => ['documentId', 'generation', 'epoch'].includes(key))
    && Object.keys(value.selected).length === 3 && ['sourceId', 'generation', 'nativeId'].every(key => {
      const field = value.selected as Record<string, unknown>;
      return typeof field[key] === 'string' && field[key].length > 0 && field[key].length <= (key === 'nativeId' ? 512 : 256);
    });
  if (value.type === 'STUDIO_READER_REQUEST') return Object.keys(value).length === 6
    && (isStartupStageReceipt(value.payload) || validateWebviewRequest(value.payload, { nowEpochMs: Date.now() }).ok);
  if (value.type === 'STUDIO_READER_MESSAGE') return Object.keys(value).length === 6 && isExtensionMessage(value.payload);
  if (value.type !== 'STUDIO_READER_ATTACHED' || Object.keys(value).length !== 6 || !record(value.source)) return false;
  const source = value.source;
  return typeof source.uri === 'string' && source.uri.startsWith('file:') && source.uri.length <= 16_384
    && typeof source.documentId === 'string' && source.documentId.length > 0 && source.documentId.length <= 256
    && typeof source.generation === 'string' && source.generation.length > 0 && source.generation.length <= 256
    && (source.epoch === undefined || (Number.isSafeInteger(source.epoch) && Number(source.epoch) >= 0))
    && Number.isSafeInteger(source.pageSize) && Number(source.pageSize) >= 20
    && Number(source.pageSize) <= RECORD_PAGE_LIMITS.maxRowsPerPage
    && (source.waterfallPreference === undefined || isWaterfallPreferenceSnapshot(source.waterfallPreference))
    && Object.keys(source).every(key => ['uri', 'documentId', 'generation', 'epoch', 'pageSize', 'waterfallPreference'].includes(key));
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
