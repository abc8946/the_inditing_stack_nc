import * as fs from "node:fs";
import * as path from "node:path";
import type { BackspaceSuite, BubblePlacement, EditMode, ErrorMode } from "../kernel";

export type UiProfile = "novice" | "advanced";

export interface WorkspaceUiConfig {
  profile: UiProfile;
  editMode: EditMode;
  errorMode: ErrorMode;
  backspaceSuite: BackspaceSuite;
  backspaceInverted: boolean;
  entryReplaceEnabled: boolean;
  y1Enabled: boolean;
  /** V12 aliases pinned as default-word bubbles on the function panel. */
  pinnedAliases: string[];
  /** V12 per-alias default word overrides. */
  aliasDefaults: Record<string, string>;
  /** Bubble v2: persistent three-row panel layout keyed by stable entry identity. */
  bubbleLayout: Record<string, BubblePlacement>;
  /** Whether entries declared implicit with `_` may work without a panel bubble. */
  implicitMatchesEnabled: boolean;
  /** High-miss window normal-end auto replacement master switch. */
  highMissAutoReplaceEnabled: boolean;
  /** One-time bootstrap marker for the advanced-mode pronoun bubble. */
  bubblePanelInitialized: boolean;
}

/** User-confirmed V12 workspace file, separate from replacement config. */
export const WORKSPACE_UI_CONFIG_PATH = ".vscode/text-creation-input-stack.json";

/**
 * New-user defaults for V12: character mode, ordinary editing, character
 * Backspace. Legacy entry-replacement and high-miss Y1 are opt-in features.
 */
