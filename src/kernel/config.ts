import { buildPinyinStream, normalizePinyinSyllable } from "./pinyin";
import type { ReplacementConfig, ReplacementItem, ReplacementKind } from "./types";
import { parse as parseJsonc, printParseErrorCode, type ParseError } from "jsonc-parser";

export class ReplacementConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReplacementConfigError";
  }
}

interface SplitPinyinKey {
  key: string;
  syllables: string[];
}

/**
 * Pinyin sequence strings use commas (or whitespace) as internal syllable
 * boundaries, e.g. "zhang,san". The whole string is also used directly as a
 * JSON object key in the V1 external configuration format.
 */
export function parsePinyinSequence(rawKey: string): SplitPinyinKey {
  const rawSyllables = rawKey
    .trim()
    .split(/[,，\s]+/)
    .filter((part) => part.length > 0);

  if (rawSyllables.length === 0) {
    throw new ReplacementConfigError("拼音序列键不能为空");
  }

  const syllables = rawSyllables.map((raw) => normalizePinyinSyllable(raw));
  if (syllables.some((syllable) => syllable.length === 0)) {
    throw new ReplacementConfigError(`无法规范化的拼音序列：${rawKey}`);
  }

  return {
    key: syllables.join(","),
    syllables,
  };
}

function readTargets(value: unknown, key: string): string[] {
  if (typeof value === "string") {
    const text = value.trim();
    if (text.length === 0) {
      throw new ReplacementConfigError(`替换项 ${key} 的候选不能为空`);
    }
    return [text];
  }

  if (!Array.isArray(value) || value.length === 0) {
    throw new ReplacementConfigError(`替换项 ${key} 必须提供非空的 targets 数组`);
  }

  const targets: string[] = [];
  for (const target of value) {
    if (typeof target !== "string" || target.trim().length === 0) {
      throw new ReplacementConfigError(`替换项 ${key} 的 targets 只能包含非空字符串`);
    }
    targets.push(target);
  }
  return targets;
}

function readKind(value: unknown, key: string): ReplacementKind {
  if (value === undefined) {
    return "normal";
  }
  if (value === "normal" || value === "alias") {
    return value;
  }
  throw new ReplacementConfigError(`替换项 ${key} 的 kind 只能是 normal 或 alias`);
}

function deriveSourcePinyin(sourceText: string, rawKey: string): SplitPinyinKey {
  const trimmed = sourceText.trim();
  if (trimmed.length === 0) {
    throw new ReplacementConfigError(`匹配项名不能为空：${rawKey}`);
  }
  const syllables = buildPinyinStream(trimmed).map((entry) => entry.syllable);
  if (syllables.length === 0) {
    throw new ReplacementConfigError(
      `匹配项名「${trimmed}」必须包含汉字，系统才能自动映射拼音`,
    );
  }
  return { key: syllables.join(","), syllables };
}

function inferSourceText(targets: readonly string[], key: string): string {
  for (const target of targets) {
    const stream = buildPinyinStream(target);
    if (stream.map((entry) => entry.syllable).join(",") === key) {
      return target;
    }
  }
  return targets[0] ?? key;
}

function readRawEntry(
  rawKey: string,
  rawValue: unknown,
): { sourceText: string; targets: string[]; kind: ReplacementKind } {
  const sourceText = rawKey.trim();
  if (Array.isArray(rawValue)) {
    return {
      sourceText,
      targets: readTargets(rawValue, rawKey),
      kind: "normal",
    };
  }
  if (!rawValue || typeof rawValue !== "object") {
    throw new ReplacementConfigError(`替换项 ${rawKey} 的值必须是数组或对象`);
  }
  const value = rawValue as Record<string, unknown>;
  return {
    sourceText,
    targets: readTargets(value.targets, rawKey),
    kind: readKind(value.kind, rawKey),
  };
}

