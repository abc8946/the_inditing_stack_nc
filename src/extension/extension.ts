import * as vscode from "vscode";
import { InputStackSession, StateRuntime } from "../kernel";
import { FormalSessionHost } from "./formalSessionHost";
import {
  FORMAL_VIEW_ID,
  FormalWebviewViewProvider,
  type FormalViewHost,
} from "./formalWebviewProvider";
import {
  CONFIG_SECTION,
  ReplacementConfigLoader,
  type ConfigurableSession,
} from "./replacementConfigLoader";
import { StateSessionHost } from "./stateSessionHost";
import { TargetEditorTracker } from "./targetEditorTracker";
import {
  WORKSPACE_UI_CONFIG_PATH,
  loadWorkspaceUiConfig,
  saveWorkspaceAliasState,
  saveWorkspaceBubbleState,
  saveWorkspaceUiConfig,
  saveWorkspaceUiProfile,
} from "./workspaceUiConfig";
import { SettingsWebviewProvider } from "./settingsWebviewProvider";
import { ReplacementSettingsProvider } from "./replacementSettingsProvider";
import {
  readReplacementEditFile,
  resolveReplacementConfigFilePath,
  setReplacementEntryEnabled,
  writeReplacementEditFile,
} from "./replacementConfigEditor";

export const OPEN_FORMAL_COMMAND = "textCreationInputStack.open";
export const OPEN_FORMAL_ENGLISH_COMMAND = "textCreationInputStack.openEnglish";
export const OPEN_SETTINGS_COMMAND = "textCreationInputStack.openSettings";
export const SETTINGS_VIEW_ID = "textCreationInputStack.settingsView";
export const REPLACEMENT_VIEW_ID = "textCreationInputStack.replacementView";

export type KernelChoice = "legacy" | "next";

/** API returned from activate() for extension-host smoke tests. */
export interface ExtensionSmokeApi {
  kernel: KernelChoice;
  host: FormalSessionHost | StateSessionHost;
  targetTracker: TargetEditorTracker;
  configLoader: ReplacementConfigLoader;
  stateCardPath?: string;
  session?: InputStackSession;
  runtime?: StateRuntime;
}

function resolveStateCardPath(): string | undefined {
  const folder = vscode.workspace.workspaceFolders?.[0];
  const configured = vscode.workspace
    .getConfiguration(CONFIG_SECTION, folder?.uri)
    .get<string>("stateCardPath", ".vscode/text-input-stack-state.jsonl")
    .trim();
  // StateSessionHost resolves relative paths against the workspace folder, the
  // active document folder, or process.cwd() at write time.
  return configured.length > 0 ? configured : undefined;
}

