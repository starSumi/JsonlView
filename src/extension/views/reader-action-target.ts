/** Native file commands and the singleton Studio keep distinct document owners. */
export interface ReaderActionDocument {
  readonly uri: { toString(): string };
  readonly hasPanels: boolean;
}
export interface StudioActionDocument<T> { readonly document: T; readonly current: () => boolean }
export interface ReaderActionOwners<T> {
  readonly nativeDocuments: readonly T[];
  readonly lastNative: T | undefined;
  readonly studioActive: boolean;
  readonly studioDocuments: readonly StudioActionDocument<T>[];
}
export function readerActionAuthorized<T extends ReaderActionDocument>(document: T, owners: ReaderActionOwners<T>): boolean {
  return (owners.nativeDocuments.includes(document) && document.hasPanels)
    || owners.studioDocuments.some(entry => entry.document === document && entry.current());
}
export function selectReaderActionTarget<T extends ReaderActionDocument>(owners: ReaderActionOwners<T>, explicitUri?: string): T | undefined {
  if (explicitUri !== undefined) return owners.nativeDocuments.find(document => document.uri.toString() === explicitUri && document.hasPanels)
    ?? owners.studioDocuments.find(entry => entry.document.uri.toString() === explicitUri && entry.current())?.document;
  if (owners.studioActive) return owners.studioDocuments.find(entry => entry.current())?.document;
  return owners.lastNative && readerActionAuthorized(owners.lastNative, owners) ? owners.lastNative : undefined;
}
/** Attachment UUIDs are also the native material service's view-lease identity. */
export function studioReaderViewBinding(attachmentId: string): { viewId: string; epoch: string } {
  return { viewId: attachmentId, epoch: attachmentId };
}