/**
 * Managed raw config prefixes (both replacements and alias keys):
 *   "张三"    enabled, explicit
 *   "_张三"   enabled, implicit allowed
 *   "#张三"   disabled, explicit
 *   "#_张三"  disabled, implicit allowed (the only disabled implicit spelling)
 */
function parseManagedRawName(raw: string): {
  text: string;
  enabled: boolean;
  implicit: boolean;
} {
  let prefix = "";
  let rest = raw;
  if (raw.startsWith("#_")) {
    prefix = "#_";
    rest = raw.slice(2);
  } else if (raw.startsWith("#")) {
    prefix = "#";
    rest = raw.slice(1);
  } else if (raw.startsWith("_")) {
    prefix = "_";
    rest = raw.slice(1);
  }
  const text = rest.trim();
  if (text.length === 0 || text.startsWith("#") || text.startsWith("_")) {
    throw new ReplacementConfigError(
      `非法条目前缀：${JSON.stringify(raw)}（只允许 #_、_、# 三种前缀，且后面必须是原始中文名）`,
    );
  }
  return {
    text,
    enabled: prefix !== "#" && prefix !== "#_",
    implicit: prefix === "_" || prefix === "#_",
  };
}

/**
 * Parse the V1 external JSON configuration.
 *
 * External shape:
 * {
 *   "zhang,san": { "targets": ["张三", "张叁"] },
 *   "ta": { "kind": "alias", "targets": ["他", "她", "它"] }
 * }
 *
 * The pinyin key itself is the persistent pinyin entry. Frame-side pinyin is
 * runtime-only.
 */
