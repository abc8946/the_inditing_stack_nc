import * as vscode from "vscode";

interface Target {
  editor: vscode.TextEditor;
  selection: vscode.Selection;
}

/**
 * Remember the last real text editor and selection. Focusing the webview must
 * not lose that target, so this class only updates on editor events.
 */
export class TargetEditorTracker implements vscode.Disposable {
  private target: Target | null = null;
  private readonly disposables: vscode.Disposable[] = [];

  constructor() {
    const active = vscode.window.activeTextEditor;
    if (active) {
      this.remember(active, active.selection);
    }
    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor) {
          this.remember(editor, editor.selection);
        }
      }),
      vscode.window.onDidChangeTextEditorSelection((event) => {
        if (this.target?.editor === event.textEditor) {
          this.remember(event.textEditor, event.selections[0] ?? event.textEditor.selection);
        }
      }),
    );
  }

  remember(editor: vscode.TextEditor, selection: vscode.Selection = editor.selection): void {
    this.target = { editor, selection };
  }

  /** Resolve a usable target, preferring the last active one. */
  resolve(): Target | null {
    if (this.target && !this.target.editor.document.isClosed) {
      const current = this.findVisible(this.target.editor);
      if (current) {
        this.target = { editor: current, selection: this.target.selection };
        return this.target;
      }
    }

    const fallback = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0];
    if (!fallback) {
      return null;
    }
    this.remember(fallback, fallback.selection);
    return this.target;
  }

  private findVisible(editor: vscode.TextEditor): vscode.TextEditor | null {
    const uri = editor.document.uri.toString();
    return (
      vscode.window.visibleTextEditors.find(
        (candidate) =>
          candidate.document.uri.toString() === uri &&
          candidate.viewColumn === editor.viewColumn,
      ) ??
      vscode.window.visibleTextEditors.find(
        (candidate) => candidate.document.uri.toString() === uri,
      ) ??
      null
    );
  }

  async commit(text: string): Promise<boolean> {
    const target = this.resolve();
    if (!target) {
      return false;
    }

    const { editor, selection } = target;
    const startOffset = editor.document.offsetAt(selection.start);
    const inserted = await editor.edit((builder) => {
      builder.replace(selection, text);
    });
    if (!inserted) {
      return false;
    }

    // The write has succeeded at this point. Cursor/reveal updates are
    // best-effort: a failure there must not make the host treat the commit as
    // failed and keep a frame that was already written to the target.
    try {
      // VS Code normalizes inserted newlines to the document's EOL. On Windows
      // a logical "\n" becomes "\r\n", so adding text.length would land the
      // caret before the newline (line N instead of line N+1) and the next
      // out-of-stack would insert into the same line again.
      const documentEol =
        editor.document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
      const insertedLength = text.replace(/\r\n?|\n/g, documentEol).length;
      const endOffset = Math.min(
        startOffset + insertedLength,
        editor.document.getText().length,
      );
      const end = editor.document.positionAt(endOffset);
      const nextSelection = new vscode.Selection(end, end);
      editor.selection = nextSelection;
      editor.revealRange(
        new vscode.Range(end, end),
        vscode.TextEditorRevealType.InCenterIfOutsideViewport,
      );
      this.remember(editor, nextSelection);
    } catch (error) {
      console.warn("输入栈提交后的光标定位失败", error);
    }
    return true;
  }

  dispose(): void {
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.disposables.length = 0;
    this.target = null;
  }
}
