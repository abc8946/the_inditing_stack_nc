import { handled, handoff, unhandled, type EventHandler } from "./eventDispatcher";
import type { EventDispatcher } from "./eventDispatcher";
import type { ElementFocus, StateEvent, StateRuntime } from "./stateRuntime";

/** Fixed priority bands from the event-dispatcher design. */
export const STATE_HANDLER_PRIORITY = {
  tailSentinel: 0,
  windowFenceControl: 1,
  activeContainer: 2,
  tDefault: 3,
} as const;

export const STATE_HANDLER_IDS = {
  tailSentinel: "state.tail-sentinel",
  windowFenceControl: "state.window-fence-control",
  activeContainer: "state.active-container",
  tDefault: "state.t-default",
} as const;

function findTokenFocusAt(runtime: StateRuntime, position: number): ElementFocus | null {
  const focus = runtime.findFocusAtPosition(position);
  if (!focus) {
    return null;
  }
  return focus.container.elements[focus.elementIndex]?.kind === "token" ? focus : null;
}

export function createTailSentinelHandler(): EventHandler<StateEvent, StateRuntime> {
  return {
    id: STATE_HANDLER_IDS.tailSentinel,
    name: "state.tail-sentinel",
    priority: STATE_HANDLER_PRIORITY.tailSentinel,
    active: false,
    handle(runtime, event) {
      if (runtime.mode !== "T" || !runtime.tailSentinel) {
        return unhandled();
      }
      if (runtime.cursor !== runtime.text.length) {
        return unhandled();
      }
      if (runtime.settings.editMode === "character" && event.kind === "text-input") {
        return unhandled();
      }
      if (runtime.activeFence) {
        return handoff(STATE_HANDLER_IDS.windowFenceControl);
      }
      if (event.kind === "key-press" && event.key === "Enter") {
        if (runtime.selectionAnchor !== null) {
          // A selection is not a clean tail: the first Enter only returns to
          // the frame end with a collapsed caret.
          runtime.setSelection(runtime.text.length, runtime.text.length);
          return handled();
        }
        runtime.beginEnterCommit();
        return handled();
      }
      if (event.kind === "text-input") {
        return runtime.useTailSentinel() ? handled() : unhandled();
      }
      return unhandled();
    },
  };
}

export function createWindowFenceControlHandler(): EventHandler<StateEvent, StateRuntime> {
  return {
    id: STATE_HANDLER_IDS.windowFenceControl,
    name: "state.window-fence-control",
    priority: STATE_HANDLER_PRIORITY.windowFenceControl,
    active: false,
    handle(runtime, event) {
      if (!runtime.activeFence) {
        return unhandled();
      }
      if (event.kind !== "key-press") {
        return unhandled();
      }
      if (event.key === "Space") {
        if (runtime.openFence) {
          return runtime.openWindowFromFence() ? handled() : unhandled();
        }
        if (runtime.activeFence?.lifecycle === "window") {
          runtime.autoReplaceInWindow();
          return runtime.finalizeFence(false) ? handled() : unhandled();
        }
        return unhandled();
      }
      if (event.key === "Enter") {
        return runtime.finalizeFence() ? handled() : unhandled();
      }
      return unhandled();
    },
  };
}

