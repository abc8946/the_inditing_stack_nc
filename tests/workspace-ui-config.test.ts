import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_WORKSPACE_UI_CONFIG,
  WORKSPACE_UI_CONFIG_PATH,
  loadWorkspaceUiConfig,
  parseWorkspaceUiConfig,
  saveWorkspaceUiProfile,
} from "../src/extension/workspaceUiConfig";

const tempDirectories: string[] = [];

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("V12 workspace UI config", () => {
  it("defaults to novice + character mode + ordinary editing + character Backspace", () => {
    expect(DEFAULT_WORKSPACE_UI_CONFIG).toEqual({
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
    });
    expect(parseWorkspaceUiConfig(null)).toEqual(DEFAULT_WORKSPACE_UI_CONFIG);
    expect(parseWorkspaceUiConfig("bad")).toEqual(DEFAULT_WORKSPACE_UI_CONFIG);
  });

  it("reads flat V12 fields and ignores invalid values", () => {
    expect(
      parseWorkspaceUiConfig({
        profile: "advanced",
        editMode: "token",
        errorMode: "high",
        backspaceSuite: "token-boundary",
        backspaceInverted: true,
        entryReplaceEnabled: true,
        y1Enabled: true,
        pinnedAliases: ["ta", "custom"],
        aliasDefaults: { ta: "她", custom: "词" },
        bubbleLayout: { "alias:他": { row: 0, x: 12, color: "#e8c84b" } },
        implicitMatchesEnabled: false,
        highMissAutoReplaceEnabled: false,
        bubblePanelInitialized: true,
        unknown: "ignored",
      }),
    ).toEqual({
      profile: "advanced",
      editMode: "token",
      errorMode: "high",
      backspaceSuite: "token-boundary",
      backspaceInverted: true,
      entryReplaceEnabled: true,
      y1Enabled: true,
      pinnedAliases: ["ta", "custom"],
      aliasDefaults: { ta: "她", custom: "词" },
      bubbleLayout: { "alias:他": { row: 0, x: 12, color: "#e8c84b" } },
      implicitMatchesEnabled: false,
      highMissAutoReplaceEnabled: false,
      bubblePanelInitialized: true,
    });

    expect(
      parseWorkspaceUiConfig({
        profile: "nonsense",
        editMode: "nonsense",
        errorMode: 1,
        backspaceSuite: "range-overwrite",
      }),
    ).toEqual(DEFAULT_WORKSPACE_UI_CONFIG);
  });

  it("supports a recommended block with flat overrides", () => {
    expect(
      parseWorkspaceUiConfig({
        recommended: {
          profile: "advanced",
          editMode: "token",
          errorMode: "high",
          entryReplaceEnabled: true,
        },
        profile: "novice",
        entryReplaceEnabled: false,
      }),
    ).toMatchObject({
      profile: "novice",
      editMode: "token",
      errorMode: "high",
      entryReplaceEnabled: false,
    });
  });

  it("loads from .vscode/text-creation-input-stack.json and falls back when absent/broken", () => {
    const folder = mkdtempSync(join(tmpdir(), "input-stack-ui-config-"));
    tempDirectories.push(folder);
    expect(loadWorkspaceUiConfig(folder)).toEqual(DEFAULT_WORKSPACE_UI_CONFIG);

    mkdirSync(join(folder, ".vscode"), { recursive: true });
    const path = join(folder, WORKSPACE_UI_CONFIG_PATH);
    writeFileSync(path, JSON.stringify({ profile: "advanced" }), "utf8");
    expect(loadWorkspaceUiConfig(folder).profile).toBe("advanced");

    writeFileSync(path, "{not-json", "utf8");
    expect(loadWorkspaceUiConfig(folder)).toEqual(DEFAULT_WORKSPACE_UI_CONFIG);
    expect(loadWorkspaceUiConfig(undefined)).toEqual(DEFAULT_WORKSPACE_UI_CONFIG);
  });

  it("persists the chosen profile while preserving existing fields", () => {
    const folder = mkdtempSync(join(tmpdir(), "input-stack-ui-config-save-"));
    tempDirectories.push(folder);
    const path = join(folder, WORKSPACE_UI_CONFIG_PATH);
    mkdirSync(join(folder, ".vscode"), { recursive: true });
    writeFileSync(
      path,
      JSON.stringify({ editMode: "token", backspaceInverted: true, custom: 1 }),
      "utf8",
    );
    expect(saveWorkspaceUiProfile(folder, "advanced")).toBe(true);
    expect(loadWorkspaceUiConfig(folder)).toMatchObject({
      profile: "advanced",
      editMode: "token",
      backspaceInverted: true,
    });
    expect(JSON.parse(readFileSync(path, "utf8")).custom).toBe(1);
    expect(saveWorkspaceUiProfile(folder, "novice")).toBe(true);
    expect(loadWorkspaceUiConfig(folder).profile).toBe("novice");
    expect(saveWorkspaceUiProfile(undefined, "advanced")).toBe(false);
  });
});
