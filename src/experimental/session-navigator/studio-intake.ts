import { lstat } from 'node:fs/promises';
import * as vscode from 'vscode';
import { createIntakeStatusReply, hasJsonlExtension, isSourceDropMessage, type IntakeStatusReply, type SourceDropMessage } from '@shared/contracts/intake';
import { rejectSourceAccess, validateLocalSourceUri, validatePastedJsonl } from './source-intake';
import { validateSourceSelection } from './source-selection-policy';
import type { MaterialView } from '@shared/contracts/materials';

/** Material lifecycle and provenance stay with the injected Host owner. */
export interface StudioIntakeCallbacks {
  openSourceReference(uri: vscode.Uri, origin: 'studio-drop' | 'studio-pick', signal: AbortSignal, isCurrent: () => boolean): Promise<StudioIntakeOutcome | boolean>;
  importText(text: string, signal: AbortSignal, isCurrent: () => boolean): Promise<StudioIntakeOutcome | boolean>;
}

export interface StudioIntakeOutcome {
  readonly accepted: boolean;
  readonly opened: boolean;
  readonly operationId?: string;
  readonly material?: MaterialView;
  readonly message?: string;
}

export interface StudioIntakeSourceActions {
  authorizeFile(uri: vscode.Uri, cancelled: () => boolean): Promise<boolean>;
  chooseFolder(signal: AbortSignal): Promise<void>;
}

/** Explicit intake only. URI imports never read or copy the source file. */
export async function runStudioIntake(message: SourceDropMessage, signal: AbortSignal, isCurrent: () => boolean,
  callbacks: StudioIntakeCallbacks, actions: StudioIntakeSourceActions): Promise<IntakeStatusReply> {
  const cancelled = (): boolean => signal.aborted || !isCurrent();
  const idle = (): IntakeStatusReply => createIntakeStatusReply('idle', 'No source was opened.');
  if (cancelled()) return idle();
  if (!isSourceDropMessage(message)) return createIntakeStatusReply('error', 'Invalid or oversized Studio intake.');
  if (message.type === 'resume-intake') return createIntakeStatusReply('error', 'The source selection is unavailable.');
  if (message.type === 'import-jsonl') {
    validatePastedJsonl(message.text);
    if (cancelled()) return idle();
    const result = asOutcome(await callbacks.importText(message.text, signal, () => !cancelled()));
    return result.accepted && !cancelled()
      ? withMaterial(createIntakeStatusReply('success', result.message ?? (result.opened
        ? 'Temporary material opened. Use Save As to keep an exact copy.' : 'Material was retained; opening it can be retried from History.'), true), result)
      : idle();
  }
  if (message.type === 'pick-folder') {
    await actions.chooseFolder(signal);
    return createIntakeStatusReply('idle', 'Folder selection finished. Source authorization is separate from opening a file.');
  }
  const selection = message.type === 'preview-uris'
    ? [vscode.Uri.parse(message.uris[0], true)]
    : await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
      openLabel: 'Use JSONL sources', filters: { 'JSONL / NDJSON': ['jsonl', 'ndjson'] } });
  if (selection === undefined || cancelled()) return idle();
  const canonical = await validateSourceSelection(selection, validateLocalSourceUri, cancelled);
  if (canonical === undefined || cancelled()) return idle();
  let opened = 0;
  for (const uri of canonical) {
    if (cancelled()) return idle();
    const details = await lstat(uri.fsPath).catch(rejectSourceAccess);
    if (cancelled()) return idle();
    if (!details.isFile() || details.isSymbolicLink() || !hasJsonlExtension(uri.fsPath)) {
      return createIntakeStatusReply('error', 'Choose a regular JSONL or NDJSON file.');
    }
    // File picker retains the existing explicit source-registration flow.
    // A dropped path is passed to the material access owner for authorization.
    if (message.type === 'pick-files' && !await actions.authorizeFile(uri, cancelled)) continue;
    if (cancelled()) return idle();
    const result = asOutcome(await callbacks.openSourceReference(uri, message.type === 'preview-uris' ? 'studio-drop' : 'studio-pick', signal, () => !cancelled()));
    if (result.accepted) opened += 1;
    if (result.material !== undefined) {
      return withMaterial(createIntakeStatusReply('success', result.message ?? (result.opened
        ? 'Original source imported and opened. Provenance and Save As are available in Material History.'
        : 'Original source was imported, but could not be opened. Retry from Material History.'), true), result);
    }
  }
  return opened > 0 && !cancelled()
    ? createIntakeStatusReply('success', 'Opened the original source. Import provenance and Save As are available in its material details.') : idle();
}

function asOutcome(value: StudioIntakeOutcome | boolean): StudioIntakeOutcome {
  return typeof value === 'boolean' ? { accepted: value, opened: value } : value;
}

function withMaterial(reply: IntakeStatusReply, outcome: StudioIntakeOutcome): IntakeStatusReply {
  if (outcome.material === undefined || outcome.operationId === undefined) return reply;
  return { ...reply, material: outcome.material, operationId: outcome.operationId };
}
