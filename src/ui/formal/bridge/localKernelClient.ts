import { applyKernelCommand } from "../../../bridge/kernelCommands";
import type { CommitResult, InputStackSession } from "../../../kernel";
import { createFormalView, type FormalView } from "../../../projection/formalView";
import type { KernelClient, KernelCommand } from "./kernelClient";

export interface LocalKernelClientOptions {
  onCommit?: (commit: CommitResult) => void;
  onError?: (error: unknown) => void;
}

/**
 * Browser development adapter. It applies commands synchronously to the same
 * public kernel methods the extension host uses and publishes a fresh view.
 */
export class LocalKernelClient implements KernelClient {
  private revision = 0;
  private readonly listeners = new Set<(view: FormalView) => void>();
  private readonly onCommit?: (commit: CommitResult) => void;
  private readonly onError?: (error: unknown) => void;

  constructor(
    private readonly session: InputStackSession,
    options: LocalKernelClientOptions = {},
  ) {
    this.onCommit = options.onCommit;
    this.onError = options.onError;
  }

  get lastCommit(): CommitResult | null {
    return this.lastCommitValue;
  }

  private lastCommitValue: CommitResult | null = null;

  getInitialView(): Promise<FormalView> {
    return Promise.resolve(createFormalView(this.session, this.revision));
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
      applied = applyKernelCommand(this.session, command);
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

  private emit(): void {
    const view = createFormalView(this.session, this.revision);
    for (const listener of this.listeners) {
      listener(view);
    }
  }

  dispose(): void {
    this.listeners.clear();
  }
}
