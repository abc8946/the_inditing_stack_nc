import * as path from "node:path";
import * as vscode from "vscode";

/** Both legacy and StateRuntime sessions accept config text/objects. */
export interface ConfigurableSession {
  setConfig(input: string | unknown): void;
}

export const CONFIG_SECTION = "textCreationInputStack";
export const CONFIG_PATH_SETTING = "configPath";
export const DEFAULT_CONFIG_PATH = ".vscode/text-input-stack.json";

/**
 * Load replacement configuration from a workspace JSON file and reload it on
 * save. A missing file means an empty replacement configuration; a malformed
 * file keeps the previous configuration and shows an error.
 */
export class ReplacementConfigLoader implements vscode.Disposable {
  private watcher: vscode.Disposable | null = null;
  private readonly disposables: vscode.Disposable[] = [];
  private loadSequence = 0;

  constructor(
    private readonly session: ConfigurableSession,
    private readonly onDidChange: () => void,
  ) {
    this.refreshWatcher();
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(`${CONFIG_SECTION}.${CONFIG_PATH_SETTING}`)) {
          this.refreshWatcher();
          void this.load();
        }
      }),
    );
  }

  async load(): Promise<void> {
    const sequence = ++this.loadSequence;
    const target = this.resolveTarget();
    if (!target) {
      this.applyText("", null);
      return;
    }

    let text: string;
    try {
      const bytes = await vscode.workspace.fs.readFile(target.uri);
      text = new TextDecoder("utf-8").decode(bytes);
    } catch (error) {
      if (this.isFileNotFound(error)) {
        if (sequence === this.loadSequence) {
          this.applyText("", target.uri);
        }
        return;
      }
      this.showError(target.uri, error);
      return;
    }

    if (sequence === this.loadSequence) {
      this.applyText(text, target.uri);
    }
  }

  private resolveTarget(): { uri: vscode.Uri; label: string } | null {
    const folder = vscode.workspace.workspaceFolders?.[0];
    const configured = vscode.workspace
      .getConfiguration(CONFIG_SECTION, folder?.uri)
      .get<string>(CONFIG_PATH_SETTING, DEFAULT_CONFIG_PATH)
      .trim();
    if (configured.length === 0) {
      return null;
    }

    if (path.isAbsolute(configured)) {
      return { uri: vscode.Uri.file(configured), label: configured };
    }
    if (!folder) {
      return null;
    }
    return {
      uri: vscode.Uri.joinPath(folder.uri, configured),
      label: configured,
    };
  }

  private refreshWatcher(): void {
    this.watcher?.dispose();
    this.watcher = null;

    const folder = vscode.workspace.workspaceFolders?.[0];
    const configured = vscode.workspace
      .getConfiguration(CONFIG_SECTION, folder?.uri)
      .get<string>(CONFIG_PATH_SETTING, DEFAULT_CONFIG_PATH)
      .trim();
    if (configured.length === 0) {
      return;
    }

    let pattern: vscode.GlobPattern | null = null;
    if (path.isAbsolute(configured)) {
      pattern = new vscode.RelativePattern(
        vscode.Uri.file(path.dirname(configured)),
        path.basename(configured),
      );
    } else if (folder) {
      pattern = new vscode.RelativePattern(folder, configured);
    }
    if (!pattern) {
      return;
    }

    const watcher = vscode.workspace.createFileSystemWatcher(pattern);
    watcher.onDidChange(() => void this.load());
    watcher.onDidCreate(() => void this.load());
    watcher.onDidDelete(() => void this.load());
    this.watcher = watcher;
  }

  private applyText(text: string, uri: vscode.Uri | null): void {
    try {
      this.session.setConfig(text);
    } catch (error) {
      this.showError(uri, error);
      return;
    }
    this.onDidChange();
  }

  private isFileNotFound(error: unknown): boolean {
    const code =
      error instanceof vscode.FileSystemError
        ? error.code
        : (error as { code?: string } | null)?.code;
    return code === "FileNotFound" || code === "ENOENT";
  }

  private showError(uri: vscode.Uri | null, error: unknown): void {
    const detail = error instanceof Error ? error.message : String(error);
    const location = uri ? `（${uri.fsPath}）` : "";
    void vscode.window.showErrorMessage(`替换配置加载失败${location}：${detail}`);
  }

  dispose(): void {
    this.watcher?.dispose();
    this.watcher = null;
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.disposables.length = 0;
  }
}
