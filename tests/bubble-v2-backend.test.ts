import { describe, expect, it } from "vitest";
import { parseReplacementConfig, StateRuntime } from "../src/kernel";

describe("bubble v2 config prefixes and JSONC", () => {
  it("parses explicit/implicit/disabled prefixes for replacements and aliases", () => {
    const config = parseReplacementConfig(`{
      // human note only
      "replacements": ["张三", "_李四", "#王五", "#_赵六",],
      "aliases": {
        "他": ["他", "她", "它"],
        "_某": ["甲", "乙"],
        "#旧": ["旧", "旧2"],
        "#_隐": ["隐", "隐2"],
      },
    }`);
    expect(config.managedActivation).toBe(true);
    expect(config.items.map((item) => item.key)).toEqual([
      "zhang,san",
      "li,si",
      "wang,wu",
      "zhao,liu",
      "ta",
      "mou",
      "jiu",
      "yin",
    ]);
    const anchorFlags = config.items
      .filter((item) => item.kind === "normal")
      .map((item) => item.anchors?.[0]);
    expect(anchorFlags).toEqual([
      { text: "张三", enabled: true, implicit: false },
      { text: "李四", enabled: true, implicit: true },
      { text: "王五", enabled: false, implicit: false },
      { text: "赵六", enabled: false, implicit: true },
    ]);
    const aliases = config.items.filter((item) => item.kind === "alias");
    expect(aliases.map((item) => [item.sourceText, item.enabled, item.implicit])).toEqual([
      ["他", true, false],
      ["某", true, true],
      ["旧", false, false],
      ["隐", false, true],
    ]);
  });

  it("rejects illegal prefix combinations", () => {
    for (const bad of ["__张三", "_#张三", "##张三", "#__张三", "#", "_", "#_"]) {
      expect(() =>
        parseReplacementConfig({ replacements: [bad], aliases: {} }),
      ).toThrow(/前缀/);
    }
  });
});

describe("bubble v2 managed activation and priority", () => {
  const config = {
    replacements: ["张三", "_李四", "#王五", "#_赵六"],
    aliases: {
      他: ["他", "她", "它"],
      _某: ["甲", "乙"],
      旧: ["旧", "旧2"],
    },
  };

  it("only activates explicit-panel, enabled implicit, and ignores disabled entries", () => {
    const text = "张三李四王五赵六他某旧";
    const noImplicit = new StateRuntime({
      text,
      config,
      settings: { errorMode: "normal", protectCount: 0, implicitMatchesEnabled: false },
    });
    expect(noImplicit.matches).toEqual([]);
    const withImplicit = new StateRuntime({
      text,
      config,
      settings: { errorMode: "normal", protectCount: 0, implicitMatchesEnabled: true },
    });
    expect(withImplicit.matches.map((match) => match.text)).toEqual(["李四", "某"]);
    withImplicit.setBubbleLayout({
      "normal:张三": { row: 0, x: 0 },
      "alias:他": { row: 0, x: 40 },
    });
    expect(withImplicit.matches.map((match) => match.text)).toEqual(["张三", "李四", "他", "某"]);
    // # disabled entries never appear even when implicit matches are enabled.
    expect(withImplicit.matches.some((match) => match.text === "王五" || match.text === "旧")).toBe(false);
  });

  it("promotes the anchor whose bubble is on the panel ahead of config order", () => {
    const runtime = new StateRuntime({
      text: "张三",
      config: { replacements: ["_张三", "_张叁"], aliases: {} },
      settings: {
        errorMode: "normal",
        protectCount: 0,
        implicitMatchesEnabled: true,
        bubbleLayout: { "normal:张叁": { row: 2, x: 10 } },
      },
    });
    expect(runtime.matches).toHaveLength(1);
    expect(runtime.matches[0]?.item.targets).toEqual(["张叁", "张三"]);
    expect(runtime.getFocusCandidateInfo()?.defaultTarget).toBe("张叁");
  });
});