export function createActiveContainerHandler(): EventHandler<StateEvent, StateRuntime> {
  return {
    id: STATE_HANDLER_IDS.activeContainer,
    name: "state.active-container",
    priority: STATE_HANDLER_PRIORITY.activeContainer,
    active: false,
    handle(runtime, event) {
      if (runtime.settings.editMode === "character") {
        return handleCharacterEvent(runtime, event);
      }
      if (runtime.mode !== "E" || !runtime.active) {
        return unhandled();
      }
      if (event.kind === "text-input") {
        return runtime.insertTextInFocus(event.text) ? handled() : unhandled();
      }
      if (event.kind === "key-press") {
        if (event.key === "Backspace") {
          if (runtime.startWindowOverwrite()) {
            return handled();
          }
          if (
            runtime.settings.errorMode === "high" &&
            runtime.settings.backspaceSuite !== "character" &&
            runtime.selectionAnchor === null &&
            runtime.cursor > 0
          ) {
            // Backspace suite is independent of edit mode: token-boundary and
            // range-overwrite fallback use tokenizer token units even inside E.
            return runtime.deleteBackwardInHighMissUnit()
              ? handled()
              : unhandled();
          }
          if (runtime.shouldLeaveEditTokenOnDelete(-1)) {
            // Leaving the visual token at its left edge: enter T and let the
            // T deletion path handle the same Backspace key.
            runtime.exitToT("backspace");
            return handoff(STATE_HANDLER_IDS.tDefault);
          }
          if (runtime.deleteBackwardInFocus()) {
            return handled();
          }
          runtime.exitToT("backspace");
          return handoff(STATE_HANDLER_IDS.tDefault);
        }
        if (event.key === "Delete") {
          if (runtime.shouldLeaveEditTokenOnDelete(1)) {
            runtime.exitToT("delete");
            return handoff(STATE_HANDLER_IDS.tDefault);
          }
          if (runtime.deleteForwardInFocus()) {
            return handled();
          }
          runtime.exitToT("delete");
          return handoff(STATE_HANDLER_IDS.tDefault);
        }
        if (event.key === "ArrowLeft") {
          if (runtime.windowY1Active()) {
            runtime.moveWindowBoundary(-1);
            return handled();
          }
          if (runtime.moveCursorInFocus(-1, event.extend === true)) {
            return handled();
          }
          runtime.exitToT("arrow");
          return handoff(STATE_HANDLER_IDS.tDefault);
        }
        if (event.key === "ArrowRight") {
          if (runtime.windowY1Active()) {
            runtime.moveWindowBoundary(1);
            return handled();
          }
          if (runtime.moveCursorInFocus(1, event.extend === true)) {
            return handled();
          }
          runtime.exitToT("arrow");
          return handoff(STATE_HANDLER_IDS.tDefault);
        }
        if (event.key === "Space") {
          if (runtime.tailSentinel === null && !runtime.activeFence) {
            return runtime.insertTextInFocus(" ") ? handled() : unhandled();
          }
          return unhandled();
        }
        if (event.key === "Enter") {
          if (
            runtime.cursor === runtime.text.length &&
            runtime.selectionAnchor === null &&
            runtime.activeFence === null
          ) {
            // One Enter commits at a clean tail; no extra E-exit press.
            runtime.beginEnterCommit();
            return handled();
          }
          runtime.exitToT("explicit");
          runtime.setSelection(runtime.text.length, runtime.text.length);
          return handled();
        }
        return unhandled();
      }
      if (event.kind !== "mouse-press") {
        return unhandled();
      }

      const exited = runtime.mousePress(event.position);
      if (exited) {
        // The same mouse event is handed to T after the E→T exit.
        return handoff(STATE_HANDLER_IDS.tDefault);
      }
      return handled();
    },
  };
}

export function createTDefaultHandler(): EventHandler<StateEvent, StateRuntime> {
  return {
    id: STATE_HANDLER_IDS.tDefault,
    name: "state.t-default",
    priority: STATE_HANDLER_PRIORITY.tDefault,
    active: true,
    handle(runtime, event) {
      if (runtime.mode !== "T") {
        return unhandled();
      }
      if (runtime.settings.editMode === "character") {
        return unhandled();
      }
      if (event.kind === "key-press" && event.key === "Enter") {
        if (runtime.cursor === runtime.text.length) {
          if (runtime.selectionAnchor !== null) {
            // A selection is not a clean tail: collapse at the frame end only.
            runtime.setSelection(runtime.text.length, runtime.text.length);
            return handled();
          }
          // Clean tail in T (including an empty frame): one Enter commits, or
          // requests a newline for an empty frame. High-miss frames without a
          // sentinel are not reachable here in normal operation.
          runtime.beginEnterCommit();
          return handled();
        }
        // Enter away from the frame end is simply "return to the tail to keep
        // typing"; it does not commit.
        runtime.setSelection(runtime.text.length, runtime.text.length);
        return handled();
      }
      if (event.kind === "key-press" && event.key === "ArrowLeft") {
        if (runtime.windowY1Active()) {
          runtime.moveWindowBoundary(-1);
          return handled();
        }
        if (event.extend !== true && runtime.exitWindowByLeftArrow()) {
          return handled();
        }
        return runtime.moveCursorInT(-1, event.extend === true) ? handled() : unhandled();
      }
      if (event.kind === "key-press" && event.key === "ArrowRight") {
        if (runtime.windowY1Active()) {
          runtime.moveWindowBoundary(1);
          return handled();
        }
        return runtime.moveCursorInT(1, event.extend === true) ? handled() : unhandled();
      }
      if (event.kind === "key-press" && event.key === "Backspace") {
        return runtime.deleteBackwardInT() ? handled() : unhandled();
      }
      if (event.kind === "key-press" && event.key === "Delete") {
        return runtime.deleteForwardInT() ? handled() : unhandled();
      }
      if (event.kind === "key-press" && event.key === "Space") {
        // Low/normal mode Space is ordinary text input; high-miss Space is a
        // window gate and must not insert a space.
        return runtime.tailSentinel === null
          ? handleTTextInput(runtime, " ")
          : unhandled();
      }
      if (event.kind === "mouse-press") {
        const focus = findTokenFocusAt(runtime, event.position);
        if (!focus) {
          return unhandled();
        }
        runtime.enterE(focus.container, focus.elementIndex, "mouse");
        return handled();
      }
      if (event.kind === "text-input") {
        return handleTTextInput(runtime, event.text);
      }
      return unhandled();
    },
  };
}

