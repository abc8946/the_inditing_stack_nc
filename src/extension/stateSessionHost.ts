import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { applyStateKernelCommand } from "../bridge/stateKernelCommands";
import type { StateRuntime } from "../kernel";
import { createStateCard } from "../projection/stateCard";
import { createStateFormalView } from "../projection/stateView";
import type { FormalView } from "../projection/formalView";
import type { KernelCommand } from "../ui/formal/bridge/kernelClient";
import type { HostToWebviewMessage } from "./messages";
import { moveActiveLineInEditor, moveTargetCursorInEditor } from "./activeLineMove";
import { TargetEditorTracker } from "./targetEditorTracker";

interface WebviewMessage {
  type?: unknown;
  command?: unknown;
  direction?: unknown;
  select?: unknown;
  profile?: unknown;
}

export interface StateSessionHostOptions {
  /** JSONL file appended after every command for debugging / scenario E2E. */
  stateCardPath?: string;
  /** Persist V12 novice/advanced layout when the webview asks for a switch. */
  onProfileChange?: (profile: "novice" | "advanced") => void;
  /** Persist alias bubble/default changes back into the workspace UI config. */
  onAliasStateChange?: (state: {
    aliasDefaults: Record<string, string>;
    pinnedAliases: string[];
  }) => void;
  onBubbleStateChange?: (state: {
    bubbleLayout: Record<string, { row: 0 | 1 | 2; x: number; color?: string }>;
    implicitMatchesEnabled: boolean;
    highMissAutoReplaceEnabled: boolean;
  }) => void;
  onBubbleEntryEnabledChange?: (identity: string, enabled: boolean) => void;
}

/**
 * Parallel host bridge for the new StateRuntime. It owns the same webview
 * message and commit-transaction shape as FormalSessionHost so the existing
 * formal UI can be switched later without visual changes.
 */
export class StateSessionHost implements vscode.Disposable {
  private view: vscode.WebviewView | null = null;
  private ready = false;
  private revision = 0;
  private commandQueue: Promise<void> = Promise.resolve();
  private queuedCommit: KernelCommand | null = null;
  private viewDisposables: vscode.Disposable[] = [];
  private stateCardSequence = 0;

  constructor(
    readonly runtime: StateRuntime,
    private readonly targetTracker: TargetEditorTracker,
    private readonly options: StateSessionHostOptions = {},
  ) {}

  attachView(view: vscode.WebviewView): void {
    this.disposeView();
    this.view = view;
    this.ready = false;

    this.viewDisposables.push(
      view.webview.onDidReceiveMessage((message: unknown) => {
        this.handleMessage(message);
      }),
      view.onDidDispose(() => {
        if (this.view === view) {
          this.disposeView();
        }
      }),
    );
  }

  buildView(): FormalView {
    return createStateFormalView(this.runtime, this.revision);
  }

  /** Runtime was changed outside a webview command (for example config reload). */
  notify(): void {
    this.revision += 1;
    this.postView();
    this.writeStateCard("external");
  }

  dispose(): void {
    this.disposeView();
  }

  private disposeView(): void {
    for (const disposable of this.viewDisposables) {
      disposable.dispose();
    }
    this.viewDisposables.length = 0;
    this.view = null;
    this.ready = false;
  }

  /** Public entry used by the webview and by host smoke tests. */
  receiveMessage(input: unknown): void {
    this.handleMessage(input);
  }

  private handleMessage(input: unknown): void {
    if (!input || typeof input !== "object") {
      return;
    }
    const message = input as WebviewMessage;
    if (message.type === "ready") {
      this.ready = true;
      this.postView();
      this.writeStateCard("ready");
      return;
    }
    if (message.type === "copy-state-card") {
      void this.copyStateCardToClipboard();
      return;
    }
    if (message.type === "move-active-line") {
      if (message.direction === -1 || message.direction === 1) {
        void this.moveActiveLine(message.direction);
      }
      return;
    }
    if (message.type === "move-target-cursor") {
      if (message.direction === -1 || message.direction === 1) {
        void this.moveTargetCursor(message.direction, message.select === true);
      }
      return;
    }
    if (message.type === "set-ui-profile") {
      if (message.profile === "novice" || message.profile === "advanced") {
        this.options.onProfileChange?.(message.profile);
      }
      return;
    }
    if (message.type !== "command") {
      return;
    }
    if (
      !message.command ||
      typeof message.command !== "object" ||
      typeof (message.command as { type?: unknown }).type !== "string"
    ) {
      return;
    }
    const command = message.command as KernelCommand;

    if (command.type === "press-enter" && this.willCommit()) {
      if (this.queuedCommit !== null || this.runtime.commitPending) {
        this.postError("正在提交，已忽略重复提交。");
        return;
      }
      this.queuedCommit = command;
      this.enqueue(command, true);
      return;
    }

    this.enqueue(command);
  }

  private async moveActiveLine(direction: -1 | 1): Promise<void> {
    try {
      const result = await moveActiveLineInEditor(this.targetTracker, direction);
      if (result.reason === "no-target") {
        this.postError("没有可移动当前行的目标编辑器。");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.postError(`移动当前行失败：${message}`);
    }
  }

  private async moveTargetCursor(direction: -1 | 1, select: boolean): Promise<void> {
    try {
      const result = await moveTargetCursorInEditor(this.targetTracker, direction, select);
      if (result.reason === "no-target") {
        this.postError("没有可移动光标的目标编辑器。");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.postError(`移动目标编辑器光标失败：${message}`);
    }
  }

  private enqueue(command: KernelCommand, releaseQueuedCommit = false): void {
    this.commandQueue = this.commandQueue
      .then(() => this.dispatch(command))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        void vscode.window.showErrorMessage(`文本创作输入栈：${message}`);
        this.postError(message);
      })
      .finally(() => {
        if (releaseQueuedCommit) {
          this.queuedCommit = null;
        }
      });
  }

