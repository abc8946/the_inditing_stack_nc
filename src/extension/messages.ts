import type { KernelCommand } from "../ui/formal/bridge/kernelClient";
import type { FormalView } from "../projection/formalView";

export type WebviewToHostMessage =
  | { type: "ready" }
  | { type: "command"; command: KernelCommand }
  | { type: "move-active-line"; direction: -1 | 1 }
  | { type: "move-target-cursor"; direction: -1 | 1; select: boolean }
  | { type: "set-ui-profile"; profile: "novice" | "advanced" }
  | { type: "copy-state-card" };

export type HostToWebviewMessage =
  | { type: "view"; view: FormalView }
  | { type: "error"; message: string }
  | { type: "state-card-copied"; ok: boolean; error?: string };
