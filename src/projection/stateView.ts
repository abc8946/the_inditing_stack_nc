import {
  findMarkers,
  tokenizeText,
  type Gap,
  type MarkerInfo,
  type SessionState,
  type StateRuntime,
  type Token,
} from "../kernel";
import type { FormalView } from "./formalView";

/**
 * Compatibility projection from the new StateRuntime to the existing FormalView
 * shape. It exposes only facts the new kernel already has; scanning matches,
 * candidates, markers and undo history stay empty until their phases land.
 */
export function createStateFormalView(
  runtime: StateRuntime,
  revision = 0,
): FormalView {
  const tokens: Token[] = [];
  const gaps: Gap[] = [];
  const markers: MarkerInfo[] = findMarkers(runtime.text);

  // In ordinary token-mode E, runtime tokenization stays frozen (the focused
  // element must not be rebuilt mid-edit), but the formal UI should still show
  // live token/protection underlines as the user types. Project the current
  // text through the same tokenizer for display; the actual containers are
  // rebuilt by the normal retokenize-on-exit path. Fence/window E and
  // multi-element group E keep their frozen container projection.
  const liveProjection =
    runtime.mode === "E" &&
    runtime.activeFence === null &&
    runtime.settings.editMode === "token" &&
    runtime.settings.retokenizeOnExit &&
    runtime.active?.kind === "token";

  if (liveProjection) {
    const live = tokenizeText(runtime.text, {
      errorMode: runtime.settings.errorMode,
      cursor: runtime.cursor,
      protectCount: runtime.settings.protectCount,
      protectAnchor: "tail",
    });
    for (const token of live.tokens) {
      tokens.push({
        start: token.start,
        end: token.end,
        text: runtime.text.slice(token.start, token.end),
        forcedByProtection: token.forcedByProtection,
      });
    }
    for (const gap of live.gaps) {
      gaps.push({
        start: gap.start,
        end: gap.end,
        text: runtime.text.slice(gap.start, gap.end),
      });
    }
  } else {
    for (const container of runtime.containers) {
      for (const element of container.elements) {
        if (element.end <= element.start) {
          continue;
        }
        if (element.kind === "token") {
          tokens.push({
            start: element.start,
            end: element.end,
            text: runtime.text.slice(element.start, element.end),
            forcedByProtection: element.forcedByProtection === true,
          });
        } else {
          gaps.push({
            start: element.start,
            end: element.end,
            text: runtime.text.slice(element.start, element.end),
          });
        }
      }
    }
  }

  tokens.sort((left, right) => left.start - right.start || left.end - right.end);
  gaps.sort((left, right) => left.start - right.start || left.end - right.end);

  const activeFence = runtime.activeFence;
  const fenceStart = activeFence
    ? (activeFence.fenceStart ??
      activeFence.elements.reduce(
        (minimum, element) => Math.min(minimum, element.start),
        runtime.text.length,
      ))
    : null;
  const windowInfo = runtime.getWindowInfo();
  const oldDraftRanges = windowInfo?.oldDraftRanges ?? [];
  const fenceState =
    activeFence?.lifecycle === "open"
      ? "open"
      : activeFence?.lifecycle === "window"
        ? "window"
        : null;
  const fence =
    fenceStart !== null && fenceState !== null
      ? { start: fenceStart, state: fenceState as "open" | "window" }
      : null;

  const state: SessionState = {
    text: runtime.text,
    cursor: runtime.cursor,
    selectionAnchor: runtime.selectionAnchor,
    errorMode: runtime.settings.errorMode,
    editMode: runtime.settings.editMode,
    backspaceSuite: runtime.settings.backspaceSuite,
    backspaceInverted: runtime.settings.backspaceInverted,
    fence,
    window:
      windowInfo === null
        ? null
        : {
            oldDraftRanges: oldDraftRanges.map((range) => ({ ...range })),
            overwriteStarted: windowInfo.overwriteStarted,
            y1: { ...windowInfo.y1 },
          },
    matches: runtime.matches.map((match) => ({ ...match })),
    focusMatchId: runtime.focusMatchId,
    candidateTargetIndex: runtime.candidateTargetIndex,
    aliasDefault: runtime.aliasDefault,
    aliasItems: runtime.getAliasItems(),
    pinnedAliases: [...runtime.settings.pinnedAliases],
    bubbleLayout: { ...runtime.settings.bubbleLayout },
    implicitMatchesEnabled: runtime.settings.implicitMatchesEnabled,
    highMissAutoReplaceEnabled: runtime.settings.highMissAutoReplaceEnabled,
    bubbleEntries: runtime.getBubbleEntries().map((entry) => ({
      ...entry,
      targets: [...entry.targets],
    })),
    managedActivation: runtime.managedActivation,
    appendTrailingNewline: runtime.settings.appendTrailingNewline,
    commitPending: runtime.commitPending,
    canUndo: runtime.canUndo,
    canRedo: runtime.canRedo,
  };

  return {
    revision,
    state,
    tokens,
    gaps,
    markers,
    queue: runtime.getCandidateQueue(),
    aliasQueue: runtime.getAliasCandidateQueue(),
    fenceRange:
      fenceStart !== null
        ? { start: fenceStart, end: runtime.text.length }
        : null,
    oldDraftRanges: oldDraftRanges.map((range) => ({ ...range })),
    cursorInFence:
      fenceStart !== null &&
      runtime.cursor >= fenceStart &&
      runtime.cursor <= runtime.text.length,
  };
}
