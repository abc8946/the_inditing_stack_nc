import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { StateRuntime, type StateContainer } from "../src/kernel";
import { StateSessionHost } from "../src/extension/stateSessionHost";
import type { TargetEditorTracker } from "../src/extension/targetEditorTracker";

vi.mock("vscode", () => ({
  window: {
    showErrorMessage: vi.fn(),
    showWarningMessage: vi.fn(),
  },
  env: {
    clipboard: {
      writeText: vi.fn(async () => undefined),
    },
  },
}));

interface HostHarness {
  runtime: StateRuntime;
  host: StateSessionHost;
  commit: ReturnType<typeof vi.fn>;
  posted: unknown[];
  receive: (message: unknown) => void;
}

function createHarness(
  commitImpl: (text: string) => Promise<boolean>,
  targetAvailable = true,
  emptyFrame = false,
): HostHarness {
  const container: StateContainer = {
    kind: "token",
    elements: [{ kind: "token", start: 0, end: 2 }],
  };
  const runtime = new StateRuntime(
    emptyFrame
      ? {}
      : {
          text: "你好",
          containers: [container],
          cursor: 2,
        },
  );
  let receive: ((message: unknown) => void) | null = null;
  const posted: unknown[] = [];
  const view = {
    webview: {
      onDidReceiveMessage: (listener: (message: unknown) => void) => {
        receive = listener;
        return { dispose() {} };
      },
      postMessage: vi.fn(async (message: unknown) => {
        posted.push(message);
        return true;
      }),
    },
    onDidDispose: () => ({ dispose() {} }),
  } as unknown as vscode.WebviewView;

  const target = {
    resolve: vi.fn(() =>
      targetAvailable
        ? {
            editor: {},
            selection: {},
          }
        : null,
    ),
    commit: vi.fn(commitImpl),
  };
  const host = new StateSessionHost(
    runtime,
    target as unknown as TargetEditorTracker,
  );
  host.attachView(view);
  const deliver = (message: unknown): void => {
    if (!receive) {
      throw new Error("Webview message handler was not attached");
    }
    receive(message);
  };
  deliver({ type: "ready" });

  return { runtime, host, commit: target.commit, posted, receive: deliver };
}

function pressEnter(harness: HostHarness): void {
  harness.receive({ type: "command", command: { type: "press-enter" } });
}

function errorMessages(posted: unknown[]): string[] {
  return posted
    .filter(
      (message): message is { type: "error"; message: string } =>
        typeof message === "object" &&
        message !== null &&
        (message as { type?: unknown }).type === "error",
    )
    .map((message) => message.message);
}

describe("StateSessionHost commit transaction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps the frame until the target write succeeds and rejects duplicates", async () => {
    let resolveWrite!: (applied: boolean) => void;
    const harness = createHarness(
      () =>
        new Promise<boolean>((resolve) => {
          resolveWrite = resolve;
        }),
    );

    pressEnter(harness);
    await vi.waitFor(() => expect(harness.commit).toHaveBeenCalledTimes(1));
    expect(harness.commit).toHaveBeenCalledWith("你好\n");
    expect(harness.runtime.commitPending).toBe(true);
    expect(harness.runtime.text).toBe("你好");

    pressEnter(harness);
    expect(harness.commit).toHaveBeenCalledTimes(1);
    expect(errorMessages(harness.posted)).toContain("正在提交，已忽略重复提交。");

    resolveWrite(true);
    await vi.waitFor(() => expect(harness.runtime.text).toBe(""));
    expect(harness.runtime.commitPending).toBe(false);
    expect(harness.runtime.containers).toEqual([]);
  });

  it("keeps the frame and releases the lock when the target write fails", async () => {
    const harness = createHarness(async () => false);

    pressEnter(harness);
    await vi.waitFor(() =>
      expect(vscode.window.showErrorMessage).toHaveBeenCalled(),
    );
    await vi.waitFor(() => expect(harness.runtime.commitPending).toBe(false));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(harness.runtime.text).toBe("你好");
    expect(harness.runtime.containers).toHaveLength(1);

    harness.commit.mockResolvedValueOnce(true);
    pressEnter(harness);
    await vi.waitFor(() => expect(harness.runtime.text).toBe(""));
    expect(harness.commit).toHaveBeenCalledTimes(2);
  });

  it("leaves the frame intact when no target editor is available", async () => {
    const harness = createHarness(async () => true, false);

    pressEnter(harness);
    await vi.waitFor(() =>
      expect(vscode.window.showWarningMessage).toHaveBeenCalled(),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(harness.commit).not.toHaveBeenCalled();
    expect(harness.runtime.text).toBe("你好");
    expect(harness.runtime.commitPending).toBe(false);
  });

  it("copies the debug state card through the VS Code host clipboard", async () => {
    const harness = createHarness(async () => true);

    harness.receive({ type: "copy-state-card" });

    await vi.waitFor(() =>
      expect(vscode.env.clipboard.writeText).toHaveBeenCalledTimes(1),
    );
    const text = vi.mocked(vscode.env.clipboard.writeText).mock.calls[0]?.[0];
    const card = JSON.parse(text ?? "{}");
    expect(card.text).toBe("你好");
    expect(card.mode).toBe("T");
    expect(card.canCommitOnEnter).toBe(true);
    expect(Array.isArray(card.containers)).toBe(true);
    await vi.waitFor(() =>
      expect(harness.posted).toContainEqual({
        type: "state-card-copied",
        ok: true,
      }),
    );
  });

  it("commits an empty frame as a newline through the host transaction", async () => {
    const harness = createHarness(async () => true, true, true);

    pressEnter(harness);
    await vi.waitFor(() => expect(harness.commit).toHaveBeenCalledWith("\n"));
    await vi.waitFor(() => expect(harness.runtime.commitPending).toBe(false));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(harness.commit).toHaveBeenCalledTimes(1);
    expect(harness.runtime.text).toBe("");
    expect(harness.runtime.lastCommit?.insertedText).toBe("\n");
    expect(errorMessages(harness.posted)).toEqual([]);
  });

  it("finalizes an active window on Enter instead of committing to the target", async () => {
    const fence: StateContainer = {
      kind: "fence",
      elements: [{ kind: "token", start: 0, end: 2 }],
      lifecycle: "window",
    };
    const sentinel: StateContainer = { kind: "sentinel", elements: [] };
    const runtime = new StateRuntime({
      text: "甲乙",
      containers: [fence, sentinel],
      cursor: 2,
    });
    const commit = vi.fn(async () => true);
    const target = {
      resolve: vi.fn(() => ({ editor: {}, selection: {} })),
      commit,
    };
    let receive: ((message: unknown) => void) | null = null;
    const view = {
      webview: {
        onDidReceiveMessage: (listener: (message: unknown) => void) => {
          receive = listener;
          return { dispose() {} };
        },
        postMessage: vi.fn(async () => true),
      },
      onDidDispose: () => ({ dispose() {} }),
    } as unknown as vscode.WebviewView;
    const host = new StateSessionHost(
      runtime,
      target as unknown as TargetEditorTracker,
    );
    host.attachView(view);
    const deliver = (message: unknown): void => {
      if (!receive) {
        throw new Error("Webview message handler was not attached");
      }
      receive(message);
    };
    deliver({ type: "ready" });
    deliver({ type: "command", command: { type: "press-enter" } });

    await vi.waitFor(() => expect(fence.kind).toBe("window-group"));
    expect(commit).not.toHaveBeenCalled();
    expect(runtime.commitPending).toBe(false);
    expect(runtime.lastCommit).toBeNull();
  });
});
