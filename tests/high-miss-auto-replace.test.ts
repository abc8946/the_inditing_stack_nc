import { describe, expect, it } from "vitest";
import { StateRuntime } from "../src/kernel";

function makeRuntime(options: {
  layout?: Record<string, { row: 0 | 1 | 2; x: number; color?: string }>;
  enabled?: boolean;
} = {}): StateRuntime {
  return new StateRuntime({
    text: "",
    config: {
      replacements: ["_账号", "_截止", "_其他"],
      aliases: { _他: ["他", "她", "它"], _的: ["的", "地", "得"] },
    },
    settings: {
      errorMode: "high",
      protectCount: 0,
      implicitMatchesEnabled: true,
      highMissAutoReplaceEnabled: options.enabled ?? true,
      bubbleLayout: options.layout ?? {
        "normal:账号": { row: 2, x: 0 },
        "normal:截止": { row: 2, x: 40 },
      },
    },
  });
}

function typeInto(runtime: StateRuntime, text: string): void {
  for (const char of text) {
    runtime.dispatch({ kind: "text-input", text: char });
  }
}

describe("high-miss window normal-end auto replacement", () => {
  it("replaces all matching row-3 bubble targets on Space end as one undo step", () => {
    const runtime = makeRuntime();
    // The first high-miss character only opens the fence; the rest is the
    // window text. Use a leading placeholder so the draft is 帐号截至.
    typeInto(runtime, "x帐号截至");
    expect(runtime.activeFence?.lifecycle).toBe("open");
    runtime.dispatch({ kind: "key-press", key: "Space" });
    expect(runtime.activeFence?.lifecycle).toBe("window");
    expect(runtime.text).toBe("帐号截至");
    runtime.dispatch({ kind: "key-press", key: "Space" });
    expect(runtime.activeFence).toBeNull();
    expect(runtime.text).toBe("账号截止");
    expect(runtime.undoLastAutoReplacement()).toBe(true);
    expect(runtime.text).toBe("帐号截至");
    expect(runtime.undoLastAutoReplacement()).toBe(false);
    expect(runtime.redo()).toBe(true);
    expect(runtime.text).toBe("账号截止");
  });

  it("Enter/direct exit does not auto replace", () => {
    const runtime = makeRuntime();
    typeInto(runtime, "x帐号截至");
    runtime.dispatch({ kind: "key-press", key: "Space" });
    expect(runtime.activeFence?.lifecycle).toBe("window");
    runtime.dispatch({ kind: "key-press", key: "Enter" });
    expect(runtime.text).toBe("帐号截至");
    expect(runtime.undoLastAutoReplacement()).toBe(false);
  });

  it("master switch off, rows 0/1, and aliases without row-3 bubble do not participate", () => {
    const off = makeRuntime({ enabled: false });
    typeInto(off, "x帐号截至");
    off.dispatch({ kind: "key-press", key: "Space" });
    off.dispatch({ kind: "key-press", key: "Space" });
    expect(off.text).toBe("帐号截至");
    const wrongRows = makeRuntime({
      layout: {
        "normal:账号": { row: 1, x: 0 },
        "alias:他": { row: 1, x: 20 },
      },
    });
    typeInto(wrongRows, "x帐号她");
    wrongRows.dispatch({ kind: "key-press", key: "Space" });
    wrongRows.dispatch({ kind: "key-press", key: "Space" });
    expect(wrongRows.text).toBe("帐号她");
  });

  it("alias row-3 bubble auto replaces with its current default word", () => {
    const simple = makeRuntime({ layout: { "alias:他": { row: 2, x: 0 } } });
    typeInto(simple, "x她");
    simple.dispatch({ kind: "key-press", key: "Space" });
    simple.dispatch({ kind: "key-press", key: "Space" });
    expect(simple.text).toBe("他");
  });
});