export function parseReplacementConfig(input: string | unknown): ReplacementConfig {
  let raw: unknown = input;

  if (typeof input === "string") {
    const text = input.trim();
    if (text.length === 0) {
      return { items: [] };
    }
    const errors: ParseError[] = [];
    raw = parseJsonc(text, errors, { allowTrailingComma: true }) as unknown;
    if (errors.length > 0) {
      const first = errors[0]!;
      throw new ReplacementConfigError(
        `替换项配置不是合法 JSON/JSONC：${printParseErrorCode(first.error)}（offset ${first.offset}）`,
      );
    }
  }

  if (raw === undefined || raw === null) {
    return { items: [] };
  }

  if (typeof raw !== "object") {
    throw new ReplacementConfigError("替换项配置必须是 JSON 对象");
  }

  const items: ReplacementItem[] = [];
  const seen = new Map<string, { order: number; label: string }>();
  let order = 0;

  const addItem = (
    key: string,
    syllables: string[],
    targets: string[],
    kind: ReplacementKind,
    sourceText: string,
    extras: Partial<Pick<ReplacementItem, "anchors" | "enabled" | "implicit">> = {},
  ): void => {
    if (seen.has(key)) {
      const previous = seen.get(key);
      throw new ReplacementConfigError(
        `规范化后重复的拼音序列 ${key}（${previous?.label ?? "?"} 与 ${sourceText}，项序号 ${previous?.order ?? "?"} 与 ${order}）`,
      );
    }
    seen.set(key, { order, label: sourceText });
    items.push({
      key,
      syllables,
      targets,
      kind,
      order: items.length,
      sourceText,
      ...extras,
    });
    order += 1;
  };

  const addManagedNormalWord = (raw: string, label: string): void => {
    const parsed = parseManagedRawName(raw);
    const derived = deriveSourcePinyin(parsed.text, raw);
    const existing = items.find(
      (item) => item.key === derived.key && item.kind === "normal",
    );
    const anchor = {
      text: parsed.text,
      enabled: parsed.enabled,
      implicit: parsed.implicit,
    };
    if (existing) {
      if (existing.anchors?.some((entry) => entry.text === parsed.text)) {
        throw new ReplacementConfigError(`${label} 中出现重复条目：${parsed.text}`);
      }
      (existing.targets as string[]).push(parsed.text);
      (existing.anchors as Array<typeof anchor>).push(anchor);
      return;
    }
    addItem(derived.key, derived.syllables, [parsed.text], "normal", parsed.text, {
      anchors: [anchor],
    });
  };

  const addReplacements = (values: unknown, label: string): void => {
    if (!Array.isArray(values)) {
      throw new ReplacementConfigError(`${label} 必须是中文字符串数组`);
    }
    for (const [index, value] of values.entries()) {
      if (typeof value !== "string" || value.trim().length === 0) {
        throw new ReplacementConfigError(
          `${label} 第 ${index + 1} 项必须是非空中文字符串`,
        );
      }
      addManagedNormalWord(value, label);
    }
  };

  const addManagedAlias = (rawAliasName: string, rawAliasValue: unknown): void => {
    const parsed = parseManagedRawName(rawAliasName);
    const entry = readRawEntry(parsed.text, rawAliasValue);
    const derived = deriveSourcePinyin(parsed.text, rawAliasName);
    addItem(derived.key, derived.syllables, entry.targets, "alias", parsed.text, {
      enabled: parsed.enabled,
      implicit: parsed.implicit,
    });
  };

  if (Array.isArray(raw)) {
    if (raw.length === 0) {
      return { items };
    }
    if (raw.every((value) => typeof value === "string")) {
      // 方案 A：顶层扁平原始中文数组（仅普通替换，别名用对象形式）。
      addReplacements(raw, "replacements");
      return { items, managedActivation: true };
    }
    throw new ReplacementConfigError("顶层数组只能是原始中文字符串数组");
  }

  const record = raw as Record<string, unknown>;
  const hasCanonicalSections =
    Object.prototype.hasOwnProperty.call(record, "replacements") ||
    Object.prototype.hasOwnProperty.call(record, "aliases");
  if (hasCanonicalSections) {
    if (Object.prototype.hasOwnProperty.call(record, "replacements")) {
      addReplacements(record.replacements, "replacements");
    }
    if (record.aliases !== undefined) {
      if (
        record.aliases === null ||
        typeof record.aliases !== "object" ||
        Array.isArray(record.aliases)
      ) {
        throw new ReplacementConfigError("aliases 必须是以原始中文别名为键的对象");
      }
      for (const [aliasName, rawAliasValue] of Object.entries(
        record.aliases as Record<string, unknown>,
      )) {
        addManagedAlias(aliasName, rawAliasValue);
      }
    }
    return items.length > 0 ? { items, managedActivation: true } : { items };
  }
  for (const [rawKey, rawValue] of Object.entries(record)) {
    const keyHasHan = /\p{Script=Han}/u.test(rawKey);
    if (
      Array.isArray(rawValue) ||
      (keyHasHan && rawValue !== null && typeof rawValue === "object")
    ) {
      // Legacy raw-name object form is treated as managed data. An array
      // value is a normal anchor word entry; an object value is an alias.
      if (Array.isArray(rawValue)) {
        addManagedNormalWord(rawKey, "replacements");
      } else {
        addManagedAlias(rawKey, rawValue);
      }
      continue;
    }
    if (rawValue === null || typeof rawValue !== "object" || Array.isArray(rawValue)) {
      throw new ReplacementConfigError(`替换项 ${rawKey} 的值必须是对象或字符串数组`);
    }
    const value = rawValue as Record<string, unknown>;
    const { key, syllables } = parsePinyinSequence(rawKey);
    const targets = readTargets(value.targets, rawKey);
    const kind = readKind(value.kind, rawKey);
    addItem(key, syllables, targets, kind, inferSourceText(targets, key));
  }

  return { items };
}

/** Build the default test configuration shown by the simple test UI. */
export function defaultConfigText(): string {
  return JSON.stringify(
    {
      "zhang,san": { targets: ["张三", "张叁"] },
      ta: { kind: "alias", targets: ["他", "她", "它"] },
      "ta,men": { targets: ["他们", "她们", "它们"] },
      "hao,de": { targets: ["好的", "好得"] },
    },
    null,
    2,
  );
}