export const DEFAULT_WORKSPACE_UI_CONFIG: WorkspaceUiConfig = {
  profile: "novice",
  editMode: "character",
  errorMode: "normal",
  backspaceSuite: "character",
  backspaceInverted: false,
  entryReplaceEnabled: false,
  y1Enabled: false,
  pinnedAliases: [],
  aliasDefaults: {},
  bubbleLayout: {},
  implicitMatchesEnabled: true,
  highMissAutoReplaceEnabled: true,
  bubblePanelInitialized: false,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pickBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * Parse a workspace config object. Supports the documented flat shape and a
 * `recommended` block (flat values override it). Unknown keys are ignored;
 * invalid values fall back to the safe V12 default.
 */
export function parseWorkspaceUiConfig(input: unknown): WorkspaceUiConfig {
  const result: WorkspaceUiConfig = { ...DEFAULT_WORKSPACE_UI_CONFIG };
  if (!isRecord(input)) {
    return result;
  }
  const sources: Array<Record<string, unknown>> = [];
  if (isRecord(input.recommended)) {
    sources.push(input.recommended);
  }
  sources.push(input);
  for (const source of sources) {
    if (source.profile === "novice" || source.profile === "advanced") {
      result.profile = source.profile;
    }
    if (source.editMode === "character" || source.editMode === "token") {
      result.editMode = source.editMode;
    }
    if (source.errorMode === "normal" || source.errorMode === "high") {
      result.errorMode = source.errorMode;
    }
    if (source.backspaceSuite === "character" || source.backspaceSuite === "token-boundary") {
      result.backspaceSuite = source.backspaceSuite;
    }
    if ("entryReplaceEnabled" in source) {
      result.entryReplaceEnabled = pickBoolean(
        source.entryReplaceEnabled,
        result.entryReplaceEnabled,
      );
    }
    if ("backspaceInverted" in source) {
      result.backspaceInverted = pickBoolean(
        source.backspaceInverted,
        result.backspaceInverted,
      );
    }
    if ("y1Enabled" in source) {
      result.y1Enabled = pickBoolean(source.y1Enabled, result.y1Enabled);
    }
    if (Array.isArray(source.pinnedAliases)) {
      result.pinnedAliases = source.pinnedAliases.filter(
        (item): item is string => typeof item === "string" && item.length > 0,
      );
    }
    if (isRecord(source.aliasDefaults)) {
      const defaults: Record<string, string> = {};
      for (const [key, value] of Object.entries(source.aliasDefaults)) {
        if (typeof value === "string" && value.length > 0) {
          defaults[key] = value;
        }
      }
      result.aliasDefaults = defaults;
    }
    if ("implicitMatchesEnabled" in source) {
      result.implicitMatchesEnabled = pickBoolean(
        source.implicitMatchesEnabled,
        result.implicitMatchesEnabled,
      );
    }
    if ("highMissAutoReplaceEnabled" in source) {
      result.highMissAutoReplaceEnabled = pickBoolean(
        source.highMissAutoReplaceEnabled,
        result.highMissAutoReplaceEnabled,
      );
    }
    if ("bubblePanelInitialized" in source) {
      result.bubblePanelInitialized = pickBoolean(
        source.bubblePanelInitialized,
        result.bubblePanelInitialized,
      );
    }
    if (isRecord(source.bubbleLayout)) {
      const layout: Record<string, BubblePlacement> = {};
      for (const [identity, raw] of Object.entries(source.bubbleLayout)) {
        if (!isRecord(raw)) continue;
        const row = raw.row;
        const x = raw.x;
        if (row !== 0 && row !== 1 && row !== 2) continue;
        if (typeof x !== "number" || !Number.isFinite(x)) continue;
        const placement: BubblePlacement = { row, x };
        if (typeof raw.color === "string" && raw.color.length > 0) {
          placement.color = raw.color;
        }
        layout[identity] = placement;
      }
      result.bubbleLayout = layout;
    }
  }
  return result;
}

/** Read the workspace file synchronously; missing/malformed means defaults. */
export function loadWorkspaceUiConfig(workspaceFolderPath: string | undefined): WorkspaceUiConfig {
  if (!workspaceFolderPath) {
    return { ...DEFAULT_WORKSPACE_UI_CONFIG };
  }
  try {
    const file = path.join(workspaceFolderPath, WORKSPACE_UI_CONFIG_PATH);
    const text = fs.readFileSync(file, "utf8");
    return parseWorkspaceUiConfig(JSON.parse(text));
  } catch {
    return { ...DEFAULT_WORKSPACE_UI_CONFIG };
  }
}

/**
 * Persist the chosen layout profile into the workspace UI config, preserving
 * the other existing fields. Returns false when there is no workspace folder
 * or the file cannot be written.
 */
export function saveWorkspaceUiProfile(
  workspaceFolderPath: string | undefined,
  profile: UiProfile,
): boolean {
  return updateWorkspaceConfig(workspaceFolderPath, { profile });
}

function updateWorkspaceConfig(
  workspaceFolderPath: string | undefined,
  changes: Record<string, unknown>,
): boolean {
  if (!workspaceFolderPath) {
    return false;
  }
  try {
    const file = path.join(workspaceFolderPath, WORKSPACE_UI_CONFIG_PATH);
    let existing: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
      if (isRecord(parsed)) {
        existing = parsed;
      }
    } catch {
      existing = {};
    }
    Object.assign(existing, changes);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(existing, null, 2)}\n`, "utf8");
    return true;
  } catch {
    return false;
  }
}

/**
 * Persist all V12 controls from the sidebar settings view. Unknown keys in
 * the existing file are preserved; only the known V12 fields are overwritten.
 */
export function saveWorkspaceUiConfig(
  workspaceFolderPath: string | undefined,
  config: WorkspaceUiConfig,
): boolean {
  const normalized = parseWorkspaceUiConfig(config);
  return updateWorkspaceConfig(workspaceFolderPath, {
    profile: normalized.profile,
    editMode: normalized.editMode,
    errorMode: normalized.errorMode,
    backspaceSuite: normalized.backspaceSuite,
    backspaceInverted: normalized.backspaceInverted,
    entryReplaceEnabled: normalized.entryReplaceEnabled,
    y1Enabled: normalized.y1Enabled,
    pinnedAliases: [...normalized.pinnedAliases],
    aliasDefaults: { ...normalized.aliasDefaults },
    bubbleLayout: { ...normalized.bubbleLayout },
    implicitMatchesEnabled: normalized.implicitMatchesEnabled,
    highMissAutoReplaceEnabled: normalized.highMissAutoReplaceEnabled,
    bubblePanelInitialized: normalized.bubblePanelInitialized,
  });
}

export function saveWorkspaceBubbleState(
  workspaceFolderPath: string | undefined,
  state: {
    bubbleLayout: Record<string, BubblePlacement>;
    implicitMatchesEnabled: boolean;
    highMissAutoReplaceEnabled: boolean;
    bubblePanelInitialized?: boolean;
  },
): boolean {
  const changes: Record<string, unknown> = {
    bubbleLayout: { ...state.bubbleLayout },
    implicitMatchesEnabled: state.implicitMatchesEnabled,
    highMissAutoReplaceEnabled: state.highMissAutoReplaceEnabled,
  };
  if (state.bubblePanelInitialized !== undefined) {
    changes.bubblePanelInitialized = state.bubblePanelInitialized;
  }
  return updateWorkspaceConfig(workspaceFolderPath, changes);
}

export function saveWorkspaceAliasState(
  workspaceFolderPath: string | undefined,
  aliasDefaults: Record<string, string>,
  pinnedAliases: readonly string[],
): boolean {
  return updateWorkspaceConfig(workspaceFolderPath, {
    aliasDefaults: { ...aliasDefaults },
    pinnedAliases: [...pinnedAliases],
  });
}
