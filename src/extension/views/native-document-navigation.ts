import type { NativeDocumentActivation } from '@shared/contracts/native-document-navigation';

interface NativeEditor {
  readonly uri: string;
  readonly active: () => boolean;
  readonly publish: (activation: NativeDocumentActivation) => void;
  activation: NativeDocumentActivation;
  entered: boolean;
}

/** Tracks the selected VS Code Tab identity, which survives focus/visibility changes. */
export class NativeDocumentNavigation {
  private readonly defaultGroup = {};
  private readonly selectionByGroup = new WeakMap<object, { tab: object; uri: string | undefined; viewId?: string }>();
  private readonly editors = new Set<NativeEditor>();

  public register(viewId: string, uri: string, active: () => boolean,
    publish: (activation: NativeDocumentActivation) => void): { activation: () => NativeDocumentActivation; dispose: () => void } {
    const editor: NativeEditor = { uri, active, publish, activation: { version: 1, viewId, revision: 1 }, entered: false };
    this.editors.add(editor);
    return { activation: () => editor.activation, dispose: () => { this.editors.delete(editor); } };
  }

  public observe(selected: object | undefined, nativeUri?: string, group = this.defaultGroup): void {
    if (selected === undefined) return;
    let selection = this.selectionByGroup.get(group);
    if (selection?.tab !== selected || selection.uri !== nativeUri) {
      selection = { tab: selected, uri: nativeUri };
      this.selectionByGroup.set(group, selection);
    }
    if (nativeUri === undefined) return;
    const editor = [...this.editors].find(candidate => candidate.uri === nativeUri && candidate.active());
    if (editor === undefined || selection.viewId === editor.activation.viewId) return;
    selection.viewId = editor.activation.viewId;
    if (editor.entered) editor.activation = { ...editor.activation, revision: editor.activation.revision + 1 };
    editor.entered = true;
    editor.publish(editor.activation);
  }
}
