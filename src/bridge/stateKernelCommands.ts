import type { CommitResult, StateRuntime } from "../kernel";
import type { KernelCommand } from "../ui/formal/bridge/kernelClient";

export interface AppliedStateCommand {
  /** Present when press-enter committed the frame. */
  commit?: CommitResult;
}

function arrowKey(direction: -1 | 1): "ArrowLeft" | "ArrowRight" {
  return direction < 0 ? "ArrowLeft" : "ArrowRight";
}

/**
 * Compatibility mapping from the existing serializable UI commands to the new
 * StateRuntime. Commands whose kernel capability is not implemented yet throw
 * explicitly instead of being silently ignored.
 */
export function applyStateKernelCommand(
  runtime: StateRuntime,
  command: KernelCommand,
): AppliedStateCommand {
  switch (command.type) {
    case "adopt-text": {
      const result = runtime.adoptTextFromUI(command.text, command.start, command.end);
      if (!result.adopted) {
        throw new Error(`adopt-text rejected: ${result.reason}`);
      }
      return {};
    }
    case "set-selection":
      runtime.setSelectionFromUI(
        command.start,
        command.end,
        command.focusAtStart ?? false,
      );
      return {};
    case "mouse-press":
      runtime.dispatch({ kind: "mouse-press", position: command.position });
      return {};
    case "move": {
      runtime.dispatch({
        kind: "key-press",
        key: arrowKey(command.direction),
        extend: command.extend,
      });
      return {};
    }
    case "move-unit":
      runtime.moveByUnit(command.unit, command.direction, command.extend);
      return {};
    case "grab-move":
      runtime.grabMove(command.direction);
      return {};
    case "window-range-overwrite":
      runtime.windowRangeOverwrite(command.direction);
      return {};
    case "insert-text": {
      if (command.text.length === 0) {
        return {};
      }
      const report = runtime.dispatch({ kind: "text-input", text: command.text });
      if (report.handledBy === null) {
        throw new Error("insert-text is not supported in the current state");
      }
      return {};
    }
    case "delete-backward":
      runtime.dispatch({ kind: "key-press", key: "Backspace" });
      return {};
    case "delete-left-neighbor":
      runtime.deleteLeftNeighborCharacter();
      return {};
    case "delete-forward":
      runtime.dispatch({ kind: "key-press", key: "Delete" });
      return {};
    case "press-enter": {
      const previous = runtime.lastCommit;
      runtime.dispatch({ kind: "key-press", key: "Enter" });
      if (runtime.lastCommit !== null && runtime.lastCommit !== previous) {
        return { commit: runtime.lastCommit };
      }
      return {};
    }
    case "press-space": {
      const report = runtime.dispatch({ kind: "key-press", key: "Space" });
      if (report.handledBy === null) {
        throw new Error("press-space is not supported in the current state");
      }
      return {};
    }
    case "undo":
      runtime.undo();
      return {};
    case "redo":
      runtime.redo();
      return {};
    case "undo-last-auto-replacement":
      runtime.undoLastAutoReplacement();
      return {};
    case "select-next-candidate":
      runtime.selectNextCandidate();
      return {};
    case "select-previous-candidate":
      runtime.selectPreviousCandidate();
      return {};
    case "focus-match":
      runtime.focusMatch(command.matchId);
      return {};
    case "choose-candidate":
      runtime.chooseCandidate(command.matchId, command.targetIndex);
      return {};
    case "dismiss-match":
      runtime.dismissMatch(command.matchId);
      return {};
    case "cycle-default-pronoun":
      runtime.cycleDefaultPronoun();
      return {};
    case "cycle-alias-default":
      runtime.cycleAliasDefault(command.aliasKey);
      return {};
    case "set-pinned-aliases":
      runtime.setPinnedAliases(command.aliases);
      return {};
    case "set-bubble-layout":
      runtime.setBubbleLayout(command.layout);
      return {};
    case "set-implicit-matches-enabled":
      runtime.setImplicitMatchesEnabled(command.enabled);
      return {};
    case "set-high-miss-auto-replace-enabled":
      runtime.setHighMissAutoReplaceEnabled(command.enabled);
      return {};
    case "set-bubble-entry-enabled":
      runtime.setBubbleEntryEnabled(command.identity, command.enabled);
      return {};
    case "persist-alias-default":
      runtime.persistAliasDefault();
      return {};
    case "set-config":
      runtime.setConfig(command.config);
      return {};
    case "confirm-replacement":
      runtime.confirmReplacement();
      return {};
    case "right-click-match":
      runtime.rightClickMatch(command.matchId);
      return {};
    case "clear-frame":
      if (!runtime.clearFrame()) {
        throw new Error("clear-frame is refused while a commit is pending");
      }
      return {};
    case "set-error-mode":
      runtime.setErrorMode(command.mode);
      return {};
    case "set-append-trailing-newline":
      runtime.setAppendTrailingNewline(command.enabled);
      return {};
    case "set-backspace-suite":
      runtime.setBackspaceSuite(command.suite);
      return {};
    case "set-backspace-inverted":
      runtime.setBackspaceInverted(command.enabled);
      return {};
    case "leave-fence":
      runtime.leaveFence();
      return {};
    case "set-edit-mode":
      runtime.setEditMode(command.mode);
      return {};
  }
}