  private async dispatch(command: KernelCommand): Promise<void> {
    if (command.type === "press-enter" && this.willCommit()) {
      await this.dispatchCommit();
      this.writeStateCard(command.type);
      return;
    }

    try {
      applyStateKernelCommand(this.runtime, command);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`文本创作输入栈：${message}`);
      this.postError(message);
      this.writeStateCard(`${command.type}:error`);
      return;
    }

    if (
      command.type === "cycle-alias-default" ||
      command.type === "cycle-default-pronoun" ||
      command.type === "set-pinned-aliases"
    ) {
      this.options.onAliasStateChange?.({
        aliasDefaults: { ...this.runtime.settings.aliasDefaults },
        pinnedAliases: [...this.runtime.settings.pinnedAliases],
      });
    }
    if (
      command.type === "set-bubble-layout" ||
      command.type === "set-implicit-matches-enabled" ||
      command.type === "set-high-miss-auto-replace-enabled"
    ) {
      this.options.onBubbleStateChange?.({
        bubbleLayout: { ...this.runtime.settings.bubbleLayout },
        implicitMatchesEnabled: this.runtime.settings.implicitMatchesEnabled,
        highMissAutoReplaceEnabled:
          this.runtime.settings.highMissAutoReplaceEnabled,
      });
    }
    if (command.type === "set-bubble-entry-enabled") {
      this.options.onBubbleEntryEnabledChange?.(command.identity, command.enabled);
    }

    this.revision += 1;
    this.postView();
    this.writeStateCard(command.type);
  }

  /**
   * Append a full runtime state card for every command. The file is JSONL so
   * the user can send it directly and scenario E2E can replay the timeline.
   */
  private writeStateCard(commandType: string): void {
    const configured = this.options.stateCardPath;
    if (!configured) {
      return;
    }
    const target = this.resolveStateCardPath(configured);
    if (!target) {
      return;
    }
    this.stateCardSequence += 1;
    const card = {
      seq: this.stateCardSequence,
      at: new Date().toISOString(),
      command: commandType,
      revision: this.revision,
      kernel: "next",
      ...createStateCard(this.runtime),
    };
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.appendFileSync(target, `${JSON.stringify(card)}\n`, "utf8");
    } catch (error) {
      console.warn("输入栈状态卡片写入失败", error);
    }
  }

  private resolveStateCardPath(configured: string): string | null {
    if (path.isAbsolute(configured)) {
      return configured;
    }
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (folder) {
      return path.join(folder.uri.fsPath, configured);
    }
    const document = vscode.window.activeTextEditor?.document;
    if (document && !document.isUntitled) {
      return path.join(path.dirname(document.uri.fsPath), configured);
    }
    if (vscode.workspace.workspaceFolders !== undefined) {
      // No folder/editor yet: keep the path relative to the extension host cwd
      // so the next write still lands somewhere predictable.
      return path.join(process.cwd(), configured);
    }
    return null;
  }

  private async dispatchCommit(): Promise<void> {
    const target = this.targetTracker.resolve();
    if (!target) {
      const message = "没有可用的目标编辑器；输入帧已保留，请先打开一个文本编辑器。";
      void vscode.window.showWarningMessage(`文本创作输入栈：${message}`);
      this.postError(message);
      return;
    }

    const commit = this.runtime.beginEnterCommit();
    if (!commit) {
      this.postError("正在提交，已忽略重复提交。");
      return;
    }

    let committed = false;
    try {
      committed = await this.targetTracker.commit(commit.insertedText);
    } catch {
      committed = false;
    }

    if (committed) {
      this.runtime.finishCommit();
      this.revision += 1;
      this.postView();
      return;
    }

    this.runtime.cancelCommit();
    const message = "提交失败：目标编辑器不可用或编辑被拒绝；输入帧已保留。";
    void vscode.window.showErrorMessage(`文本创作输入栈：${message}`);
    this.postError(message);
  }

  private willCommit(): boolean {
    // Clean tail commits in one Enter from either E or T, and an empty frame
    // commits as a line break. High-miss fence/window Enter is not a commit.
    // Keep commitPending out of this predicate so a duplicate Enter still goes
    // through dispatchCommit() and reports the existing "already committing"
    // guard.
    const [selectionStart, selectionEnd] = this.runtime.getSelectionRange();
    return (
      selectionStart === selectionEnd &&
      this.runtime.cursor === this.runtime.text.length &&
      this.runtime.activeFence === null
    );
  }

  private postView(): void {
    if (!this.view || !this.ready) {
      return;
    }
    const message: HostToWebviewMessage = {
      type: "view",
      view: this.buildView(),
    };
    void this.view.webview.postMessage(message);
  }

  /**
   * Copy through the VS Code clipboard API. The Webview iframe usually cannot
   * write the system clipboard (navigator.clipboard / execCommand fail there),
   * so the host is the authoritative path for this debug action.
   */
  private async copyStateCardToClipboard(): Promise<void> {
    try {
      const text = JSON.stringify(
        {
          at: new Date().toISOString(),
          kernel: "next",
          ...createStateCard(this.runtime),
        },
        null,
        2,
      );
      await vscode.env.clipboard.writeText(text);
      await this.view?.webview.postMessage({
        type: "state-card-copied",
        ok: true,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.view?.webview.postMessage({
        type: "state-card-copied",
        ok: false,
        error: message,
      });
    }
  }

  private postError(text: string): void {
    if (!this.view || !this.ready) {
      return;
    }
    const message: HostToWebviewMessage = { type: "error", message: text };
    void this.view.webview.postMessage(message);
  }
}
