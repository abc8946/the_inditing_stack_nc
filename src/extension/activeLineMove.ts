import * as vscode from "vscode";
import type { TargetEditorTracker } from "./targetEditorTracker";

export interface ActiveLineMoveResult {
  moved: boolean;
  reason?: "no-target" | "empty-line";
}

/**
 * V2 Alt+Up/Down: delegate to VS Code's native move-current-line command on
 * the last real target editor. The webview keeps focus (preserveFocus), so
 * executing the command must not pull the user's caret into the editor.
 *
 * The target line must be non-empty; an empty line is a no-op. This mirrors
 * the agreed "current line non-empty" trigger while leaving native selection,
 * undo and line semantics to VS Code itself.
 */
export async function moveActiveLineInEditor(
  tracker: TargetEditorTracker,
  direction: -1 | 1,
): Promise<ActiveLineMoveResult> {
  const target = tracker.resolve();
  if (!target) {
    return { moved: false, reason: "no-target" };
  }
  const targetEditor = target.editor;
  const activeLine = targetEditor.document.lineAt(target.selection.active.line);
  if (activeLine.text.length === 0) {
    return { moved: false, reason: "empty-line" };
  }

  // Make the remembered target editor the active editor without taking focus
  // from the input-stack webview. The native command then behaves exactly as
  // if that editor were the focused editor at the moment of the shortcut.
  const editor = await vscode.window.showTextDocument(targetEditor.document, {
    viewColumn: targetEditor.viewColumn,
    preserveFocus: true,
    preview: false,
  });
  editor.selection = target.selection;
  await vscode.commands.executeCommand(
    direction < 0
      ? "editor.action.moveLinesUpAction"
      : "editor.action.moveLinesDownAction",
  );
  // Keep the remembered target selection in sync immediately; VS Code's
  // selection event will also update the tracker asynchronously.
  tracker.remember(editor, editor.selection);
  return { moved: true };
}

/**
 * V12 Up/Down pass-through: move (or extend selection) in the remembered
 * target editor with VS Code's native cursor commands. No kernel text/state
 * is touched and focus stays in the input-stack webview.
 */
export async function moveTargetCursorInEditor(
  tracker: TargetEditorTracker,
  direction: -1 | 1,
  select: boolean,
): Promise<ActiveLineMoveResult> {
  const target = tracker.resolve();
  if (!target) {
    return { moved: false, reason: "no-target" };
  }
  const targetEditor = target.editor;
  const editor = await vscode.window.showTextDocument(targetEditor.document, {
    viewColumn: targetEditor.viewColumn,
    preserveFocus: true,
    preview: false,
  });
  editor.selection = target.selection;
  const command = select
    ? direction < 0
      ? "cursorUpSelect"
      : "cursorDownSelect"
    : direction < 0
      ? "cursorUp"
      : "cursorDown";
  await vscode.commands.executeCommand(command);
  tracker.remember(editor, editor.selection);
  return { moved: true };
}
