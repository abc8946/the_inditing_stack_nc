import type { StateRuntime } from "../kernel";
import { createStateFormalView } from "./stateView";

export interface StateCardElement {
  kind: "token" | "gap";
  start: number;
  end: number;
  text: string;
  forcedByProtection?: boolean;
}

export interface StateCardContainer {
  index: number;
  kind: string;
  id?: string;
  lifecycle?: string;
  fenceStart?: number;
  elements: StateCardElement[];
}

export interface StateCard {
  mode: "T" | "E";
  errorMode: "normal" | "high";
  editMode: "token" | "character";
  backspaceSuite: string;
  backspaceInverted: boolean;
  text: string;
  cursor: number;
  selectionAnchor: number | null;
  selectionRange: [number, number];
  /** True when one Enter would commit (or request an empty-frame newline). */
  canCommitOnEnter: boolean;
  activeFence: {
    kind: string;
    lifecycle: string | null;
    fenceStart: number | null;
    elements: StateCardElement[];
  } | null;
  window: {
    overwriteStarted: boolean;
    oldDraftRanges: Array<{ start: number; end: number }>;
    y1: { active: boolean; keptSide: "left" | "right" | null; boundary: number | null };
  } | null;
  containers: StateCardContainer[];
  /** Currently displayed underline projection (may differ from frozen containers in E). */
  display: {
    tokens: StateCardElement[];
    gaps: Array<{ start: number; end: number; text: string }>;
  };
  active: {
    index: number;
    kind: string;
    elements: StateCardElement[];
  } | null;
  focus: {
    containerIndex: number;
    containerKind: string;
    elementIndex: number;
    elementStart: number | null;
    elementEnd: number | null;
    text: string | null;
  } | null;
  tailSentinel: boolean;
  matches: Array<{ id: string; key: string; text: string; start: number; end: number }>;
  focusMatchId: string | null;
  candidateTargetIndex: number | null;
  aliasDefault: string | null;
  aliasItems: Array<{ key: string; targets: readonly string[]; defaultTarget: string; defaultIndex: number }>;
  pinnedAliases: string[];
  bubbleLayout: Record<string, { row: 0 | 1 | 2; x: number; color?: string }>;
  implicitMatchesEnabled: boolean;
  highMissAutoReplaceEnabled: boolean;
  bubbleEntries: Array<{
    identity: string;
    kind: "normal" | "alias";
    text: string;
    target: string;
    enabled: boolean;
    implicit: boolean;
    itemKey: string;
    targets: readonly string[];
    defaultTargetIndex: number;
  }>;
  managedActivation: boolean;
  commitPending: boolean;
  canUndo: boolean;
  canRedo: boolean;
  lastCommit: {
    text: string;
    insertedText: string;
    withNewline: boolean;
  } | null;
}

function serializeElement(
  runtime: StateRuntime,
  element: StateRuntime["containers"][number]["elements"][number],
): StateCardElement {
  return {
    kind: element.kind,
    start: element.start,
    end: element.end,
    text: runtime.text.slice(element.start, element.end),
    ...(element.forcedByProtection === undefined
      ? {}
      : { forcedByProtection: element.forcedByProtection }),
  };
}

/**
 * A JSON-friendly "state card" for debugging business scenarios. It is the
 * single source of truth for the browser development hook, the VS Code
 * extension's state-card file, and scenario E2E output.
 */
export function createStateCard(runtime: StateRuntime): StateCard {
  const containers: StateCardContainer[] = runtime.containers.map(
    (container, index) => ({
      index,
      kind: container.kind,
      ...(container.id === undefined ? {} : { id: container.id }),
      ...(container.lifecycle === undefined
        ? {}
        : { lifecycle: container.lifecycle }),
      ...(container.fenceStart === undefined
        ? {}
        : { fenceStart: container.fenceStart }),
      elements: container.elements.map((element) =>
        serializeElement(runtime, element),
      ),
    }),
  );

  const view = createStateFormalView(runtime, 0);
  const activeFence = runtime.activeFence;
  const activeIndex = runtime.active
    ? runtime.containers.indexOf(runtime.active)
    : -1;
  const focusContainerIndex = runtime.focus
    ? runtime.containers.indexOf(runtime.focus.container)
    : -1;
  const focusElement =
    runtime.focus && focusContainerIndex >= 0
      ? runtime.focus.container.elements[runtime.focus.elementIndex]
      : undefined;

  return {
    mode: runtime.mode,
    errorMode: runtime.settings.errorMode,
    editMode: runtime.settings.editMode,
    backspaceSuite: runtime.settings.backspaceSuite,
    backspaceInverted: runtime.settings.backspaceInverted,
    text: runtime.text,
    cursor: runtime.cursor,
    selectionAnchor: runtime.selectionAnchor,
    selectionRange: runtime.getSelectionRange(),
    canCommitOnEnter: runtime.canCommitOnEnter(),
    activeFence: activeFence
      ? {
          kind: activeFence.kind,
          lifecycle: activeFence.lifecycle ?? null,
          fenceStart: activeFence.fenceStart ?? null,
          elements: activeFence.elements.map((element) =>
            serializeElement(runtime, element),
          ),
        }
      : null,
    window: runtime.getWindowInfo(),
    containers,
    display: {
      tokens: view.tokens.map((token) => ({
        kind: "token" as const,
        start: token.start,
        end: token.end,
        text: token.text,
        ...(token.forcedByProtection === undefined
          ? {}
          : { forcedByProtection: token.forcedByProtection }),
      })),
      gaps: view.gaps.map((gap) => ({
        start: gap.start,
        end: gap.end,
        text: gap.text,
      })),
    },
    active:
      runtime.active && activeIndex >= 0
        ? {
            index: activeIndex,
            kind: runtime.active.kind,
            elements: runtime.active.elements.map((element) =>
              serializeElement(runtime, element),
            ),
          }
        : null,
    focus:
      runtime.focus && focusContainerIndex >= 0
        ? {
            containerIndex: focusContainerIndex,
            containerKind: runtime.focus.container.kind,
            elementIndex: runtime.focus.elementIndex,
            elementStart: focusElement?.start ?? null,
            elementEnd: focusElement?.end ?? null,
            text: focusElement
              ? runtime.text.slice(focusElement.start, focusElement.end)
              : null,
          }
        : null,
    tailSentinel: runtime.tailSentinel !== null,
    matches: runtime.matches.map((match) => ({
      id: match.id,
      key: match.item.key,
      text: match.text,
      start: match.start,
      end: match.end,
    })),
    focusMatchId: runtime.focusMatchId,
    candidateTargetIndex: runtime.candidateTargetIndex,
    aliasDefault: runtime.aliasDefault,
    aliasItems: runtime.getAliasItems().map((item) => ({ ...item, targets: [...item.targets] })),
    pinnedAliases: [...runtime.settings.pinnedAliases],
    bubbleLayout: { ...runtime.settings.bubbleLayout },
    implicitMatchesEnabled: runtime.settings.implicitMatchesEnabled,
    highMissAutoReplaceEnabled: runtime.settings.highMissAutoReplaceEnabled,
    bubbleEntries: runtime.getBubbleEntries().map((entry) => ({
      ...entry,
      targets: [...entry.targets],
    })),
    managedActivation: runtime.managedActivation,
    commitPending: runtime.commitPending,
    canUndo: runtime.canUndo,
    canRedo: runtime.canRedo,
    lastCommit: runtime.lastCommit
      ? {
          text: runtime.lastCommit.text,
          insertedText: runtime.lastCommit.insertedText,
          withNewline: runtime.lastCommit.withNewline,
        }
      : null,
  };
}
