import * as fs from "node:fs";
import * as path from "node:path";
import {
  applyEdits,
  findNodeAtLocation,
  modify,
  parse as parseJsonc,
  parseTree,
} from "jsonc-parser";
import { parseReplacementConfig } from "../kernel";

export interface ReplacementEditEntry {
  /** Authoritative raw Chinese match name (never a pinyin key). */
  key: string;
  kind: "normal" | "alias";
  targets: string[];
  /** Derived runtime key (pinyin for the current match name), when known. */
  resolvedKey?: string;
  enabled: boolean;
  implicit: boolean;
}

export interface ReplacementEditReadResult {
  entries: ReplacementEditEntry[];
  raw: Record<string, unknown>;
  error?: string;
}

export function resolveReplacementConfigFilePath(
  workspaceFolderPath: string | undefined,
  configuredPath: string,
): string | null {
  const configured = configuredPath.trim();
  if (configured.length === 0) {
    return null;
  }
  if (path.isAbsolute(configured)) {
    return configured;
  }
  return workspaceFolderPath ? path.join(workspaceFolderPath, configured) : null;
}

export function readReplacementEditFile(filePath: string | null): ReplacementEditReadResult {
  if (!filePath) {
    return { entries: [], raw: {} };
  }
  try {
    const parsed = parseJsonc(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { entries: [], raw: {}, error: "替换配置必须是 JSON 对象" };
    }
    const config = parseReplacementConfig(parsed);
    return {
      entries: config.items.flatMap((item): ReplacementEditEntry[] => {
        const managed = config.managedActivation === true;
        if (item.kind === "normal") {
          const anchors =
            item.anchors ??
            item.targets.map((word) => ({
              text: word,
              // Legacy pinyin-key configs were always-on; when migrated to
              // managed text keep them effective by writing the _ prefix.
              enabled: true,
              implicit: !managed,
            }));
          return anchors.map((anchor) => ({
            key: anchor.text,
            kind: "normal" as const,
            targets: [anchor.text],
            resolvedKey: item.key,
            enabled: anchor.enabled,
            implicit: anchor.implicit,
          }));
        }
        return [
          {
            key: item.sourceText ?? item.key,
            kind: "alias" as const,
            targets: [...item.targets],
            resolvedKey: item.key,
            enabled: item.enabled !== false,
            implicit: item.implicit === true || (!managed && item.enabled === undefined),
          },
        ];
      }),
      raw: parsed as Record<string, unknown>,
    };
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "ENOENT") {
      return { entries: [], raw: {} };
    }
    return {
      entries: [],
      raw: {},
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function writeReplacementEditFile(
  filePath: string | null,
  entries: readonly ReplacementEditEntry[],
): { ok: boolean; error?: string } {
  if (!filePath) {
    return { ok: false, error: "没有工作区或未配置替换文件路径" };
  }
  try {
    const replacements: string[] = [];
    const aliases: Record<string, string[]> = {};
    for (const entry of entries) {
      const source = entry.key.trim();
      if (!source) {
        return { ok: false, error: "匹配项名不能为空" };
      }
      const targets = entry.targets.map((target) => target.trim()).filter(Boolean);
      if (entry.kind === "alias") {
        const prefix = `${entry.enabled === false ? "#" : ""}${entry.implicit ? "_" : ""}`;
        aliases[`${prefix}${source}`] = targets;
      } else {
        // 普通项只是锚点：用户仅填写要锚定的原始字符串，不配置候选。
        const prefix = `${entry.enabled === false ? "#" : ""}${entry.implicit ? "_" : ""}`;
        const rawWord = `${prefix}${source}`;
        if (!replacements.includes(rawWord)) {
          replacements.push(rawWord);
        }
      }
    }
    const record = { replacements, aliases };
    parseReplacementConfig(record);
    let existingText: string | null = null;
    try {
      existingText = fs.readFileSync(filePath, "utf8");
    } catch {
      existingText = null;
    }
    const nextText =
      existingText !== null && hasJsoncComments(existingText)
        ? editCanonicalReplacementText(existingText, replacements, aliases)
        : null;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(
      filePath,
      nextText ?? formatReplacementConfigText(replacements, aliases),
      "utf8",
    );
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function hasJsoncComments(text: string): boolean {
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "/" && (text[index + 1] === "/" || text[index + 1] === "*")) {
      return true;
    }
  }
  return false;
}

function stripManagedPrefix(raw: string): string {
  return raw.startsWith("#_")
    ? raw.slice(2)
    : raw.startsWith("#") || raw.startsWith("_")
      ? raw.slice(1)
      : raw;
}

function modifyJsonc(
  text: string,
  targetPath: (string | number)[],
  value: unknown,
): string {
  const edits = modify(text, targetPath, value, {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" },
  });
  return applyEdits(text, edits);
}

/**
 * Structured edit for canonical files: existing elements and aliases are
 * updated/renamed/removed in place so user comments and surrounding layout
 * survive GUI saves and trash prefix toggles. Legacy pinyin-key files and files
 * without canonical sections fall back to the readable fresh formatter.
 */
function editCanonicalReplacementText(
  original: string,
  replacements: readonly string[],
  aliases: Readonly<Record<string, readonly string[]>>,
): string | null {
  const tree = parseTree(original);
  if (!tree || tree.type !== "object") return null;
  const repNode = findNodeAtLocation(tree, ["replacements"]);
  const aliasNode = findNodeAtLocation(tree, ["aliases"]);
  if (!repNode || repNode.type !== "array" || !aliasNode || aliasNode.type !== "object") {
    return null;
  }
  let text = original;
  const existingRep = (repNode.children ?? []).map((node) => String(node.value));
  const desiredByCanonical = new Map(
    replacements.map((raw) => [stripManagedPrefix(raw), raw]),
  );
  const matchedExisting = new Set<number>();
  // Update existing prefixes/values in place (ascending index keeps paths valid).
  for (let index = 0; index < existingRep.length; index += 1) {
    const currentRaw = existingRep[index]!;
    const canonical = stripManagedPrefix(currentRaw);
    const desired = desiredByCanonical.get(canonical);
    if (desired === undefined) continue;
    matchedExisting.add(index);
    if (desired !== currentRaw) {
      text = modifyJsonc(text, ["replacements", index], desired);
    }
  }
  // Remove entries no longer desired, descending so earlier indices stay valid.
  for (let index = existingRep.length - 1; index >= 0; index -= 1) {
    if (!matchedExisting.has(index)) {
      text = modifyJsonc(text, ["replacements", index], undefined);
    }
  }
  // Append new replacement words at the end of the array.
  const appended: string[] = [];
  for (const raw of replacements) {
    const canonical = stripManagedPrefix(raw);
    const alreadyExisting = existingRep.some(
      (existing, index) => matchedExisting.has(index) && stripManagedPrefix(existing) === canonical,
    );
    if (!alreadyExisting) appended.push(raw);
  }
  const keptCount = existingRep.length - (existingRep.length - matchedExisting.size);
  appended.forEach((raw, offset) => {
    text = modifyJsonc(text, ["replacements", keptCount + offset], raw);
  });
  // Aliases: rename keys/preserve comments, update target arrays, remove, append.
  const existingAliasNames = (aliasNode.children ?? []).map((property) =>
    String(property.children?.[0]?.value ?? ""),
  );
  const desiredAliasByCanonical = new Map(
    Object.keys(aliases).map((raw) => [stripManagedPrefix(raw), raw]),
  );
  const matchedAliases = new Set<string>();
  for (const oldName of existingAliasNames) {
    const canonical = stripManagedPrefix(oldName);
    const desiredName = desiredAliasByCanonical.get(canonical);
    if (desiredName === undefined) continue;
    matchedAliases.add(oldName);
    if (desiredName !== oldName) {
      const freshTree = parseTree(text);
      // findNodeAtLocation cannot address property keys; locate the property
      // node directly and replace only its key token.
      const aliasesNow = freshTree ? findNodeAtLocation(freshTree, ["aliases"]) : undefined;
      const propertyNode = aliasesNow?.children?.find(
        (node) => String(node.children?.[0]?.value ?? "") === oldName,
      );
      const keyNode = propertyNode?.children?.[0];
      if (keyNode) {
        text = applyEdits(text, [
          {
            offset: keyNode.offset,
            length: keyNode.length,
            content: JSON.stringify(desiredName),
          },
        ]);
      }
    }
    const targetValue = aliases[desiredName] ?? [];
    text = modifyJsonc(text, ["aliases", desiredName], [...targetValue]);
  }
  for (let index = existingAliasNames.length - 1; index >= 0; index -= 1) {
    const oldName = existingAliasNames[index]!;
    if (!matchedAliases.has(oldName)) {
      text = modifyJsonc(text, ["aliases", oldName], undefined);
    }
  }
  for (const [desiredName, targets] of Object.entries(aliases)) {
    const canonical = stripManagedPrefix(desiredName);
    const existed = existingAliasNames.some(
      (oldName) => matchedAliases.has(oldName) && stripManagedPrefix(oldName) === canonical,
    );
    if (!existed) {
      text = modifyJsonc(text, ["aliases", desiredName], [...targets]);
    }
  }
  parseReplacementConfig(text);
  return text.endsWith("\n") ? text : `${text}\n`;
}

/** Human-readable auto-injection format: 4 replacements per line, 1 alias per line. */
export function formatReplacementConfigText(
  replacements: readonly string[],
  aliases: Readonly<Record<string, readonly string[]>>,
): string {
  const lines: string[] = ["{"];
  if (replacements.length === 0) {
    lines.push('  "replacements": [],');
  } else {
    lines.push('  "replacements": [');
    const chunks: string[][] = [];
    for (let index = 0; index < replacements.length; index += 4) {
      chunks.push(replacements.slice(index, index + 4));
    }
    chunks.forEach((chunk, index) => {
      const comma = index < chunks.length - 1 ? "," : "";
      lines.push(`    ${chunk.map((word) => JSON.stringify(word)).join(", ")}${comma}`);
    });
    lines.push("  ],");
  }
  const aliasEntries = Object.entries(aliases);
  if (aliasEntries.length === 0) {
    lines.push('  "aliases": {}');
  } else {
    lines.push('  "aliases": {');
    aliasEntries.forEach(([name, targets], index) => {
      const comma = index < aliasEntries.length - 1 ? "," : "";
      lines.push(
        `    ${JSON.stringify(name)}: [${targets.map((target) => JSON.stringify(target)).join(", ")}]${comma}`,
      );
    });
    lines.push("  }");
  }
  lines.push("}");
  return `${lines.join("\n")}\n`;
}

/**
 * Toggle the #/prefix enabled state for one canonical entry and rewrite the
 * replacement config. Trash removal uses this; metadata stays in workspace UI
 * config. (Comment-preserving edits are still a later refinement.)
 */
export function setReplacementEntryEnabled(
  filePath: string | null,
  identity: string,
  enabled: boolean,
): { ok: boolean; error?: string } {
  const read = readReplacementEditFile(filePath);
  if (read.error) {
    return { ok: false, error: read.error };
  }
  const kind = identity.startsWith("normal:")
    ? "normal"
    : identity.startsWith("alias:")
      ? "alias"
      : null;
  if (!kind) {
    return { ok: false, error: `未知气泡身份：${identity}` };
  }
  const canonical = identity.slice(kind.length + 1);
  const entry = read.entries.find(
    (candidate) => candidate.kind === kind && candidate.key === canonical,
  );
  if (!entry) {
    return { ok: false, error: `配置中找不到条目：${canonical}` };
  }
  entry.enabled = enabled;
  return writeReplacementEditFile(filePath, read.entries);
}
