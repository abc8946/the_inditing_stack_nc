import { applyStateKernelCommand } from "../../../bridge/stateKernelCommands";
import { createStateCard } from "../../../projection/stateCard";
import { copyTextToClipboard } from "./clipboard";
import type { CommitResult, StateRuntime } from "../../../kernel";
import { createStateFormalView } from "../../../projection/stateView";
import type { KernelClient, KernelCommand } from "./kernelClient";
import type { FormalView } from "../../../projection/formalView";

export interface StateKernelClientOptions {
  onCommit?: (commit: CommitResult) => void;
  onError?: (error: unknown) => void;
}

/**
 * Compatibility KernelClient backed by the new StateRuntime. It is a parallel
 * client for this migration stage; the formal UI still defaults to the old
 * LocalKernelClient until feature parity is complete.
 */
export class StateKernelClient implements KernelClient {
  private revision = 0;
  private readonly listeners = new Set<(view: FormalView) => void>();
  private readonly onCommit?: (commit: CommitResult) => void;
  private readonly onError?: (error: unknown) => void;
  private lastCommitValue: CommitResult | null = null;

  constructor(
    private readonly runtime: StateRuntime,
    options: StateKernelClientOptions = {},
  ) {
    this.onCommit = options.onCommit;
    this.onError = options.onError;
  }

  get lastCommit(): CommitResult | null {
    return this.lastCommitValue;
  }

  getDebugStateCard(): unknown {
    return createStateCard(this.runtime);
  }

  async copyStateCard(): Promise<boolean> {
    return copyTextToClipboard(
      JSON.stringify(
        {
          at: new Date().toISOString(),
          kernel: "next",
          ...createStateCard(this.runtime),
        },
        null,
        2,
      ),
    );
  }

  get commitPending(): boolean {
    return this.runtime.commitPending;
  }

  finishCommit(): boolean {
    const finished = this.runtime.finishCommit();
    if (finished) {
      this.revision += 1;
      this.emit();
    }
    return finished;
  }

  cancelCommit(): boolean {
    return this.runtime.cancelCommit();
  }

  getInitialView(): Promise<FormalView> {
    return Promise.resolve(createStateFormalView(this.runtime, this.revision));
  }

  subscribe(listener: (view: FormalView) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  send(command: KernelCommand): void {
    let applied;
    try {
      applied = applyStateKernelCommand(this.runtime, command);
    } catch (error) {
      this.onError?.(error);
      return;
    }
    if (applied.commit) {
      this.lastCommitValue = applied.commit;
      this.onCommit?.(applied.commit);
    }
    this.revision += 1;
    this.emit();
  }

  dispose(): void {
    this.listeners.clear();
  }

  private emit(): void {
    const view = createStateFormalView(this.runtime, this.revision);
    for (const listener of this.listeners) {
      listener(view);
    }
  }
}
