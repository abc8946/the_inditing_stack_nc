import { describe, expect, it } from "vitest";
import {
  EventDispatcher,
  handled,
  handoff,
  unhandled,
  type DispatchResult,
  type EventHandler,
} from "../src/kernel/eventDispatcher";

interface TestEvent {
  kind: string;
}

interface TestContext {
  calls: string[];
}

function makeHandler(
  id: string,
  priority: number,
  fn: (context: TestContext, event: TestEvent) => DispatchResult,
  active = true,
): EventHandler<TestEvent, TestContext> {
  return {
    id,
    name: id,
    priority,
    active,
    handle(context, event) {
      return fn(context, event);
    },
  };
}

describe("EventDispatcher", () => {
  it("runs active handlers by priority and stops at handled", () => {
    const dispatcher = new EventDispatcher<TestEvent, TestContext>();
    const context: TestContext = { calls: [] };

    dispatcher.register(
      makeHandler("low", 10, () => {
        context.calls.push("low");
        return unhandled();
      }),
    );
    dispatcher.register(
      makeHandler("high", 0, () => {
        context.calls.push("high");
        return unhandled();
      }),
    );
    dispatcher.register(
      makeHandler("handled-mid", 5, () => {
        context.calls.push("handled-mid");
        return handled();
      }),
    );

    const report = dispatcher.dispatch({ kind: "test" }, context);

    expect(context.calls).toEqual(["high", "handled-mid"]);
    expect(report.handledBy).toBe("handled-mid");
    expect(report.trace.map((entry) => entry.handlerId)).toEqual(["high", "handled-mid"]);
  });

  it("uses HandlerId as a stable tie-break inside one priority band", () => {
    const dispatcher = new EventDispatcher<TestEvent, TestContext>();
    const context: TestContext = { calls: [] };

    for (const id of ["b", "a", "c"]) {
      dispatcher.register(
        makeHandler(id, 1, () => {
          context.calls.push(id);
          return unhandled();
        }),
      );
    }

    const report = dispatcher.dispatch({ kind: "test" }, context);

    expect(context.calls).toEqual(["a", "b", "c"]);
    expect(report.handledBy).toBeNull();
  });

  it("skips an inactive handler and can be controlled with setActive", () => {
    const dispatcher = new EventDispatcher<TestEvent, TestContext>();
    const context: TestContext = { calls: [] };

    dispatcher.register(
      makeHandler("inactive", 0, () => {
        context.calls.push("inactive");
        return handled();
      }, false),
    );
    dispatcher.register(
      makeHandler("active", 1, () => {
        context.calls.push("active");
        return handled();
      }),
    );

    const first = dispatcher.dispatch({ kind: "test" }, context);
    expect(first.handledBy).toBe("active");
    expect(context.calls).toEqual(["active"]);

    expect(dispatcher.setActive("inactive", true)).toBe(true);
    expect(dispatcher.setActive("missing", true)).toBe(false);
    const second = dispatcher.dispatch({ kind: "test" }, context);
    expect(second.handledBy).toBe("inactive");
    expect(context.calls).toEqual(["active", "inactive"]);
  });

  it("does not fall through to a handler deactivated by an earlier handler", () => {
    const dispatcher = new EventDispatcher<TestEvent, TestContext>();
    const context: TestContext = { calls: [] };

    dispatcher.register(
      makeHandler("first", 0, () => {
        context.calls.push("first");
        dispatcher.unregister("second");
        return unhandled();
      }),
    );
    dispatcher.register(
      makeHandler("second", 1, () => {
        context.calls.push("second");
        return handled();
      }),
    );
    dispatcher.register(
      makeHandler("third", 2, () => {
        context.calls.push("third");
        return handled();
      }),
    );

    const report = dispatcher.dispatch({ kind: "test" }, context);

    expect(context.calls).toEqual(["first", "third"]);
    expect(report.handledBy).toBe("third");
    expect(report.trace.some((entry) => entry.status === "skipped-inactive")).toBe(true);
  });

  it("does not invoke a handler activated during the same dispatch", () => {
    const dispatcher = new EventDispatcher<TestEvent, TestContext>();
    const context: TestContext = { calls: [] };

    dispatcher.register(
      makeHandler("added-mid-dispatch", 0, () => {
        context.calls.push("added-mid-dispatch");
        return handled();
      }, false),
    );
    dispatcher.register(
      makeHandler("first", 1, () => {
        context.calls.push("first");
        dispatcher.setActive("added-mid-dispatch", true);
        return unhandled();
      }),
    );

    const report = dispatcher.dispatch({ kind: "test" }, context);
    expect(report.handledBy).toBeNull();
    expect(context.calls).toEqual(["first"]);

    const next = dispatcher.dispatch({ kind: "test" }, context);
    expect(next.handledBy).toBe("added-mid-dispatch");
  });

  it("handoffs directly to an active handler", () => {
    const dispatcher = new EventDispatcher<TestEvent, TestContext>();
    const context: TestContext = { calls: [] };

    dispatcher.register(
      makeHandler("tail", 0, () => {
        context.calls.push("tail");
        return handoff("window");
      }),
    );
    dispatcher.register(
      makeHandler("window", 1, () => {
        context.calls.push("window");
        return handled();
      }),
    );

    const report = dispatcher.dispatch({ kind: "tail" }, context);

    expect(context.calls).toEqual(["tail", "window"]);
    expect(report.handledBy).toBe("window");
    expect(report.trace.map((entry) => entry.status)).toEqual([
      "handoff",
      "handled",
    ]);
  });

  it("continues after the requester when a handoff target is unhandled", () => {
    const dispatcher = new EventDispatcher<TestEvent, TestContext>();
    const context: TestContext = { calls: [] };

    dispatcher.register(
      makeHandler("requester", 0, () => {
        context.calls.push("requester");
        return handoff("target");
      }),
    );
    dispatcher.register(
      makeHandler("target", 1, () => {
        context.calls.push("target");
        return unhandled();
      }),
    );
    dispatcher.register(
      makeHandler("fallback", 2, () => {
        context.calls.push("fallback");
        return handled();
      }),
    );

    const report = dispatcher.dispatch({ kind: "test" }, context);

    expect(context.calls).toEqual(["requester", "target", "fallback"]);
    expect(report.handledBy).toBe("fallback");
    expect(report.trace.some((entry) => entry.status === "skipped-visited")).toBe(true);
  });

  it("falls back when a handoff target is missing", () => {
    const dispatcher = new EventDispatcher<TestEvent, TestContext>();
    const context: TestContext = { calls: [] };

    dispatcher.register(
      makeHandler("requester", 0, () => {
        context.calls.push("requester");
        return handoff("missing");
      }),
    );
    dispatcher.register(
      makeHandler("fallback", 1, () => {
        context.calls.push("fallback");
        return handled();
      }),
    );

    const report = dispatcher.dispatch({ kind: "test" }, context);

    expect(report.handledBy).toBe("fallback");
    expect(context.calls).toEqual(["requester", "fallback"]);
    expect(report.trace).toContainEqual(
      expect.objectContaining({ status: "invalid-handoff" }),
    );
  });

  it("falls back when a handoff target becomes inactive before handoff", () => {
    const dispatcher = new EventDispatcher<TestEvent, TestContext>();
    const context: TestContext = { calls: [] };

    dispatcher.register(
      makeHandler("requester", 0, () => {
        context.calls.push("requester");
        dispatcher.setActive("target", false);
        return handoff("target");
      }),
    );
    dispatcher.register(
      makeHandler("target", 1, () => {
        context.calls.push("target");
        return handled();
      }),
    );
    dispatcher.register(
      makeHandler("fallback", 2, () => {
        context.calls.push("fallback");
        return handled();
      }),
    );

    const report = dispatcher.dispatch({ kind: "test" }, context);

    expect(report.handledBy).toBe("fallback");
    expect(context.calls).toEqual(["requester", "fallback"]);
    expect(report.trace).toContainEqual(
      expect.objectContaining({ handlerId: "target", status: "invalid-handoff" }),
    );
  });

  it("detects handoff loops and keeps dispatching lower handlers", () => {
    const dispatcher = new EventDispatcher<TestEvent, TestContext>();
    const context: TestContext = { calls: [] };

    dispatcher.register(
      makeHandler("a", 0, () => {
        context.calls.push("a");
        return handoff("b");
      }),
    );
    dispatcher.register(
      makeHandler("b", 1, () => {
        context.calls.push("b");
        return handoff("a");
      }),
    );
    dispatcher.register(
      makeHandler("c", 2, () => {
        context.calls.push("c");
        return handled();
      }),
    );

    const report = dispatcher.dispatch({ kind: "test" }, context);

    expect(context.calls).toEqual(["a", "b", "c"]);
    expect(report.handledBy).toBe("c");
    expect(report.trace.some((entry) => entry.status === "handoff-loop")).toBe(true);
  });

  it("enforces the handoff hop limit", () => {
    const dispatcher = new EventDispatcher<TestEvent, TestContext>({
      maxHandoffHops: 1,
    });
    const context: TestContext = { calls: [] };

    dispatcher.register(
      makeHandler("a", 0, () => {
        context.calls.push("a");
        return handoff("b");
      }),
    );
    dispatcher.register(
      makeHandler("b", 1, () => {
        context.calls.push("b");
        return handoff("c");
      }),
    );
    dispatcher.register(
      makeHandler("c", 2, () => {
        context.calls.push("c");
        return handled();
      }),
    );

    const report = dispatcher.dispatch({ kind: "test" }, context);

    expect(report.handledBy).toBe("c");
    expect(context.calls).toEqual(["a", "b", "c"]);
    expect(report.trace.some((entry) => entry.status === "handoff-limit")).toBe(true);
  });

  it("rejects duplicate handler ids and supports unregister", () => {
    const dispatcher = new EventDispatcher<TestEvent, TestContext>();
    dispatcher.register(makeHandler("same", 0, () => handled()));

    expect(() => dispatcher.register(makeHandler("same", 0, () => handled()))).toThrow(
      /already registered/,
    );
    expect(dispatcher.has("same")).toBe(true);
    expect(dispatcher.unregister("same")).toBe(true);
    expect(dispatcher.unregister("same")).toBe(false);
    expect(dispatcher.has("same")).toBe(false);
  });

  it("rejects an invalid maxHandoffHops", () => {
    expect(() => new EventDispatcher<TestEvent, TestContext>({ maxHandoffHops: -1 })).toThrow(
      /maxHandoffHops/,
    );
    expect(() => new EventDispatcher<TestEvent, TestContext>({ maxHandoffHops: 1.5 })).toThrow(
      /maxHandoffHops/,
    );
  });
});