function handleCharacterEvent(
  runtime: StateRuntime,
  event: StateEvent,
): ReturnType<typeof handled> {
  if (event.kind === "mouse-press") {
    runtime.setCursorFromMouse(event.position);
    return handled();
  }
  if (event.kind === "text-input") {
    if (
      runtime.settings.errorMode === "high" &&
      runtime.tailSentinel !== null &&
      !runtime.activeFence &&
      runtime.cursor === runtime.text.length
    ) {
      // Character mode still participates in high-miss auto-fencing.
      runtime.useTailSentinel();
    }
    return runtime.insertTextInCharacterMode(event.text) ? handled() : unhandled();
  }
  if (event.kind !== "key-press") {
    return unhandled();
  }

  if (event.key === "ArrowLeft") {
    if (runtime.windowY1Active()) {
      runtime.moveWindowBoundary(-1);
      return handled();
    }
    return runtime.moveCursorInCharacter(-1, event.extend === true)
      ? handled()
      : unhandled();
  }
  if (event.key === "ArrowRight") {
    if (runtime.windowY1Active()) {
      runtime.moveWindowBoundary(1);
      return handled();
    }
    return runtime.moveCursorInCharacter(1, event.extend === true)
      ? handled()
      : unhandled();
  }
  if (event.key === "Backspace") {
    if (runtime.startWindowOverwrite()) {
      return handled();
    }
    if (
      runtime.settings.errorMode === "high" &&
      runtime.settings.backspaceSuite === "token-boundary" &&
      runtime.selectionAnchor === null &&
      runtime.cursor > 0
    ) {
      // Character edit mode does not override the Backspace suite: the
      // character tool is selected explicitly via backspaceSuite=character.
      return runtime.deleteBackwardInHighMissUnit() ? handled() : unhandled();
    }
    return runtime.deleteBackwardInCharacterMode() ? handled() : unhandled();
  }
  if (event.key === "Delete") {
    return runtime.deleteForwardInCharacterMode() ? handled() : unhandled();
  }
  if (event.key === "Space") {
    return runtime.tailSentinel === null && !runtime.activeFence
      ? runtime.insertTextInCharacterMode(" ")
        ? handled()
        : unhandled()
      : unhandled();
  }
  if (event.key === "Enter") {
    if (runtime.activeFence || runtime.mode !== "T") {
      return unhandled();
    }
    if (
      runtime.cursor !== runtime.text.length ||
      runtime.selectionAnchor !== null
    ) {
      // Not a clean tail: Enter only returns to the frame end, collapsing a
      // selection; the next clean-tail Enter commits.
      runtime.setSelection(runtime.text.length, runtime.text.length);
      return handled();
    }
    runtime.beginEnterCommit();
    return handled();
  }
  return unhandled();
}

function handleTTextInput(runtime: StateRuntime, text: string): ReturnType<typeof handled> {
  if (text.length === 0) {
    return unhandled();
  }

  const focus = runtime.findFocusAtPosition(runtime.cursor);
  if (!focus) {
    if (runtime.activeFence) {
      // T text entry at a fence/window tail enters E inside the existing
      // fence/window instead of creating a container outside it.
      if (runtime.cursor !== runtime.text.length) {
        return unhandled();
      }
      return runtime.insertTextAtWindowTail(text) ? handled() : unhandled();
    }
    // Normal-mode T text entry at the frame tail creates a new token container.
    if (runtime.cursor !== runtime.text.length) {
      return unhandled();
    }
    const container = runtime.createTokenContainerAtTail();
    runtime.enterE(container, 0, "text-input");
    runtime.insertTextInFocus(text);
    return handled();
  }

  const action = runtime.enterE(focus.container, focus.elementIndex, "text-input");
  if (action === "replace-focused-element") {
    runtime.deleteFocusedElementText();
  }
  runtime.insertTextInFocus(text);
  return handled();
}

/**
 * Register the currently implemented handlers.
 *
 * The priority slots/IDs are fixed for the target dispatcher; more window
 * semantics can be filled in without changing this public structure.
 */
export function registerStateMachineHandlers(
  dispatcher: EventDispatcher<StateEvent, StateRuntime>,
): void {
  dispatcher.register(createTailSentinelHandler());
  dispatcher.register(createWindowFenceControlHandler());
  dispatcher.register(createActiveContainerHandler());
  dispatcher.register(createTDefaultHandler());
}
