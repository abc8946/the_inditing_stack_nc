export type HandlerId = string;

export type DispatchOutcome = "unhandled" | "handled" | "handoff";

export interface DispatchResult {
  readonly outcome: DispatchOutcome;
  /** Only valid when outcome is "handoff". */
  readonly handoffTo?: HandlerId;
}

export function unhandled(): DispatchResult {
  return { outcome: "unhandled" };
}

export function handled(): DispatchResult {
  return { outcome: "handled" };
}

export function handoff(handoffTo: HandlerId): DispatchResult {
  return { outcome: "handoff", handoffTo };
}

export interface EventHandler<TEvent, TContext> {
  readonly id: HandlerId;
  readonly name: string;
  /** Fixed numeric priority band; lower values run first. */
  readonly priority: number;
  active: boolean;
  handle(context: TContext, event: TEvent): DispatchResult;
}

export type DispatchTraceStatus =
  | "handled"
  | "unhandled"
  | "handoff"
  | "skipped-inactive"
  | "skipped-visited"
  | "invalid-handoff"
  | "handoff-loop"
  | "handoff-limit";

export interface DispatchTraceEntry {
  readonly handlerId: HandlerId;
  readonly priority?: number;
  readonly status: DispatchTraceStatus;
  readonly handoffTo?: HandlerId;
  readonly detail?: string;
}

export interface DispatchReport {
  readonly handledBy: HandlerId | null;
  readonly trace: readonly DispatchTraceEntry[];
}

export interface EventDispatcherOptions {
  /** Maximum successful handoff hops for one dispatch. */
  readonly maxHandoffHops?: number;
}

interface InvocationState {
  readonly visited: Set<HandlerId>;
  handoffHops: number;
}

/**
 * Generic priority-based event dispatcher.
 *
 * - It does not know fence/window/high-miss semantics.
 * - Handlers can only return unhandled/handled/handoff; they must not call the
 *   dispatcher recursively.
 * - The active handler order is snapshotted at dispatch start. Handlers added
 *   or reactivated during the dispatch are not included in the fallthrough
 *   order for this event; an explicit handoff may still target a currently
 *   registered active handler. Handlers deactivated while a dispatch is
 *   running are skipped.
 * - Failed handoffs are fail-soft: dispatch continues with the next handler
 *   after the requester.
 */
export class EventDispatcher<TEvent, TContext> {
  private readonly handlers = new Map<HandlerId, EventHandler<TEvent, TContext>>();
  private readonly maxHandoffHops: number;

  constructor(options: EventDispatcherOptions = {}) {
    const maxHandoffHops = options.maxHandoffHops ?? 8;
    if (!Number.isInteger(maxHandoffHops) || maxHandoffHops < 0) {
      throw new Error("maxHandoffHops must be a non-negative integer");
    }
    this.maxHandoffHops = maxHandoffHops;
  }

  register(handler: EventHandler<TEvent, TContext>): void {
    if (this.handlers.has(handler.id)) {
      throw new Error(`Handler already registered: ${handler.id}`);
    }
    this.handlers.set(handler.id, handler);
  }

  unregister(handlerId: HandlerId): boolean {
    return this.handlers.delete(handlerId);
  }

  get(handlerId: HandlerId): EventHandler<TEvent, TContext> | undefined {
    return this.handlers.get(handlerId);
  }

  has(handlerId: HandlerId): boolean {
    return this.handlers.has(handlerId);
  }

  setActive(handlerId: HandlerId, active: boolean): boolean {
    const handler = this.handlers.get(handlerId);
    if (!handler) {
      return false;
    }
    handler.active = active;
    return true;
  }

  dispatch(event: TEvent, context: TContext): DispatchReport {
    const snapshot = Array.from(this.handlers.values())
      .filter((handler) => handler.active)
      .sort((a, b) => {
        const byPriority = a.priority - b.priority;
        if (byPriority !== 0) {
          return byPriority;
        }
        return compareHandlerIds(a.id, b.id);
      });

    const trace: DispatchTraceEntry[] = [];
    const state: InvocationState = {
      visited: new Set<HandlerId>(),
      handoffHops: 0,
    };

    for (const handler of snapshot) {
      if (!this.isActive(handler.id)) {
        trace.push({
          handlerId: handler.id,
          priority: handler.priority,
          status: "skipped-inactive",
        });
        continue;
      }
      if (state.visited.has(handler.id)) {
        trace.push({
          handlerId: handler.id,
          priority: handler.priority,
          status: "skipped-visited",
        });
        continue;
      }

      const outcome = this.invoke(handler, event, context, trace, state);

      if (outcome.kind === "handled") {
        return { handledBy: outcome.handlerId, trace };
      }
    }

    return { handledBy: null, trace };
  }

  private invoke(
    handler: EventHandler<TEvent, TContext>,
    event: TEvent,
    context: TContext,
    trace: DispatchTraceEntry[],
    state: InvocationState,
  ): { kind: "handled"; handlerId: HandlerId } | { kind: "unhandled" } {
    if (!this.isActive(handler.id)) {
      trace.push({
        handlerId: handler.id,
        priority: handler.priority,
        status: "skipped-inactive",
      });
      return { kind: "unhandled" };
    }

    state.visited.add(handler.id);
    const result = handler.handle(context, event);
    trace.push({
      handlerId: handler.id,
      priority: handler.priority,
      status: result.outcome,
      handoffTo: result.handoffTo,
    });

    if (result.outcome === "handled") {
      return { kind: "handled", handlerId: handler.id };
    }
    if (result.outcome === "unhandled") {
      return { kind: "unhandled" };
    }

    const targetId = result.handoffTo;
    if (targetId === undefined) {
      trace.push({
        handlerId: handler.id,
        priority: handler.priority,
        status: "invalid-handoff",
        detail: "handoff target is missing",
      });
      return { kind: "unhandled" };
    }

    const target = this.handlers.get(targetId);
    if (!target || !target.active) {
      trace.push({
        handlerId: targetId,
        priority: target?.priority,
        status: "invalid-handoff",
        detail: "handoff target is not registered or inactive",
      });
      return { kind: "unhandled" };
    }

    if (state.visited.has(targetId)) {
      trace.push({
        handlerId: targetId,
        priority: target.priority,
        status: "handoff-loop",
        detail: "handoff target was already visited",
      });
      return { kind: "unhandled" };
    }

    if (state.handoffHops >= this.maxHandoffHops) {
      trace.push({
        handlerId: targetId,
        priority: target.priority,
        status: "handoff-limit",
        detail: `handoff limit ${this.maxHandoffHops} reached`,
      });
      return { kind: "unhandled" };
    }

    state.handoffHops += 1;
    return this.invoke(target, event, context, trace, state);
  }

  private isActive(handlerId: HandlerId): boolean {
    const handler = this.handlers.get(handlerId);
    return handler?.active === true;
  }
}

function compareHandlerIds(a: HandlerId, b: HandlerId): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}
