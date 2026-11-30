import { SOURCE_INTAKE_MAX_BYTES, SOURCE_INTAKE_MAX_RECORDS } from './intake';

export type StudioImportTextError = 'empty' | 'invalid-unicode' | 'too-large' | 'too-many-records' | 'blank-line' | 'invalid-json';
export type StudioImportTextFailure = { readonly code: StudioImportTextError; readonly line?: number };

export function isStudioImportTextFailure(value: unknown): value is StudioImportTextFailure {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || !('code' in value)) return false;
  if (value.code === 'blank-line' || value.code === 'invalid-json') {
    return Object.keys(value).length === 2 && 'line' in value && typeof value.line === 'number'
      && Number.isSafeInteger(value.line) && value.line > 0 && value.line <= SOURCE_INTAKE_MAX_RECORDS;
  }
  return Object.keys(value).length === 1 && ['empty', 'invalid-unicode', 'too-large', 'too-many-records'].some(code => code === value.code);
}

export function checkStudioImportText(text: string):
  | { readonly ok: true; readonly bytes: number; readonly records: number; readonly samples: readonly string[] }
  | { readonly ok: false; readonly code: StudioImportTextError; readonly line?: number } {
  if (!text.length) return { ok: false, code: 'empty' };
  if (text.length > SOURCE_INTAKE_MAX_BYTES) return { ok: false, code: 'too-large' };
  const encoded = new TextEncoder().encode(text);
  if (encoded.byteLength > SOURCE_INTAKE_MAX_BYTES) return { ok: false, code: 'too-large' };
  if (new TextDecoder('utf-8', { ignoreBOM: true }).decode(encoded) !== text) return { ok: false, code: 'invalid-unicode' };
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  if (lines.length > SOURCE_INTAKE_MAX_RECORDS) return { ok: false, code: 'too-many-records' };
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) return { ok: false, code: 'blank-line', line: index + 1 };
    try { JSON.parse(line); }
    catch { return { ok: false, code: 'invalid-json', line: index + 1 }; }
  }
  return { ok: true, bytes: encoded.byteLength, records: lines.length, samples: lines.slice(0, 3).map(line => line.length > 512 ? `${line.slice(0, 511)}…` : line) };
}

export function studioImportTextError(result: { readonly code: StudioImportTextError; readonly line?: number }): string {
  switch (result.code) {
    case 'empty': return 'Paste at least one JSON record.';
    case 'invalid-unicode': return 'JSONL must contain valid Unicode text.';
    case 'too-large': return 'JSONL preview is limited to 1 MiB. Choose Files to open a larger local source.';
    case 'too-many-records': return 'JSONL preview is limited to 10,000 records.';
    case 'blank-line': return `Line ${String(result.line)} is blank. Every JSONL line must contain a JSON value.`;
    case 'invalid-json': return `Line ${String(result.line)} is not valid JSON.`;
  }
}
