import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

/**
 * Adversarial / red-team business scenarios.
 *
 * Unlike scenario-e2e.mjs (expected behavior assertions), this script tries to
 * trap a keyboard-only user in states that can only be escaped with a mouse,
 * by deleting unrelated content, or not at all. Every action is driven through
 * the real formal UI and the full state card is recorded.
 *
 * Run: pnpm dev  (in another terminal)  then  pnpm adversarial:e2e
 */
const baseUrl = process.env.SCENARIO_UI_URL ?? "http://127.0.0.1:5173/formal.html";
const reportPath = path.resolve(
  process.env.ADVERSARIAL_REPORT ??
    path.join(
      "artifacts",
      `adversarial-report-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
    ),
);

const browser = await chromium.launch({
  channel: process.env.EDGE_PATH ? undefined : "msedge",
  executablePath: process.env.EDGE_PATH,
  headless: true,
});
const startedAt = new Date().toISOString();
const report = {
  startedAt,
  baseUrl,
  scenarios: [],
  findings: [],
};
const pageErrors = [];

function finding(scenario, severity, code, message, evidence = null) {
  report.findings.push({ scenario, severity, code, message, evidence });
  console.log(`  [${severity}] ${code}: ${message}`);
}

async function openPage() {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 270 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  page.on("pageerror", (error) => pageErrors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") {
      pageErrors.push(`console: ${message.text()}`);
    }
  });
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.waitForSelector(".app-frame");
  await page.waitForFunction(() => Boolean(window.__stateFormalDev?.getStateCard));
  return page;
}

async function focus(page) {
  await page.locator(".editor-content").focus();
}

async function card(page) {
  return page.evaluate(() => window.__stateFormalDev.getStateCard());
}

async function waitText(page, text) {
  await page.waitForFunction(
    (expected) => window.__stateFormalDev.runtime.text === expected,
    text,
  );
}

async function finishIfPending(page) {
  const pending = await page.evaluate(() => window.__stateFormalDev.runtime.commitPending);
  if (pending) {
    await page.evaluate(() => window.__stateFormalDev.client.finishCommit());
    await page.waitForFunction(() => window.__stateFormalDev.runtime.commitPending === false);
    await page.waitForTimeout(40);
    return true;
  }
  return false;
}

async function press(page, key, waitMs = 70) {
  await page.keyboard.press(key);
  await page.waitForTimeout(waitMs);
  await finishIfPending(page);
}

async function typeText(page, text) {
  await focus(page);
  await page.keyboard.type(text);
  await waitText(page, text);
  await page.waitForTimeout(60);
}

async function snapshot(page, label) {
  const value = await card(page);
  const display = value.display.tokens
    .map((token) => (token.forcedByProtection ? `[${token.text}]` : token.text))
    .join("|");
  console.log(
    `  ${label}: mode=${value.mode} cursor=${value.cursor} sel=${JSON.stringify(value.selectionRange)} text=${JSON.stringify(value.text)} tokens=${display}`,
  );
  return value;
}

async function runScenario(name, fn) {
  console.log(`\n=== ${name} ===`);
  const entry = { name, startedAt: new Date().toISOString(), snapshots: [], notes: [] };
  report.scenarios.push(entry);
  const page = await openPage();
  try {
    await fn(page, entry);
    entry.status = "completed";
  } catch (error) {
    entry.status = "error";
    entry.error = error instanceof Error ? error.message : String(error);
    console.log(`  [ERROR] ${entry.error}`);
    finding(name, "ERROR", "scenario-error", entry.error);
  } finally {
    await page.close().catch(() => {});
    entry.finishedAt = new Date().toISOString();
  }
}

function record(entry, label, value) {
  entry.snapshots.push({ label, card: value });
}

async function snap(page, entry, label) {
  const value = await snapshot(page, label);
  record(entry, label, value);
  return value;
}

async function selectRangeOverwrite(page) {
  await page.locator(".split-arrow").click();
  await page.waitForSelector(".formal-menu");
  await page.locator(".menu-item", { hasText: "Backspace：范围覆写" }).click();
  await page.waitForTimeout(60);
}

async function clickGapStart(page, gapIndex = 0) {
  const point = await page.evaluate((index) => {
    const gap = document.querySelectorAll(".editor-content .gap")[index];
    const textNode = gap?.firstChild;
    if (!gap || !textNode) return null;
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + 1, y: rect.top + rect.height / 2 };
  }, gapIndex);
  if (!point) throw new Error(`gap ${gapIndex} not found`);
  await page.mouse.click(point.x, point.y);
  await page.waitForTimeout(140);
}

async function enableHigh(page) {
  await page.locator(".split-main").click();
  await page.waitForFunction(
    () => window.__stateFormalDev.runtime.settings.errorMode === "high",
  );
  await page.waitForTimeout(40);
}

// ---------------------------------------------------------------------------
// A1: internal comma within the four-char protected region: keyboard-only
// position before comma + insert without deleting the comma, and Backspace
// deletion from the token after the gap.
// ---------------------------------------------------------------------------
await runScenario("A1-internal-comma-in-protected-region", async (page, entry) => {
  await typeText(page, "你好，你好");
  let c = await snap(page, entry, "typed in E");
  if (c.display.tokens.filter((t) => t.forcedByProtection).length !== 4) {
    finding(entry.name, "SUSPICIOUS", "protected-count", "expected 4 protected chars");
  }
  // E must step through every protected character, including crossing the gap.
  const cursors = [];
  for (let i = 0; i < 3; i += 1) {
    await press(page, "ArrowLeft");
    c = await card(page);
    cursors.push(c.cursor);
  }
  c = await snap(page, entry, "after three ArrowLeft in E");
  if (c.mode !== "E" || JSON.stringify(cursors) !== JSON.stringify([4, 3, 2])) {
    finding(entry.name, "TRAP", "protected-block-punctuation", `expected E cursors 4,3,2; got ${JSON.stringify(cursors)} mode=${c.mode}`, c);
  }
  await page.keyboard.type("X");
  await waitText(page, "你好X，你好");
  c = await snap(page, entry, "typed X before the comma, comma preserved");
  if (c.text !== "你好X，你好") {
    finding(entry.name, "TRAP", "insert-before-comma", "could not insert before comma while preserving it", c);
  }

  // Keyboard deletion of the comma from the token after it.
  await page.close();
  const page2 = await openPage();
  try {
    await typeText(page2, "你好，你好");
    await press(page2, "ArrowRight"); // E -> T at tail 5
    // T left 4 tokens -> 1? compute via actual arrow presses below.
    await press(page2, "ArrowLeft");
    let state = await card(page2);
    // from 5 -> 0 (protected singles + gap skipped)
    await page2.keyboard.press("ArrowRight");
    await page2.waitForTimeout(60);
    state = await card(page2);
    await page2.keyboard.press("ArrowRight");
    await page2.waitForTimeout(60);
    state = await snap(page2, entry, "T cursor at token start 3 (after comma)");
    if (state.mode !== "T" || state.cursor !== 3) {
      finding(entry.name, "TRAP", "reach-after-comma", `expected T cursor 3, got mode=${state.mode} cursor=${state.cursor}`, state);
    }
    await press(page2, "Backspace");
    state = await snap(page2, entry, "Backspace at token start 3 deletes comma only");
    if (state.text !== "你好你好" || state.mode !== "T") {
      finding(entry.name, "TRAP", "delete-comma-keyboard", `expected comma-only deletion to 你好你好; got ${JSON.stringify(state.text)}`, state);
    }
  } finally {
    await page2.close();
  }
});

// ---------------------------------------------------------------------------
// A2: the reported 25-char comma text: plain ArrowRight must land on 11; the
// old 8->10->13 trap must stay fixed. Then probe keyboard escape to the gap
// start via Shift+ArrowRight + ArrowRight + typing, and comma deletion.
// ---------------------------------------------------------------------------
await runScenario("A2-reported-comma-text-keyboard-escapes", async (page, entry) => {
  const text = "你好你好你好你好你好，你好你好你好你好你好你好你好";
  await typeText(page, text);
  await press(page, "ArrowRight"); // E tail -> T
  for (let i = 0; i < 3; i += 1) await press(page, "ArrowLeft"); // 25 -> 21 -> 13 -> 4
  await press(page, "ArrowRight"); // 4 -> 6
  await press(page, "ArrowRight"); // 6 -> 8
  let c = await snap(page, entry, "T cursor 8 before comma gap");
  if (c.cursor !== 8 || c.mode !== "T") {
    finding(entry.name, "SUSPICIOUS", "setup-cursor-8", `could not reach T cursor 8; got ${c.cursor}/${c.mode}`, c);
  }
  await press(page, "ArrowRight");
  c = await snap(page, entry, "plain ArrowRight 8 -> 11 (gap skipped)");
  if (c.cursor !== 11) {
    finding(entry.name, "TRAP", "arrow-right-skips-gap", `expected 11 from 8, got ${c.cursor}`, c);
  }

  // Back to 8, then use Shift+Right (select token to its tail 10) + Right
  // (collapse selection to 10 = before comma).
  await press(page, "ArrowLeft"); // 11 -> 2
  await press(page, "ArrowRight"); // 2 -> 4
  await press(page, "ArrowRight"); // 4 -> 6
  await press(page, "ArrowRight"); // 6 -> 8
  await press(page, "Shift+ArrowRight");
  c = await snap(page, entry, "Shift+ArrowRight selects token before comma");
  await press(page, "ArrowRight");
  c = await snap(page, entry, "ArrowRight collapses selection to gap start 10");
  if (c.mode !== "T" || c.cursor !== 10) {
    finding(entry.name, "TRAP", "gap-start-keyboard-route", `Shift+Right+Right did not reach cursor 10; got ${c.cursor}/${c.mode}`, c);
  } else {
    entry.notes.push("Keyboard route to gap start works: Shift+ArrowRight then ArrowRight lands at cursor 10.");
  }
  await page.keyboard.type("X");
  await page.waitForTimeout(100);
  c = await snap(page, entry, "typed X at gap start before comma");
  if (c.text !== "你好你好你好你好你好X，你好你好你好你好你好你好你好") {
    finding(
      entry.name,
      c.text.includes("，") ? "WARN" : "TRAP",
      "insert-before-comma-long",
      `typing at gap start produced ${JSON.stringify(c.text)} (comma preserved=${c.text.includes("，")})`,
      c,
    );
  }
});

// ---------------------------------------------------------------------------
// A3: comma deletion from the token after gap, plus undo restoring cursor and
// arrows still usable (keyboard-only recoverability).
// ---------------------------------------------------------------------------
await runScenario("A3-delete-comma-and-undo", async (page, entry) => {
  const text = "你好你好你好你好你好，你好你好你好你好你好你好你好";
  await typeText(page, text);
  await press(page, "ArrowRight");
  for (let i = 0; i < 3; i += 1) await press(page, "ArrowLeft");
  await press(page, "ArrowRight");
  await press(page, "ArrowRight");
  await press(page, "ArrowRight"); // 8 -> 11 (token start after comma)
  let c = await snap(page, entry, "T cursor 11 after comma");
  await press(page, "Backspace");
  c = await snap(page, entry, "Backspace at 11 deletes comma only");
  if (c.text.includes("，") || c.text.length !== 24) {
    finding(entry.name, "TRAP", "comma-delete-from-right", `Backspace at token start did not delete comma only; text=${JSON.stringify(c.text)}`, c);
  }
  await press(page, "Control+z");
  c = await snap(page, entry, "Ctrl+Z restores comma");
  if (!c.text.includes("，") || c.text !== text) {
    finding(entry.name, "WARN", "undo-restores-comma", `undo did not restore original text; got ${JSON.stringify(c.text)}`, c);
  }
  await press(page, "ArrowLeft");
  await press(page, "ArrowRight");
  c = await card(page);
  if (c.cursor < 0 || c.cursor > c.text.length) {
    finding(entry.name, "TRAP", "cursor-out-of-range-after-undo", `invalid cursor ${c.cursor}`, c);
  }
});

// ---------------------------------------------------------------------------
// A4: trailing punctuation, single and multi-symbol. Can keyboard reach before
// the trailing gap and insert? Can it delete trailing comma? Does Shift+Left
// form a selection that can be escaped?
// ---------------------------------------------------------------------------
await runScenario("A4-trailing-punctuation", async (page, entry) => {
  await typeText(page, "你好，");
  let c = await snap(page, entry, "typed trailing comma");
  await press(page, "ArrowLeft");
  c = await snap(page, entry, "ArrowLeft from E trailing gap");
  // T left 4 from gap end 3 -> 0; T right 0 -> 1 -> 2 (last token tail, before comma)
  await press(page, "ArrowRight");
  await press(page, "ArrowRight");
  c = await snap(page, entry, "T cursor before trailing comma via Right");
  if (c.mode !== "T" || c.cursor !== 2) {
    finding(entry.name, "TRAP", "trailing-before-comma", `could not reach cursor 2 before trailing comma; got ${c.cursor}/${c.mode}`, c);
  }
  await press(page, "Shift+ArrowRight");
  c = await snap(page, entry, "Shift+Right at 2 selects trailing comma");
  await press(page, "ArrowLeft");
  c = await snap(page, entry, "ArrowLeft collapses selection");
  if (c.mode === "T" && c.selectionRange[0] === c.selectionRange[1]) {
    entry.notes.push("selection at trailing gap can be collapsed with ArrowLeft.");
  }
  await page.close();

  const page2 = await openPage();
  try {
    await typeText(page2, "你好，");
    await press(page2, "ArrowRight"); // T at 3
    await press(page2, "Backspace");
    let s = await snap(page2, entry, "Backspace at frame end removes trailing comma");
    if (s.text !== "你好") {
      finding(entry.name, "TRAP", "trailing-delete", `Backspace at 3 did not remove comma; got ${JSON.stringify(s.text)}`, s);
    }
    await press(page2, "Control+z");
    s = await card(page2);
    if (s.text !== "你好，") {
      finding(entry.name, "WARN", "trailing-undo", `undo did not restore trailing comma; got ${JSON.stringify(s.text)}`, s);
    }
  } finally {
    await page2.close();
  }
});

// ---------------------------------------------------------------------------
// A5: leading punctuation and mixed leading+trailing punctuation.
// ---------------------------------------------------------------------------
await runScenario("A5-leading-punctuation", async (page, entry) => {
  await typeText(page, "，你好");
  await press(page, "ArrowLeft");
  await press(page, "ArrowLeft");
  let c = await snap(page, entry, "E inside protected block after leading comma");
  await press(page, "ArrowLeft");
  c = await snap(page, entry, "leave E from block start -> T cursor 0");
  if (c.mode !== "T" || c.cursor !== 0) {
    finding(entry.name, "TRAP", "leading-gap-reach", `expected T cursor 0 at leading gap; got ${c.cursor}/${c.mode}`, c);
  }
  await press(page, "Delete");
  c = await snap(page, entry, "Delete at 0 removes leading comma");
  if (c.text !== "你好") {
    finding(entry.name, "TRAP", "leading-delete", `Delete at 0 did not remove leading comma; got ${JSON.stringify(c.text)}`, c);
  }

  // Insert after leading comma while still in E.
  await page.close();
  const page2 = await openPage();
  try {
    await typeText(page2, "，你好");
    await press(page2, "ArrowLeft");
    await press(page2, "ArrowLeft"); // cursor 1, just after leading comma
    let s = await card(page2);
    if (s.mode !== "E" || s.cursor !== 1) {
      finding(entry.name, "SUSPICIOUS", "leading-e-cursor", `expected E cursor 1; got ${s.cursor}/${s.mode}`, s);
    }
    await page2.keyboard.type("X");
    await page2.waitForTimeout(100);
    s = await snap(page2, entry, "typed X after leading comma in E");
    if (s.text !== "，X你好") {
      finding(entry.name, "TRAP", "leading-insert", `expected ，X你好; got ${JSON.stringify(s.text)}`, s);
    }
  } finally {
    await page2.close();
  }
});

// ---------------------------------------------------------------------------
// A6: punctuation-only and space-only frames (no token containers).
// ---------------------------------------------------------------------------
await runScenario("A6-gap-only-frame", async (page, entry) => {
  for (const text of ["，，。！？", "   "]) {
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.waitForFunction(() => Boolean(window.__stateFormalDev?.getStateCard));
    await focus(page);
    await page.keyboard.type(text);
    await page.waitForFunction((expected) => window.__stateFormalDev.runtime.text === expected, text);
    await page.waitForTimeout(80);
    let c = await snap(page, entry, `typed gap-only ${JSON.stringify(text)}`);
    // Place the caret at the frame start (native Home -> selectionchange) and
    // try to move right through the whole tokenless frame.
    await press(page, "Control+Home");
    c = await card(page);
    const before = c.cursor;
    for (let i = 0; i < 6; i += 1) {
      await press(page, "ArrowRight", 35);
    }
    c = await snap(page, entry, `after ArrowRight on gap-only ${JSON.stringify(text)}`);
    if (c.text === text && text.length > 0 && c.cursor === before && before < text.length) {
      finding(entry.name, "TRAP", "gap-only-right-inert", `ArrowRight is inert in a tokenless gap frame ${JSON.stringify(text)} at ${before}`, c);
    }
    // Delete everything with Delete from 0 (Home) then restore with Ctrl+Z.
    await press(page, "Control+Home");
    for (let i = 0; i < text.length + 1; i += 1) {
      await press(page, "Delete", 35);
    }
    c = await snap(page, entry, `after Delete-all gap-only ${JSON.stringify(text)}`);
    if (c.text.length !== 0) {
      finding(entry.name, "WARN", "gap-only-not-cleared", `Delete key sequence left ${JSON.stringify(c.text)}`, c);
    }
    // Each Delete is its own undo step; repeated Ctrl+Z must restore the text.
    for (let i = 0; i < text.length; i += 1) {
      await press(page, "Control+z", 30);
    }
    c = await card(page);
    if (c.text !== text) {
      finding(entry.name, "WARN", "gap-only-undo", `repeated undo did not restore ${JSON.stringify(text)}; got ${JSON.stringify(c.text)}`, c);
    } else {
      entry.notes.push(`Repeated Ctrl+Z restored gap-only ${JSON.stringify(text)}.`);
    }
  }
});

// ---------------------------------------------------------------------------
// A7: high-miss empty fence/window, empty after token-boundary delete, and
// keyboard-only exit to a newline commit.
// ---------------------------------------------------------------------------
await runScenario("A7-high-miss-empty-fence", async (page, entry) => {
  await enableHigh(page);
  await focus(page);
  await page.keyboard.type("甲");
  await waitText(page, "甲");
  await press(page, "Backspace");
  let c = await snap(page, entry, "high-miss text deleted inside E");
  if (c.text !== "" || c.activeFence?.lifecycle !== "open") {
    finding(entry.name, "SUSPICIOUS", "high-empty-fence-state", `expected empty text with open fence; got text=${JSON.stringify(c.text)} fence=${c.activeFence?.lifecycle} mode=${c.mode}`, c);
  }
  await press(page, "Enter");
  c = await snap(page, entry, "first Enter closes the empty fence");
  if (c.activeFence !== null) {
    finding(entry.name, "TRAP", "high-empty-fence-close", "Enter did not close the empty high-miss fence", c);
  }
  await press(page, "Enter"); // commits newline in browser dev; finishIfPending finishes it
  c = await snap(page, entry, "second Enter on empty frame commits newline");
  if (c.text !== "") {
    finding(entry.name, "SUSPICIOUS", "high-empty-newline", "empty high-miss commit did not stay empty", c);
  }

  await page.close();
  const page2 = await openPage();
  try {
    await enableHigh(page2);
    await focus(page2);
    await page2.keyboard.type("，");
    await page2.waitForFunction(() => window.__stateFormalDev.runtime.text === "，");
    await press(page2, "Backspace");
    let s = await snap(page2, entry, "high-miss comma deleted in E");
    if (s.text !== "") {
      finding(entry.name, "TRAP", "high-comma-backspace", `Backspace failed to delete high-miss comma; got ${JSON.stringify(s.text)}`, s);
    }
    await press(page2, "Enter");
    await press(page2, "Enter");
    await snap(page2, entry, "high-miss comma case escaped to newline commit");
  } finally {
    await page2.close();
  }
});

// ---------------------------------------------------------------------------
// A8: high-miss range-overwrite window: mark old draft, escape via Enter,
// cancel via Space, no stuck window after partial overwrite.
// ---------------------------------------------------------------------------
await runScenario("A8-high-miss-window-escape", async (page, entry) => {
  await enableHigh(page);
  await selectRangeOverwrite(page);
  await focus(page);
  await page.keyboard.type("abcd");
  await waitText(page, "abcd");
  await press(page, " ");
  let c = await snap(page, entry, "high-miss window opened");
  if (c.activeFence?.lifecycle !== "window") {
    finding(entry.name, "SUSPICIOUS", "window-open", `window did not open; got ${c.activeFence?.lifecycle}`, c);
  }
  await press(page, "ArrowLeft");
  await press(page, "Backspace"); // mark old draft with Y1 left boundary
  c = await snap(page, entry, "range-overwrite old draft marked");
  await page.keyboard.type("a"); // overwrite inside the window (do not assert text)
  await page.waitForTimeout(120);
  c = await snap(page, entry, "typed while overwriting old draft");
  await press(page, "Enter");
  c = await snap(page, entry, "Enter finalizes overwrite window");
  if (c.activeFence !== null) {
    finding(entry.name, "TRAP", "window-finalize-enter", "Enter did not finalize overwrite window", c);
  }
  await press(page, "Enter");
  c = await snap(page, entry, "next Enter commits after window finalize");
  if (c.text !== "") {
    finding(entry.name, "SUSPICIOUS", "window-commit-not-empty", "commit did not clear frame", c);
  }
});

// ---------------------------------------------------------------------------
// A9: selection -> collapse/delete/undo; Ctrl+A select all; selection at tail
// and Enter; no trapped selection.
// ---------------------------------------------------------------------------
await runScenario("A9-selection-and-select-all", async (page, entry) => {
  const text = "你好你好你好你好你好，你好你好你好你好你好你好你好";
  await typeText(page, text);
  await press(page, "ArrowRight"); // T at tail 25
  await press(page, "ArrowLeft"); // 21
  await press(page, "ArrowLeft"); // 13
  await press(page, "ArrowLeft"); // 4
  await press(page, "ArrowRight"); // 6
  await press(page, "ArrowRight"); // 8
  await press(page, "Shift+ArrowRight"); // select token [8,10] (cursor10)
  let c = await snap(page, entry, "T shift selection token before comma");
  if (c.selectionRange[0] === c.selectionRange[1]) {
    finding(entry.name, "SUSPICIOUS", "shift-selection-empty", "Shift+ArrowRight did not create a selection", c);
  }
  await press(page, "Shift+ArrowRight");
  c = await snap(page, entry, "T shift selection extends across gap");
  await press(page, "ArrowLeft");
  c = await snap(page, entry, "non-shift ArrowLeft collapses selection");
  if (c.selectionRange[0] !== c.selectionRange[1]) {
    finding(entry.name, "TRAP", "selection-collapse", "selection could not be collapsed by arrows", c);
  }
  // Ctrl+A and Backspace deletes all; undo restores. Then Escape via Enter path.
  await press(page, "Control+a");
  c = await snap(page, entry, "Ctrl+A selects all");
  await press(page, "Backspace");
  c = await snap(page, entry, "Backspace with select-all clears frame");
  if (c.text !== "") {
    finding(entry.name, "TRAP", "select-all-clear", `select-all + Backspace left ${JSON.stringify(c.text)}`, c);
  }
  await press(page, "Control+z");
  c = await snap(page, entry, "Ctrl+Z restores selected text");
  if (c.text !== text) {
    finding(entry.name, "WARN", "select-all-undo", "undo did not restore select-all-deleted text", c);
  }
});

// ---------------------------------------------------------------------------
// A10: Tab/menu keyboard accessibility. A keyboard-only user must be able to
// reach character mode (to escape gap-position traps) without a mouse.
// ---------------------------------------------------------------------------
await runScenario("A10-tab-menu-keyboard", async (page, entry) => {
  await typeText(page, "你好，你好");
  let c;
  const stops = [];
  for (let i = 0; i < 18; i += 1) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(40);
    const info = await page.evaluate(() => {
      const el = document.activeElement;
      return {
        tag: el?.tagName ?? null,
        text: (el?.textContent ?? "").slice(0, 40),
        className: el?.className ?? null,
        aria: el?.getAttribute?.("aria-label") ?? null,
      };
    });
    stops.push(info);
    if ((info.text ?? "").includes("更多")) {
      break;
    }
  }
  entry.notes.push({ tabStops: stops });
  console.log("  tab stops:", JSON.stringify(stops));
  const moreStop = stops.find((s) => (s.text ?? "").includes("更多"));
  if (!moreStop) {
    finding(entry.name, "WARN", "more-not-tab-reachable", "「更多」 button was not reachable by Tab from the editor", { stops });
  } else {
    await page.keyboard.press("Enter");
    await page.waitForTimeout(100);
    const open = await page.locator(".formal-menu").count();
    if (open === 0) {
      finding(entry.name, "WARN", "more-enter-no-menu", "Enter on focused 更多 did not open the menu", { stops });
    } else {
      const items = await page.locator(".menu-item").allTextContents();
      entry.notes.push({ moreMenuItems: items });
      console.log("  more menu items:", JSON.stringify(items));
      // Keyboard-only escape route: More -> ArrowDown -> Enter switches to
      // character mode, then character arrows can reach positions inside gaps.
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(40);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(120);
      c = await snap(page, entry, "after keyboard-only switch to character mode");
      if (c.editMode !== "character") {
        finding(entry.name, "WARN", "char-mode-not-keyboard", "could not switch to character mode via Tab/menu keyboard", c);
      } else {
        await page.keyboard.press("ArrowLeft");
        await page.waitForTimeout(80);
        c = await snap(page, entry, "character mode ArrowLeft reaches before comma");
        entry.notes.push(`Keyboard-only character mode route: cursor=${c.cursor}, mode=${c.mode}.`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// A11: native browser navigation keys (Home/End/Ctrl+Arrow) as escape routes.
// ---------------------------------------------------------------------------
await runScenario("A11-native-navigation-keys", async (page, entry) => {
  const text = "你好你好你好你好你好，你好你好你好你好你好你好你好";
  await typeText(page, text);
  let c = await snap(page, entry, "typing done in E");
  for (const key of ["Home", "End", "Control+ArrowLeft", "Control+ArrowRight", "Shift+Home"]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(120);
    c = await card(page);
    console.log(`  after ${key}: mode=${c.mode} cursor=${c.cursor} sel=${JSON.stringify(c.selectionRange)}`);
    entry.notes.push({ key, cursor: c.cursor, mode: c.mode, selection: c.selectionRange });
    if (c.cursor < 0 || c.cursor > c.text.length) {
      finding(entry.name, "TRAP", "native-key-bad-cursor", `${key} produced invalid cursor ${c.cursor}`, c);
    }
  }
  // Try to escape with a plain arrow + Enter; no stuck selection.
  await press(page, "ArrowRight");
  await press(page, "ArrowLeft");
  c = await card(page);
  if (c.mode !== "T" && c.mode !== "E") {
    finding(entry.name, "TRAP", "native-key-state", `unexpected mode ${c.mode}`, c);
  }
});

// ---------------------------------------------------------------------------
// A12: Unicode edge cases: emoji and zero-width characters via native insert.
// ---------------------------------------------------------------------------
await runScenario("A12-unicode-edge", async (page, entry) => {
  await focus(page);
  await page.keyboard.insertText("你😀好");
  await page.waitForFunction(
    () => window.__stateFormalDev.runtime.text === "你😀好",
  );
  let c = await snap(page, entry, "emoji text inserted");
  await press(page, "ArrowLeft"); // 4 -> 3 (right before 好, right after the emoji)
  c = await snap(page, entry, "ArrowLeft past the emoji code point");
  if (c.cursor !== 3) {
    finding(entry.name, "WARN", "emoji-arrow-unit", `ArrowLeft from 4 expected cursor 3; got ${c.cursor}`, c);
  }
  await press(page, "Backspace");
  c = await snap(page, entry, "Backspace deletes the emoji code point, not half");
  if (c.text !== "你好" || c.text.includes("\ud83d")) {
    finding(entry.name, "TRAP", "emoji-surrogate-split", `emoji Backspace produced ${JSON.stringify(c.text)}`, c);
  }
  await press(page, "Control+z");
  c = await snap(page, entry, "Ctrl+Z restores emoji text");
  if (c.text !== "你😀好") {
    finding(entry.name, "WARN", "emoji-undo", `undo did not restore emoji text; got ${JSON.stringify(c.text)}`, c);
  }
  for (let i = 0; i < 3; i += 1) await press(page, "ArrowRight");
  c = await card(page);
  if (c.text !== "你😀好" || c.cursor < 0 || c.cursor > c.text.length) {
    finding(entry.name, "WARN", "emoji-arrow-state", `emoji navigation changed text to ${JSON.stringify(c.text)} cursor=${c.cursor}`, c);
  }
});

// ---------------------------------------------------------------------------
// A14: mouse click lands in a gap (outside the protected block), then
// keyboard-only deletion/skip and undo. Backspace at gap start follows the
// token-boundary rule (deletes the previous token); Delete removes the comma;
// Ctrl+Z restores. Multi-symbol gap outside the protected block is included.
// ---------------------------------------------------------------------------
await runScenario("A14-mouse-in-gap-then-keyboard", async (page, entry) => {
  const text = "你好你好你好你好你好，你好你好你好你好你好你好你好";
  await typeText(page, text);
  await clickGapStart(page, 0);
  let c = await snap(page, entry, "mouse click in comma gap -> T at gap start");
  if (c.mode !== "T" || c.cursor !== 10) {
    finding(entry.name, "SUSPICIOUS", "mouse-gap-entry", `expected T cursor 10; got ${c.cursor}/${c.mode}`, c);
  }
  await press(page, "Backspace");
  c = await snap(page, entry, "Backspace at gap start deletes previous token");
  if (c.text !== text && c.text.length === text.length - 2) {
    finding(entry.name, "NOTE", "gap-start-backspace", `Backspace at gap start removed the preceding token (cursor ${c.cursor}); Delete removes the comma instead; Ctrl+Z restores.`, c);
  }
  await press(page, "Control+z");
  c = await snap(page, entry, "Ctrl+Z restores token after gap-start Backspace");
  if (c.text !== text) {
    finding(entry.name, "WARN", "gap-start-backspace-undo", "undo did not restore text", c);
  }
  await clickGapStart(page, 0);
  await press(page, "Delete");
  c = await snap(page, entry, "Delete at gap start removes comma only");
  if (c.text.includes("，") || c.text.length !== text.length - 1) {
    finding(entry.name, "TRAP", "gap-start-delete", `Delete at gap start did not remove just the comma; text=${JSON.stringify(c.text)}`, c);
  }
  await press(page, "Control+z");
  c = await snap(page, entry, "Ctrl+Z restores comma after gap-start Delete");
  if (c.text !== text) {
    finding(entry.name, "WARN", "gap-start-delete-undo", "undo did not restore text", c);
  }

  await page.close();
  const page2 = await openPage();
  try {
    // Gap outside the protected tail region: two commas between tokens.
    const multi = "你好，，你好你好你好你好你好";
    await typeText(page2, multi);
    await clickGapStart(page2, 0);
    let s = await snap(page2, entry, "mouse in two-char gap -> T at gap start");
    if (s.mode !== "T" || s.cursor !== 2) {
      finding(entry.name, "SUSPICIOUS", "multi-gap-mouse-entry", `expected T cursor 2; got ${s.cursor}/${s.mode}`, s);
    }
    await press(page2, "ArrowRight");
    s = await snap(page2, entry, "ArrowRight from two-char gap skips it to token start 4");
    if (s.cursor !== 4) {
      finding(entry.name, "TRAP", "multi-gap-right", `expected 4; got ${s.cursor}`, s);
    }
    await press(page2, "Control+z");
    s = await card(page2);
    if (s.mode === "T" && s.cursor >= 0) {
      entry.notes.push("Undo after multi-gap navigation keeps a valid state.");
    }
  } finally {
    await page2.close();
  }
});

// ---------------------------------------------------------------------------
// A15: high-miss text containing comma/multi-symbol gaps: leave the fence,
// skip the gap to the next token start, and delete gap characters backwards
// one at a time from the token start after the gap; then commit.
// ---------------------------------------------------------------------------
await runScenario("A15-high-miss-punctuation-gaps", async (page, entry) => {
  await enableHigh(page);
  await focus(page);
  await page.keyboard.type("你好，，你好");
  await page.waitForFunction(() => window.__stateFormalDev.runtime.text === "你好，，你好");
  await press(page, "Enter"); // close the open fence
  let c = await snap(page, entry, "high-miss fence closed -> T");
  if (c.activeFence !== null || c.mode !== "T") {
    finding(entry.name, "TRAP", "high-gap-close", `expected T with no fence; got mode=${c.mode} fence=${c.activeFence?.lifecycle}`, c);
  }
  await press(page, "ArrowLeft"); // T left 4 tokens from 6 -> 0
  await press(page, "ArrowRight"); // 0 -> 4 (skips the two-char gap)
  c = await snap(page, entry, "high-miss T ArrowRight skips two-char gap to 4");
  if (c.cursor !== 4) {
    finding(entry.name, "TRAP", "high-gap-right", `expected cursor 4; got ${c.cursor}`, c);
  }
  await press(page, "Backspace");
  c = await snap(page, entry, "high-miss Backspace deletes last gap char");
  if (c.text !== "你好，你好") {
    finding(entry.name, "WARN", "high-gap-backspace-1", `expected 你好，你好; got ${JSON.stringify(c.text)}`, c);
  }
  await press(page, "Backspace");
  c = await snap(page, entry, "high-miss Backspace deletes remaining gap char");
  if (c.text !== "你好你好") {
    finding(entry.name, "TRAP", "high-gap-backspace-2", `expected 你好你好; got ${JSON.stringify(c.text)}`, c);
  }
  await press(page, "Enter"); // not at tail -> move to tail
  await press(page, "Enter"); // commit
  c = await snap(page, entry, "high-miss punctuation case commits");
  if (c.text !== "") {
    finding(entry.name, "TRAP", "high-gap-commit", "could not commit high-miss punctuation frame", c);
  }
});

// ---------------------------------------------------------------------------
// A13: deterministic red-team fuzz: mixed typing, arrows, Shift-arrows,
// Backspace/Delete, Space, Enter, Undo/Redo. Check state invariants every step;
// simulate host commit finishing when Enter commits. Finally try keyboard-only
// cleanup (Ctrl+A + Backspace) and report any trap.
// ---------------------------------------------------------------------------
await runScenario("A13-red-team-fuzz", async (page, entry) => {
  let seed = 0x5eed1234;
  function rng() {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  }
  const actions = [
    ["text", "你"], ["text", "好"], ["text", "，"], ["text", "。"], ["text", "a"], ["text", " "],
    ["key", "ArrowLeft"], ["key", "ArrowRight"],
    ["key", "Shift+ArrowLeft"], ["key", "Shift+ArrowRight"],
    ["key", "Backspace"], ["key", "Delete"],
    ["key", "Space"], ["key", "Enter"],
    ["key", "Control+z"], ["key", "Control+y"],
    ["key", "Home"], ["key", "End"],
    ["key", "Control+ArrowLeft"], ["key", "Control+ArrowRight"],
    ["key", "Shift+Home"],
  ];
  const violations = [];
  const history = [];
  let commits = 0;
  const initial = await snap(page, entry, "fuzz start");
  void initial;
  for (let step = 0; step < 160; step += 1) {
    const pick = actions[Math.floor(rng() * actions.length)];
    let token;
    if (pick[0] === "text") {
      token = pick[1];
      await page.keyboard.type(token);
    } else {
      token = pick[1];
      await page.keyboard.press(token);
    }
    await page.waitForTimeout(18);
    const c = await card(page);
    const beforePending = c.commitPending;
    if (beforePending) {
      commits += 1;
      await finishIfPending(page);
    }
    const now = await card(page);
    history.push({ step, action: token, mode: now.mode, cursor: now.cursor, text: now.text, selection: now.selectionRange });
    const within = now.cursor >= 0 && now.cursor <= now.text.length &&
      now.selectionRange[0] >= 0 && now.selectionRange[1] <= now.text.length;
    const eHasFocus = now.mode !== "E" || now.focus !== null;
    const tNoFocus = now.mode !== "T" || now.focus === null;
    const rangeConsistent = now.selectionRange[0] <= now.cursor && now.cursor <= now.selectionRange[1];
    if (!within || !eHasFocus || !tNoFocus || !rangeConsistent) {
      violations.push({
        step, action: token, within, eHasFocus, tNoFocus, rangeConsistent,
        mode: now.mode, cursor: now.cursor, text: now.text, selection: now.selectionRange,
      });
      if (violations.length >= 5) break;
    }
  }
  entry.notes.push({ actions: history.length, commits, violations });
  await snap(page, entry, "fuzz final state");
  if (violations.length > 0) {
    finding(entry.name, "SUSPICIOUS", "fuzz-invariant", `found ${violations.length} state invariant violation(s)`, violations);
  } else {
    entry.notes.push("No state-card invariant violations in 160 mixed actions.");
  }
  // Keyboard-only cleanup: select all + Backspace repeatedly until empty.
  await press(page, "Control+a");
  for (let i = 0; i < 4; i += 1) {
    await press(page, "Backspace", 40);
    const c = await card(page);
    if (c.text === "") break;
  }
  let c = await snap(page, entry, "after keyboard-only select-all + Backspace cleanup");
  if (c.text !== "") {
    finding(entry.name, "TRAP", "fuzz-not-clearable", `keyboard-only cleanup left ${JSON.stringify(c.text)}`, c);
  } else {
    entry.notes.push("Keyboard-only select-all + Backspace cleared the frame.");
  }
  await press(page, "Enter");
  c = await card(page);
  if (c.mode !== "T" || c.text !== "") {
    finding(entry.name, "WARN", "fuzz-cleanup-state", `after cleanup Enter: mode=${c.mode} text=${JSON.stringify(c.text)}`, c);
  }
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
const fatalErrors = pageErrors.filter((error) => error.startsWith("pageerror"));
if (fatalErrors.length > 0) {
  finding("global", "ERROR", "page-errors", `${fatalErrors.length} page errors`, fatalErrors);
}
const counts = report.findings.reduce((acc, item) => {
  acc[item.severity] = (acc[item.severity] ?? 0) + 1;
  return acc;
}, {});
report.finishedAt = new Date().toISOString();
report.summary = counts;
fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
console.log("\n=== Adversarial summary ===");
console.log(counts);
console.log(`Report: ${reportPath}`);
await browser.close();
if ((counts.TRAP ?? 0) > 0 || (counts.ERROR ?? 0) > 0) {
  process.exitCode = 1;
}
