import type { HostToWebviewMessage } from "../../../extension/messages";
import type { FormalView } from "../../../projection/formalView";
import type { KernelClient, KernelCommand } from "./kernelClient";

interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

function acquireApi(): VsCodeApi | null {
  const candidate = (window as Window & { acquireVsCodeApi?: () => VsCodeApi })
    .acquireVsCodeApi;
  return typeof candidate === "function" ? candidate() : null;
}

/**
 * Webview adapter. It only serializes commands and receives FormalView
 * snapshots from the extension host, which owns the InputStackSession.
 */
export class VscodeBridge implements KernelClient {
  private readonly api: VsCodeApi;
  private readonly listeners = new Set<(view: FormalView) => void>();
  private latestView: FormalView | null = null;
  private initialResolver: ((view: FormalView) => void) | null = null;
  private copyResolver: ((ok: boolean) => void) | null = null;
  private copyTimer: number | null = null;

  constructor() {
    const api = acquireApi();
    if (!api) {
      throw new Error("VS Code webview API is unavailable");
    }
    this.api = api;
    window.addEventListener("message", this.handleMessage);
  }

  getInitialView(): Promise<FormalView> {
    if (this.latestView) {
      return Promise.resolve(this.latestView);
    }
    return new Promise<FormalView>((resolve) => {
      this.initialResolver = resolve;
      this.api.postMessage({ type: "ready" });
    });
  }

  subscribe(listener: (view: FormalView) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  send(command: KernelCommand): void {
    this.api.postMessage({ type: "command", command });
  }

  moveActiveLine(direction: -1 | 1): void {
    this.api.postMessage({ type: "move-active-line", direction });
  }

  moveTargetCursor(direction: -1 | 1, select: boolean): void {
    this.api.postMessage({ type: "move-target-cursor", direction, select });
  }

  setUiProfile(profile: "novice" | "advanced"): void {
    this.api.postMessage({ type: "set-ui-profile", profile });
  }

  copyStateCard(): Promise<boolean> {
    this.finishCopy(false);
    return new Promise<boolean>((resolve) => {
      this.copyResolver = resolve;
      // The extension host owns the system clipboard; it replies with
      // state-card-copied. Keep a timeout so a disposed view never hangs.
      this.copyTimer = window.setTimeout(() => this.finishCopy(false), 3000);
      this.api.postMessage({ type: "copy-state-card" });
    });
  }

  private finishCopy(ok: boolean): void {
    if (this.copyTimer !== null) {
      window.clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
    const resolve = this.copyResolver;
    this.copyResolver = null;
    resolve?.(ok);
  }

  dispose(): void {
    window.removeEventListener("message", this.handleMessage);
    this.listeners.clear();
    this.initialResolver = null;
    this.finishCopy(false);
  }

  private readonly handleMessage = (
    event: MessageEvent<HostToWebviewMessage>,
  ): void => {
    const message = event.data;
    if (!message || typeof message !== "object") {
      return;
    }
    if (message.type === "error") {
      console.error("输入栈宿主错误", message.message);
      return;
    }
    if (message.type === "state-card-copied") {
      this.finishCopy(message.ok === true);
      return;
    }
    if (message.type !== "view") {
      return;
    }

    this.latestView = message.view;
    for (const listener of this.listeners) {
      listener(message.view);
    }
    const resolve = this.initialResolver;
    this.initialResolver = null;
    resolve?.(message.view);
  };
}
