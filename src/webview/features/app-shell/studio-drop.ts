import { JSONL_EXTENSION_PATTERN, INTAKE_PROTOCOL_VERSION, isSourceDropMessage, SOURCE_INTAKE_MAX_BYTES,
  SOURCE_INTAKE_MAX_URI_LENGTH, SOURCE_INTAKE_MAX_URI_LIST_CHARS, type SourceDropMessage } from '@shared/contracts/intake';

export type StudioDropTransfer = Pick<DataTransfer, 'types' | 'files' | 'getData'>;

export function isStudioSourceDrag(transfer: Pick<DataTransfer, 'types'> | null): boolean {
  return transfer !== null && Array.from(transfer.types).some((type) => ['files', 'text/uri-list'].includes(type.toLowerCase()));
}

export function receiveStudioImportDrag(event: { readonly dataTransfer: DataTransfer; preventDefault(): void; stopPropagation(): void }): boolean {
  if (event.dataTransfer.types.includes('application/x-jsonlview-workspace-tab') || !isStudioSourceDrag(event.dataTransfer)) return false;
  event.preventDefault();
  event.stopPropagation();
  event.dataTransfer.dropEffect = 'copy';
  return true;
}

function validatedFileUri(raw: string): string {
  if (raw.length > SOURCE_INTAKE_MAX_URI_LENGTH) throw new Error('The source path is too long. Use Choose files.');
  let uri: URL;
  try { uri = new URL(raw); } catch { throw new Error('The dropped source path is invalid. Use Choose files.'); }
  if (uri.protocol !== 'file:' || (uri.hostname !== '' && uri.hostname !== 'localhost') || uri.search || uri.hash) {
    throw new Error('Drop a local JSONL / NDJSON file, or use Choose files.');
  }
  let path: string;
  try { path = decodeURIComponent(uri.pathname); } catch { throw new Error('The dropped source path is invalid. Use Choose files.'); }
  if (!JSONL_EXTENSION_PATTERN.test(path) || /[\u0000-\u001f]/u.test(path)) throw new Error('Choose one JSONL / NDJSON file.');
  return uri.href;
}

/** Electron may supply File.path. Browsers omit it, so bounded inline fallback is explicit. */
export function studioLocalFileUri(path: string): string {
  const normalized = path.replaceAll('\\', '/');
  if (!/^(?:[A-Za-z]:\/|\/(?!\/))/u.test(normalized)) throw new Error('The dropped source path is not local. Use Choose files.');
  const uri = new URL('file:///');
  uri.pathname = normalized.startsWith('/') ? normalized : `/${normalized}`;
  return validatedFileUri(uri.href);
}

export async function resolveStudioDrop(transfer: StudioDropTransfer, requireUsableAdvertisedUri = false): Promise<SourceDropMessage> {
  const files = Array.from(transfer.files);
  if (files.length > 1) throw new Error('Drop one JSONL / NDJSON file at a time.');
  const rawUris = transfer.getData('text/uri-list');
  if (rawUris.length > SOURCE_INTAKE_MAX_URI_LIST_CHARS) throw new Error('The dropped source list is too large. Use Choose files.');
  const uris = rawUris.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  if (uris.length > 1) throw new Error('Drop one JSONL / NDJSON file at a time.');
  if (uris.length === 1) return { intakeProtocolVersion: INTAKE_PROTOCOL_VERSION, type: 'preview-uris', uris: [validatedFileUri(uris[0]!)] };
  if (requireUsableAdvertisedUri && (rawUris.length > 0 || Array.from(transfer.types).some(type => type.toLowerCase() === 'text/uri-list'))) {
    throw new Error('The dropped source path is unavailable. Use Add files to select the original file.');
  }
  const file = files[0];
  if (!file || !JSONL_EXTENSION_PATTERN.test(file.name)) throw new Error('Choose one JSONL / NDJSON file.');
  const localPath = (file as File & { path?: string }).path;
  if (localPath) return { intakeProtocolVersion: INTAKE_PROTOCOL_VERSION, type: 'preview-uris', uris: [studioLocalFileUri(localPath)] };
  if (file.size > SOURCE_INTAKE_MAX_BYTES) {
    throw new Error('This browser did not provide a local source path. Use Choose files for files larger than 1 MiB.');
  }
  const bytes = await file.slice(0, SOURCE_INTAKE_MAX_BYTES + 1).arrayBuffer();
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new Error('The dropped source is not valid UTF-8. Use Choose files to inspect the original source.'); }
  const message = { intakeProtocolVersion: INTAKE_PROTOCOL_VERSION, type: 'import-jsonl' as const, text };
  if (!isSourceDropMessage(message)) throw new Error('Inline previews are limited to 1 MiB. Use Choose files.');
  return message;
}
