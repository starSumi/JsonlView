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
  private selected: object | undefined;
  private selectedUri: string | undefined;
  private activated: NativeEditor | undefined;
  private readonly editors = new Set<NativeEditor>();

  public register(viewId: string, uri: string, active: () => boolean,
    publish: (activation: NativeDocumentActivation) => void): { activation: () => NativeDocumentActivation; dispose: () => void } {
    const editor: NativeEditor = { uri, active, publish, activation: { version: 1, viewId, revision: 1 }, entered: false };
    this.editors.add(editor);
    return { activation: () => editor.activation, dispose: () => {
      this.editors.delete(editor);
      if (this.activated === editor) this.activated = undefined;
    } };
  }

  public observe(selected: object | undefined, nativeUri?: string): void {
    if (selected === undefined) return;
    if (this.selected !== selected || this.selectedUri !== nativeUri) {
      this.selected = selected;
      this.selectedUri = nativeUri;
      this.activated = undefined;
    }
    if (nativeUri === undefined) return;
    const editor = [...this.editors].find(candidate => candidate.uri === nativeUri && candidate.active());
    if (editor === undefined || this.activated === editor) return;
    this.activated = editor;
    if (editor.entered) editor.activation = { ...editor.activation, revision: editor.activation.revision + 1 };
    editor.entered = true;
    editor.publish(editor.activation);
  }
}
