/** The draft stays in its own editor state; it never enters navigation tickets. */
export const STUDIO_IMPORT_DRAFT_MAX_BYTES = 64 * 1024;
export function restoreStudioImportDraft(value: unknown): string {
  return typeof value === 'string' && value.length <= STUDIO_IMPORT_DRAFT_MAX_BYTES
    && new TextEncoder().encode(value).byteLength <= STUDIO_IMPORT_DRAFT_MAX_BYTES ? value : '';
}
