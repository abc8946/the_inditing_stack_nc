import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  readReplacementEditFile,
  resolveReplacementConfigFilePath,
  setReplacementEntryEnabled,
  writeReplacementEditFile,
} from "../src/extension/replacementConfigEditor";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("replacement config GUI editor helpers", () => {
  it("resolves relative/absolute/empty config paths", () => {
    expect(resolveReplacementConfigFilePath("C:/ws", ".vscode/text-input-stack.json")).toBe(
      join("C:/ws", ".vscode/text-input-stack.json"),
    );
    expect(resolveReplacementConfigFilePath("C:/ws", "  ")).toBeNull();
    expect(resolveReplacementConfigFilePath(undefined, "C:/abs.json")).toBe("C:/abs.json");
    expect(resolveReplacementConfigFilePath(undefined, "abs.json")).toBeNull();
    expect(resolveReplacementConfigFilePath(undefined, "rel.json")).toBeNull();
  });

  it("writes normalized alias/normal entries and reads them back", () => {
    const dir = mkdtempSync(join(tmpdir(), "replacement-gui-"));
    dirs.push(dir);
    const file = join(dir, "config.json");
    expect(
      writeReplacementEditFile(file, [
        { key: "张三", kind: "normal", targets: [], enabled: true, implicit: false },
        { key: "张叁", kind: "normal", targets: [], enabled: true, implicit: false },
        { key: "張三", kind: "normal", targets: [], enabled: true, implicit: false },
        { key: "李四", kind: "normal", targets: [], enabled: true, implicit: false },
        { key: "李肆", kind: "normal", targets: [], enabled: true, implicit: false },
        { key: "他", kind: "alias", targets: ["他", "她", "它"], enabled: true, implicit: false },
      ]),
    ).toEqual({ ok: true });
    expect(readFileSync(file, "utf8")).toBe(
      [
        "{",
        '  "replacements": [',
        '    "张三", "张叁", "張三", "李四",',
        '    "李肆"',
        "  ],",
        '  "aliases": {',
        '    "他": ["他", "她", "它"]',
        "  }",
        "}",
        "",
      ].join("\n"),
    );
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      replacements: ["张三", "张叁", "張三", "李四", "李肆"],
      aliases: { 他: ["他", "她", "它"] },
    });
    const read = readReplacementEditFile(file);
    expect(read.error).toBeUndefined();
    expect(read.entries).toEqual([
      { key: "张三", kind: "normal", targets: ["张三"], resolvedKey: "zhang,san", enabled: true, implicit: false },
      { key: "张叁", kind: "normal", targets: ["张叁"], resolvedKey: "zhang,san", enabled: true, implicit: false },
      { key: "張三", kind: "normal", targets: ["張三"], resolvedKey: "zhang,san", enabled: true, implicit: false },
      { key: "李四", kind: "normal", targets: ["李四"], resolvedKey: "li,si", enabled: true, implicit: false },
      { key: "李肆", kind: "normal", targets: ["李肆"], resolvedKey: "li,si", enabled: true, implicit: false },
      { key: "他", kind: "alias", targets: ["他", "她", "它"], resolvedKey: "ta", enabled: true, implicit: false },
    ]);
  });

  it("rejects empty keys, invalid entries, and missing paths", () => {
    const dir = mkdtempSync(join(tmpdir(), "replacement-gui-"));
    dirs.push(dir);
    const file = join(dir, "config.json");
    expect(writeReplacementEditFile(file, [{ key: "", kind: "normal", targets: ["甲"], enabled: true, implicit: false }]).ok).toBe(false);
    expect(writeReplacementEditFile(file, [{ key: "他", kind: "alias", targets: [], enabled: true, implicit: false }]).ok).toBe(false);
    expect(writeReplacementEditFile(file, [{ key: "甲", kind: "normal", targets: [], enabled: true, implicit: false }]).ok).toBe(true);
    expect(writeReplacementEditFile(null, [])).toEqual({
      ok: false,
      error: "没有工作区或未配置替换文件路径",
    });
    expect(readReplacementEditFile(null).entries).toEqual([]);
  });

  it("preserves JSONC comments through structured edits, prefix toggles, and additions", () => {
    const dir = mkdtempSync(join(tmpdir(), "replacement-gui-"));
    dirs.push(dir);
    const file = join(dir, "config.json");
    writeFileSync(
      file,
      `{
  // top note
  "replacements": [
    "_张三", // inline note
    // "_李四",
    "_王五"
  ],
  "aliases": {
    // pronoun note
    "_他": ["他", "她", "它"]
  }
}
`,
      "utf8",
    );
    const read = readReplacementEditFile(file);
    expect(read.error).toBeUndefined();
    expect(read.entries.map((entry) => entry.key)).toEqual(["张三", "王五", "他"]);
    expect(setReplacementEntryEnabled(file, "alias:他", false)).toEqual({ ok: true });
    let text = readFileSync(file, "utf8");
    expect(text).toContain("// top note");
    expect(text).toContain("// inline note");
    expect(text).toContain("// pronoun note");
    expect(text).toContain('"#_他"');
    const entries = readReplacementEditFile(file).entries;
    entries.push({
      key: "赵六",
      kind: "normal",
      targets: ["赵六"],
      enabled: true,
      implicit: true,
    });
    expect(writeReplacementEditFile(file, entries)).toEqual({ ok: true });
    text = readFileSync(file, "utf8");
    expect(text).toContain("// top note");
    expect(text).toContain("// inline note");
    expect(text).toContain("// pronoun note");
    expect(text).toContain('"#_他"');
    expect(text).toContain("_赵六");
    expect(readReplacementEditFile(file).error).toBeUndefined();
  });
});
