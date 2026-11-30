import { createHash } from 'node:crypto';
import type { MaterialResult } from '@application/materials';

export const MANAGED_PASTE_MAX_BYTES = 1024 * 1024;
export const MANAGED_PASTE_MAX_ROWS = 10_000;

export interface ValidatedManagedPaste {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly rowCount: number;
}

/** Validate without normalizing the bytes that will be retained or copied. */
export function validateManagedPaste(text: string): MaterialResult<ValidatedManagedPaste> {
  if (typeof text !== 'string' || text.length === 0 || text.length > MANAGED_PASTE_MAX_BYTES) return { ok: false, code: 'invalid-input' };
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.byteLength > MANAGED_PASTE_MAX_BYTES) return { ok: false, code: 'capacity' };
  // Buffer replacement of an unpaired UTF-16 surrogate would change input bytes.
  if (bytes.toString('utf8') !== text) return { ok: false, code: 'invalid-input' };
  const rows = text.replace(/^\uFEFF/u, '').split('\n');
  if (rows[rows.length - 1] === '') rows.pop();
  if (rows.length > MANAGED_PASTE_MAX_ROWS) return { ok: false, code: 'capacity' };
  try {
    for (const row of rows) {
      if (row.trim().length === 0) return { ok: false, code: 'invalid-input' };
      JSON.parse(row);
    }
  } catch { return { ok: false, code: 'invalid-input' }; }
  return { ok: true, value: { bytes, sha256: createHash('sha256').update(bytes).digest('hex'), rowCount: rows.length } };
}
