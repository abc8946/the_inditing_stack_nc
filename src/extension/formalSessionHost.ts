import * as vscode from "vscode";
import { applyKernelCommand } from "../bridge/kernelCommands";
import type { InputStackSession } from "../kernel";
import { createFormalView, type FormalView } from "../projection/formalView";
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

/**
 * Owns the one InputStackSession for the extension and bridges commands from
 * the webview view. The session survives webview disposal/hide, which keeps
 * D, mode, frame text and undo history intact.
 */
export class FormalSessionHost implements vscode.Disposable {
  private view: vscode.WebviewView | null = null;
  private ready = false;
  private revision = 0;
  private commandQueue: Promise<void> = Promise.resolve();
  private queuedCommit: KernelCommand | null = null;
  private viewDisposables: vscode.Disposable[] = [];

  constructor(
    readonly session: InputStackSession,
    private readonly targetTracker: TargetEditorTracker,
    private readonly onProfileChange?: (profile: "novice" | "advanced") => void,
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
    return createFormalView(this.session, this.revision);
  }

  /** Session was changed outside a webview command (for example config reload). */
  notify(): void {
    this.revision += 1;
    this.postView();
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
        this.onProfileChange?.(message.profile);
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

    // A target write is asynchronous. Guard duplicate submissions from the
    // moment a commit-triggering Enter is received until that write settles.
    // The kernel's beginCommit lock covers the in-flight part; queuedCommit
    // covers the gap while earlier commands are still draining.
    if (command.type === "press-enter" && this.willCommit()) {
      if (this.queuedCommit !== null || this.session.getState().commitPending) {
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
      return;
    }

    try {
      applyKernelCommand(this.session, command);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void vscode.window.showErrorMessage(`文本创作输入栈：${message}`);
      this.postError(message);
      return;
    }

    this.revision += 1;
    this.postView();
  }

  private async dispatchCommit(): Promise<void> {
    const target = this.targetTracker.resolve();
    if (!target) {
      const message = "没有可用的目标编辑器；输入帧已保留，请先打开一个文本编辑器。";
      void vscode.window.showWarningMessage(`文本创作输入栈：${message}`);
      this.postError(message);
      return;
    }

    const commit = this.session.beginCommit();
    if (!commit) {
      // The receipt-time guard should already reject this. Do not write
      // anything and keep the frame in place if it is ever reached.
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
      // The target write succeeded; only now is the frame cleared.
      this.session.finishCommit();
      this.revision += 1;
      this.postView();
      return;
    }

    // The target write failed. Release the lock but keep the frame intact so
    // the user can retry or copy the content elsewhere.
    this.session.cancelCommit();
    const message = "提交失败：目标编辑器不可用或编辑被拒绝；输入帧已保留。";
    void vscode.window.showErrorMessage(`文本创作输入栈：${message}`);
    this.postError(message);
  }

  private willCommit(): boolean {
    const state = this.session.getState();
    return state.text.length > 0 && !(state.errorMode === "high" && state.fence !== null);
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

  private postError(text: string): void {
    if (!this.view || !this.ready) {
      return;
    }
    const message: HostToWebviewMessage = { type: "error", message: text };
    void this.view.webview.postMessage(message);
  }
}
