import type { CommitResult, InputStackSession, StateRuntime } from "../../kernel";
import type { LocalKernelClient } from "./bridge/localKernelClient";
import type { StateKernelClient } from "./bridge/stateKernelClient";
import type { FormalUi } from "./app";
import { mountFormalUi } from "./app";
import { VscodeBridge } from "./bridge/vscodeBridge";
import { createStateCard } from "../../projection/stateCard";
import type { StateCard } from "../../projection/stateCard";

interface FormalDevState {
  session: InputStackSession;
  client: LocalKernelClient;
  ui: FormalUi | null;
  commits: CommitResult[];
  lastCommit: CommitResult | null;
  lastError: string | null;
}

interface StateFormalDevState {
  runtime: StateRuntime;
  client: StateKernelClient;
  ui: FormalUi | null;
  commits: CommitResult[];
  lastCommit: CommitResult | null;
  lastError: string | null;
  getStateCard: () => StateCard;
}

function hasVsCodeApi(): boolean {
  const api = (window as Window & { acquireVsCodeApi?: unknown }).acquireVsCodeApi;
  return typeof api === "function";
}

async function boot(): Promise<void> {
  const root = document.getElementById("app");
  if (!root) {
    throw new Error("Missing #app root");
  }
  const params = new URLSearchParams(window.location.search);
  const vscodeHost = hasVsCodeApi();
  const hostUi = root.dataset.ui;
  // In the extension V12 is the production UI; `?ui=legacy` remains a
  // development fallback. In the browser harness the old UI stays default
  // until its scenario/smoke suite is migrated, with `?ui=v12` as preview.
  const useV12 = vscodeHost
    ? hostUi !== "legacy" && params.get("ui") !== "legacy"
    : params.get("ui") === "v12";

  if (vscodeHost) {
    const bridge = new VscodeBridge();
    if (useV12) {
      const { mountV12Ui } = await import("./v12Ui");
      await mountV12Ui(root, bridge, { showDevBar: false });
    } else {
      await mountFormalUi(root, bridge);
    }
    return;
  }

  // The StateRuntime path is now the development default; `?kernel=legacy`
  // keeps the old kernel available for comparison and fallback.
  if (params.get("kernel") !== "legacy") {
    const { defaultConfigText, StateRuntime } = await import("../../kernel");
    const { StateKernelClient } = await import("./bridge/stateKernelClient");
    const runtime = new StateRuntime({
      config: defaultConfigText(),
      settings: {
        errorMode: "normal",
        editMode: useV12 ? "character" : "token",
        backspaceSuite: useV12 ? "character" : "token-boundary",
        backspaceInverted: false,
        entryReplaceEnabled: useV12 ? false : true,
        y1Enabled: false,
        appendTrailingNewline: true,
      },
    });
    const dev: StateFormalDevState = {
      runtime,
      client: null as unknown as StateKernelClient,
      ui: null,
      commits: [],
      lastCommit: null,
      lastError: null,
      getStateCard: () => createStateCard(runtime),
    };
    const client = new StateKernelClient(runtime, {
      onCommit: (commit) => {
        dev.commits.push(commit);
        dev.lastCommit = commit;
      },
      onError: (error) => {
        dev.lastError = error instanceof Error ? error.message : String(error);
        console.error("输入栈命令失败", error);
      },
    });
    dev.client = client;
    (window as Window & { __stateFormalDev?: StateFormalDevState }).__stateFormalDev = dev;

    if (useV12) {
      const { mountV12Ui } = await import("./v12Ui");
      await mountV12Ui(root, client, { showDevBar: true });
      return;
    }
    const ui = await mountFormalUi(root, client);
    dev.ui = ui;
    return;
  }

  const { defaultConfigText, InputStackSession } = await import("../../kernel");
  const { LocalKernelClient } = await import("./bridge/localKernelClient");
  const session = new InputStackSession({
    config: defaultConfigText(),
    errorMode: "normal",
    editMode: "token",
    appendTrailingNewline: true,
  });

  const dev: FormalDevState = {
    session,
    client: null as unknown as LocalKernelClient,
    ui: null,
    commits: [],
    lastCommit: null,
    lastError: null,
  };

  const client = new LocalKernelClient(session, {
    onCommit: (commit) => {
      dev.commits.push(commit);
      dev.lastCommit = commit;
    },
    onError: (error) => {
      dev.lastError = error instanceof Error ? error.message : String(error);
      console.error("输入栈命令失败", error);
    },
  });
  dev.client = client;
  (window as Window & { __formalDev?: FormalDevState }).__formalDev = dev;

  const ui = await mountFormalUi(root, client);
  dev.ui = ui;
}

void boot().catch((error: unknown) => {
  console.error("无法启动文本创作输入栈", error);
});
