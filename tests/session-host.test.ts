import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";
import { InputStackSession } from "../src/kernel";
import { FormalSessionHost } from "../src/extension/formalSessionHost";
import type { TargetEditorTracker } from "../src/extension/targetEditorTracker";

vi.mock("vscode", () => ({
  window: {
    showErrorMessage: vi.fn(),
    showWarningMessage: vi.fn(),
  },
}));

interface HostHarness {
  session: InputStackSession;
  host: FormalSessionHost;
  commit: ReturnType<typeof vi.fn>;
  posted: unknown[];
  receive: (message: unknown) => void;
}

function createHarness(
  commitImpl: (text: string) => Promise<boolean>,
  targetAvailable = true,
): HostHarness {
  const session = new InputStackSession({ config: {} });
  session.insertText("你好");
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
  const host = new FormalSessionHost(
    session,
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

  return {
    session,
    host,
    commit: target.commit,
    posted,
    receive: deliver,
  };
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

describe("FormalSessionHost commit transaction", () => {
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
    expect(harness.session.getState()).toMatchObject({
      text: "你好",
      commitPending: true,
    });

    pressEnter(harness);
    expect(harness.commit).toHaveBeenCalledTimes(1);
    expect(errorMessages(harness.posted)).toContain("正在提交，已忽略重复提交。");

    resolveWrite(true);
    await vi.waitFor(() => expect(harness.session.getState().text).toBe(""));
    expect(harness.session.getState().commitPending).toBe(false);
  });

  it("keeps the frame and releases the lock when the target write fails", async () => {
    const harness = createHarness(async () => false);

    pressEnter(harness);
    await vi.waitFor(() =>
      expect(vscode.window.showErrorMessage).toHaveBeenCalled(),
    );
    await vi.waitFor(() =>
      expect(harness.session.getState().commitPending).toBe(false),
    );
    // Let the queue's finally() release the receipt-time submission flag.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(harness.session.getState().text).toBe("你好");
    expect(harness.session.getState().canUndo).toBe(true);

    harness.commit.mockResolvedValueOnce(true);
    pressEnter(harness);
    await vi.waitFor(() => expect(harness.session.getState().text).toBe(""));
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
    expect(harness.session.getState().text).toBe("你好");
    expect(harness.session.getState().commitPending).toBe(false);
  });
});