export async function activate(
  context: vscode.ExtensionContext,
): Promise<ExtensionSmokeApi> {
  const configuration = vscode.workspace.getConfiguration(CONFIG_SECTION);
  const configured = configuration.get<string>("kernel", "next");
  const kernel: KernelChoice = configured === "next" ? "next" : "legacy";

  const targetTracker = new TargetEditorTracker();
  let host: FormalSessionHost | StateSessionHost;
  let configurable: ConfigurableSession;
  let session: InputStackSession | undefined;
  let runtime: StateRuntime | undefined;
  const stateCardPath = resolveStateCardPath();
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  const workspaceFolderPath = workspaceFolder?.uri.fsPath;
  const readUiConfig = () => loadWorkspaceUiConfig(workspaceFolderPath);
  const onProfileChange = (profile: "novice" | "advanced"): void => {
    saveWorkspaceUiProfile(workspaceFolderPath, profile);
    // The workspace file watcher applies the change and refreshes the shell.
  };

  if (kernel === "next") {
    runtime = new StateRuntime({
      config: {},
      settings: {
        errorMode: "normal",
        editMode: "token",
        appendTrailingNewline: true,
      },
    });
    host = new StateSessionHost(runtime, targetTracker, {
      stateCardPath,
      onProfileChange,
      onAliasStateChange: (state) => {
        saveWorkspaceAliasState(
          workspaceFolderPath,
          state.aliasDefaults,
          state.pinnedAliases,
        );
      },
      onBubbleStateChange: (state) => {
        saveWorkspaceBubbleState(workspaceFolderPath, state);
      },
      onBubbleEntryEnabledChange: (identity, enabled) => {
        const configured = vscode.workspace
          .getConfiguration(CONFIG_SECTION, workspaceFolder?.uri)
          .get<string>("configPath", ".vscode/text-input-stack.json")
          .trim();
        const file = resolveReplacementConfigFilePath(workspaceFolderPath, configured);
        const result = setReplacementEntryEnabled(file, identity, enabled);
        if (result.ok) {
          void configLoader.load();
        } else {
          void vscode.window.showErrorMessage(
            `无法更新条目启用状态：${result.error ?? "未知错误"}`,
          );
        }
      },
    });
    configurable = runtime;
  } else {
    session = new InputStackSession({
      config: {},
      errorMode: "normal",
      editMode: "token",
      appendTrailingNewline: true,
    });
    host = new FormalSessionHost(session, targetTracker, onProfileChange);
    configurable = session;
  }

  let afterConfigReload: () => void = () => {};
  const configLoader = new ReplacementConfigLoader(configurable, () => {
    afterConfigReload();
    host.notify();
  });
  const provider = new FormalWebviewViewProvider(
    context.extensionUri,
    host as FormalViewHost,
    () => readUiConfig().profile,
    kernel === "legacy",
  );
  const settingsProvider = new SettingsWebviewProvider(
    () => readUiConfig(),
    (config) => saveWorkspaceUiConfig(workspaceFolderPath, config),
  );
  const configuredReplacementPath = (): string =>
    vscode.workspace
      .getConfiguration(CONFIG_SECTION, workspaceFolder?.uri)
      .get<string>("configPath", ".vscode/text-input-stack.json")
      .trim();
  const replacementProvider = new ReplacementSettingsProvider(
    () => {
      const file = resolveReplacementConfigFilePath(
        workspaceFolderPath,
        configuredReplacementPath(),
      );
      const read = readReplacementEditFile(file);
      const ui = readUiConfig();
      return {
        path: file,
        entries: read.entries,
        pinnedAliases: ui.pinnedAliases,
        bubbleLayout: ui.bubbleLayout,
        profile: ui.profile,
        error: read.error,
      };
    },
    (entries, pinnedAliases, bubbleLayout) => {
      const file = resolveReplacementConfigFilePath(
        workspaceFolderPath,
        configuredReplacementPath(),
      );
      const result = writeReplacementEditFile(file, entries);
      if (!result.ok) {
        return result;
      }
      const saved = readReplacementEditFile(file);
      const keyBySource = new Map(
        saved.entries
          .filter((entry) => entry.kind === "alias")
          .map((entry) => [entry.key, entry.resolvedKey ?? entry.key]),
      );
      saveWorkspaceUiConfig(workspaceFolderPath, {
        ...readUiConfig(),
        // GUI transport uses raw alias names; workspace config stores derived keys.
        pinnedAliases: pinnedAliases
          .filter((source) => keyBySource.has(source))
          .map((source) => keyBySource.get(source) ?? source),
        bubbleLayout,
      });
      void configLoader.load();
      return { ok: true };
    },
  );
  const reloadUiConfig = (): void => {
    const uiConfig = readUiConfig();
    if (runtime) {
      runtime.setEditMode(uiConfig.editMode);
      runtime.setErrorMode(uiConfig.errorMode);
      runtime.setBackspaceSuite(uiConfig.backspaceSuite);
      runtime.setBackspaceInverted(uiConfig.backspaceInverted);
      runtime.setEntryReplaceEnabled(uiConfig.entryReplaceEnabled);
      runtime.setY1Enabled(uiConfig.y1Enabled);
      runtime.setAliasDefaults(uiConfig.aliasDefaults);
      runtime.setPinnedAliases(uiConfig.pinnedAliases);
      runtime.setBubbleLayout(uiConfig.bubbleLayout);
      runtime.setImplicitMatchesEnabled(uiConfig.implicitMatchesEnabled);
      runtime.setHighMissAutoReplaceEnabled(uiConfig.highMissAutoReplaceEnabled);
    }
    host.notify();
    provider.refreshHtml();
    settingsProvider.refresh();
  };
  const uiConfigWatcher = workspaceFolder
    ? vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(workspaceFolder, WORKSPACE_UI_CONFIG_PATH),
      )
    : null;
  uiConfigWatcher?.onDidChange(reloadUiConfig);
  uiConfigWatcher?.onDidCreate(reloadUiConfig);
  uiConfigWatcher?.onDidDelete(reloadUiConfig);
  const reconcileWorkspaceBubbleMetadata = (): void => {
    if (!runtime || !workspaceFolderPath) return;
    const entries = runtime.getBubbleEntries();
    const identities = new Set(entries.map((entry) => entry.identity));
    const aliasKeys = new Set(
      entries.filter((entry) => entry.kind === "alias").map((entry) => entry.itemKey),
    );
    const ui = readUiConfig();
    const nextLayout = Object.fromEntries(
      Object.entries(ui.bubbleLayout).filter(([identity]) => identities.has(identity)),
    );
    const nextAliasDefaults = Object.fromEntries(
      Object.entries(ui.aliasDefaults).filter(([key]) => aliasKeys.has(key)),
    );
    if (
      Object.keys(nextLayout).length !== Object.keys(ui.bubbleLayout).length ||
      Object.keys(nextAliasDefaults).length !== Object.keys(ui.aliasDefaults).length
    ) {
      saveWorkspaceUiConfig(workspaceFolderPath, {
        ...ui,
        bubbleLayout: nextLayout,
        aliasDefaults: nextAliasDefaults,
      });
    }
  };
  afterConfigReload = () => {
    reconcileWorkspaceBubbleMetadata();
    replacementProvider.refresh();
  };

  context.subscriptions.push(
    targetTracker,
    host,
    configLoader,
    provider,
    settingsProvider,
    replacementProvider,
    ...(uiConfigWatcher ? [uiConfigWatcher] : []),
    vscode.window.registerWebviewViewProvider(
      FORMAL_VIEW_ID,
      provider,
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
    vscode.window.registerWebviewViewProvider(
      SETTINGS_VIEW_ID,
      settingsProvider,
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
    vscode.window.registerWebviewViewProvider(
      REPLACEMENT_VIEW_ID,
      replacementProvider,
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
    vscode.commands.registerCommand(OPEN_FORMAL_COMMAND, async () => {
      await vscode.commands.executeCommand(`${FORMAL_VIEW_ID}.focus`);
    }),
    vscode.commands.registerCommand(OPEN_FORMAL_ENGLISH_COMMAND, async () => {
      await vscode.commands.executeCommand(`${FORMAL_VIEW_ID}.focus`);
    }),
    vscode.commands.registerCommand(OPEN_SETTINGS_COMMAND, async () => {
      await vscode.commands.executeCommand(`${SETTINGS_VIEW_ID}.focus`);
    }),
  );

  await configLoader.load();
  reloadUiConfig();
  if (runtime && workspaceFolderPath) {
    const bootstrapUi = readUiConfig();
    if (!bootstrapUi.bubblePanelInitialized) {
      const pronoun = runtime
        .getBubbleEntries()
        .find((entry) => entry.kind === "alias" && entry.text === "他" && entry.enabled);
      const nextLayout = { ...bootstrapUi.bubbleLayout };
      if (pronoun && !nextLayout[pronoun.identity]) {
        nextLayout[pronoun.identity] = { row: 0, x: 8 };
      }
      saveWorkspaceBubbleState(workspaceFolderPath, {
        bubbleLayout: nextLayout,
        implicitMatchesEnabled: bootstrapUi.implicitMatchesEnabled,
        highMissAutoReplaceEnabled: bootstrapUi.highMissAutoReplaceEnabled,
        bubblePanelInitialized: true,
      });
      reloadUiConfig();
    }
  }

  return {
    kernel,
    host,
    targetTracker,
    configLoader,
    stateCardPath,
    session,
    runtime,
  };
}

export function deactivate(): void {
  // Subscriptions are disposed by VS Code.
}
