import type { CommitResult, InputStackSession } from "../kernel";
import type { KernelCommand } from "../ui/formal/bridge/kernelClient";

export interface AppliedKernelCommand {
  /** Present only when press-enter committed the frame. */
  commit?: CommitResult;
}

/**
 * Translate serializable UI commands into the public kernel API. Both the
 * browser dev client and the VS Code host use this mapping so their behavior
 * cannot drift.
 */
export function applyKernelCommand(
  session: InputStackSession,
  command: KernelCommand,
): AppliedKernelCommand {
  switch (command.type) {
    case "adopt-text":
      session.adoptTextFromUI(command.text, command.start, command.end);
      break;
    case "set-selection":
      session.setSelection(command.start, command.end, command.focusAtStart ?? false);
      break;
    case "mouse-press":
      // Legacy InputStackSession has no separate E/T click event; selection is
      // still delivered by the following set-selection command.
      break;
    case "move":
      session.moveCursor(command.direction, command.extend);
      break;
    case "insert-text":
      session.insertText(command.text);
      break;
    case "delete-backward":
      session.deleteBackward();
      break;
    case "delete-forward":
      session.deleteForward();
      break;
    case "select-next-candidate":
      session.selectNextCandidate();
      break;
    case "confirm-replacement":
      session.confirmReplacement();
      break;
    case "right-click-match":
      session.rightClickMatch(command.matchId);
      break;
    case "persist-alias-default":
      session.persistAliasDefault();
      break;
    case "press-enter": {
      const result = session.pressEnter();
      if (result.kind === "commit") {
        return { commit: result.commit };
      }
      break;
    }
    case "press-space":
      session.pressSpace();
      break;
    case "leave-fence":
      session.leaveFence();
      break;
    case "undo":
      session.undo();
      break;
    case "redo":
      session.redo();
      break;
    case "clear-frame":
      session.clearFrame();
      break;
    case "set-error-mode":
      session.setErrorMode(command.mode);
      break;
    case "set-edit-mode":
      session.setEditMode(command.mode);
      break;
    case "set-backspace-suite":
      session.setBackspaceSuite(command.suite);
      break;
    case "set-append-trailing-newline":
      session.setAppendTrailingNewline(command.enabled);
      break;
    case "set-config":
      session.setConfig(command.config);
      break;
  }
  return {};
}
