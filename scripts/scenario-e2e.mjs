import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

/**
 * Scenario-driven E2E for business behavior (not feature-presence smoke).
 * It drives the real formal UI and prints/writes a state-card timeline so a
 * failed expectation can be compared against the actual runtime state.
 *
 * Usage: start `pnpm dev`, then `pnpm scenario:e2e`
 * URL override: SCENARIO_UI_URL=http://127.0.0.1:5173/formal.html
 */
const baseUrl = process.env.SCENARIO_UI_URL ?? "http://127.0.0.1:5173/formal.html";
const tracePath = path.resolve(
  process.env.SCENARIO_TRACE ??
    path.join("artifacts", `scenario-e2e-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`),
);

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

const trace = [];
let currentScenario = "";

const browser = await chromium.launch({
  channel: process.env.EDGE_PATH ? undefined : "msedge",
  executablePath: process.env.EDGE_PATH,
  headless: true,
});
const pageErrors = [];

async function openPage() {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 270 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  page.on("pageerror", (error) => pageErrors.push(`${currentScenario} pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") {
      pageErrors.push(`${currentScenario} console: ${message.text()}`);
    }
  });
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.waitForSelector(".app-frame");
  await page.waitForFunction(() => Boolean(window.__stateFormalDev?.getStateCard));
  return page;
}

async function snapshot(page, label) {
  const card = await page.evaluate(() => window.__stateFormalDev.getStateCard());
  const record = {
    scenario: currentScenario,
    label,
    at: new Date().toISOString(),
    card,
  };
  trace.push(record);
  const fence = card.activeFence
    ? `${card.activeFence.lifecycle ?? "?"}[${card.activeFence.elements.map((el) => el.text).join("|")}]`
    : "-";
  const y1 = card.window?.y1?.active
    ? `${card.window.y1.keptSide}@${card.window.y1.boundary}`
    : "-";
  console.log(
    `  [${label}] mode=${card.mode} suite=${card.backspaceSuite} fence=${fence} y1=${y1} cursor=${card.cursor} focus=${card.focus ? JSON.stringify(card.focus.text) : "-"} text=${JSON.stringify(card.text)}`,
  );
  return card;
}

async function clickTokenCenter(page, text) {
  const box = await page
    .locator(".editor-content .tok")
    .filter({ hasText: text })
    .first()
    .boundingBox();
  if (!box) {
    throw new Error(`token box not found: ${text}`);
  }
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(120);
}

async function readTokenDisplay(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll(".editor-content .tok")].map((element) => ({
      text: element.textContent ?? "",
      protected: element.classList.contains("protected"),
    })),
  );
}

async function clickTokenAt(page, index = 0) {
  const box = await page.locator(".editor-content .tok").nth(index).boundingBox();
  if (!box) {
    throw new Error(`token box not found at index ${index}`);
  }
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(120);
}

async function clickGapStart(page, index = 0) {
  const point = await page.evaluate((gapIndex) => {
    const gap = document.querySelectorAll(".editor-content .gap")[gapIndex];
    const textNode = gap?.firstChild;
    if (!gap || !textNode) {
      return null;
    }
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + 1, y: rect.top + rect.height / 2 };
  }, index);
  if (!point) {
    throw new Error(`gap not found at index ${index}`);
  }
  await page.mouse.click(point.x, point.y);
  await page.waitForTimeout(120);
}

async function waitText(page, text) {
  await page.waitForFunction(
    (expected) => window.__stateFormalDev.runtime.text === expected,
    text,
  );
}

async function focusEditor(page) {
  await page.locator(".editor-content").focus();
}

async function enableHigh(page) {
  await page.locator(".split-main").click();
  await page.waitForFunction(
    () => window.__stateFormalDev.runtime.settings.errorMode === "high",
  );
}

async function selectBackspaceSuite(page, label) {
  await page.locator(".split-arrow").click();
  await page.waitForSelector(".formal-menu");
  await page.locator(".menu-item", { hasText: label }).click();
  await page.waitForTimeout(40);
}

try {
  // -------------------------------------------------------------------------
  // S1: high-miss Token-boundary Backspace must use tokenizer token units,
  // even though the window is still a single fence container.
  // -------------------------------------------------------------------------
  currentScenario = "S1-high-miss-token-boundary";
  console.log(`\n[${currentScenario}]`);
  {
    const page = await openPage();
    await enableHigh(page);
    await focusEditor(page);
    // High-miss Space is the gate, so use a comma rather than a space to
    // separate the English words: hello | , | world.
    await page.keyboard.type("hello,world");
    await waitText(page, "hello,world");
    await snapshot(page, "typed in open fence");
    await page.keyboard.press(" ");
    await page.waitForFunction(
      () => window.__stateFormalDev.runtime.activeFence?.lifecycle === "window",
    );
    await snapshot(page, "window opened (E)");

    await page.keyboard.press("Backspace");
    await waitText(page, "hello,");
    let card = await snapshot(page, "Backspace 1 deletes English token world");
    assert(card.text === "hello,", "token-boundary should delete the last English word world");
    assert(card.mode === "E", "Backspace inside the fence E keeps E while text remains");
    assert(card.cursor === 6, "cursor lands at the start of the deleted token");

    await page.keyboard.press("Backspace");
    await waitText(page, "hello");
    card = await snapshot(page, "Backspace 2 deletes comma gap char");
    assert(card.text === "hello", "the comma gap is removed before the previous token");

    await page.keyboard.press("Backspace");
    await waitText(page, "");
    card = await snapshot(page, "Backspace 3 deletes English token hello");
    assert(card.text === "", "token-boundary deletes the remaining English token");
    assert(card.mode === "T", "emptied E focus exits to T while the window remains");
    assert(card.activeFence?.lifecycle === "window", "the empty window fence is preserved");
    await page.close();
  }

  // -------------------------------------------------------------------------
  // S2: range-overwrite Y1: first arrow reaches an edge; later arrows move the
  // same boundary by characters, not jumping between window edges.
  // -------------------------------------------------------------------------
  currentScenario = "S2-range-overwrite-y1";
  console.log(`\n[${currentScenario}]`);
  {
    const page = await openPage();
    await enableHigh(page);
    await selectBackspaceSuite(page, "Backspace：范围覆写");
    await focusEditor(page);
    await page.keyboard.type("hello-world");
    await waitText(page, "hello-world");
    await page.keyboard.press(" ");
    await page.waitForFunction(
      () => window.__stateFormalDev.runtime.activeFence?.lifecycle === "window",
    );
    await snapshot(page, "window opened (E, range-overwrite)");

    await page.keyboard.press("ArrowRight");
    let card = await snapshot(page, "first ArrowRight reaches window end");
    assert(card.cursor === 11, "first ArrowRight should jump to the window end");
    assert(card.window?.y1.keptSide === "right" && card.window?.y1.boundary === 11, "Y1 keeps the right side");

    await page.keyboard.press("ArrowLeft");
    card = await snapshot(page, "ArrowLeft moves boundary by one character (11 -> 10)");
    assert(card.cursor === 10 && card.window?.y1.boundary === 10, "Y1 boundary should move to 10");
    assert(card.activeFence?.lifecycle === "window", "window stays active while moving inside");

    await page.keyboard.press("ArrowLeft");
    card = await snapshot(page, "ArrowLeft moves boundary by one character (10 -> 9)");
    assert(card.cursor === 9 && card.window?.y1.boundary === 9, "Y1 boundary should move to 9");

    await page.keyboard.press("ArrowRight");
    card = await snapshot(page, "ArrowRight moves boundary by one character (9 -> 10)");
    assert(card.cursor === 10 && card.window?.y1.boundary === 10, "Y1 boundary should move back to 10");
    assert(card.activeFence?.lifecycle === "window", "right arrow inside the window does not end it");
    await page.close();
  }

  // -------------------------------------------------------------------------
  // S3: mode switch normal -> high while typing in E: exit E immediately,
  // rebuild containers with the high-miss tokenizer, and next input opens a
  // fence without requiring an extra arrow/enter.
  // -------------------------------------------------------------------------
  currentScenario = "S3-mode-switch-normal-to-high";
  console.log(`\n[${currentScenario}]`);
  {
    const page = await openPage();
    await focusEditor(page);
    await page.keyboard.type("hello world");
    await waitText(page, "hello world");
    let card = await snapshot(page, "normal E typing");
    assert(card.mode === "E" && card.errorMode === "normal", "normal typing is in E");

    await page.locator(".split-main").click();
    await page.waitForFunction(
      () =>
        window.__stateFormalDev.runtime.settings.errorMode === "high" &&
        window.__stateFormalDev.runtime.mode === "T",
    );
    await page.waitForTimeout(80);
    card = await snapshot(page, "switch to high exits E and rebuilds containers");
    assert(card.mode === "T", "mode switch must exit E immediately");
    assert(card.activeFence === null, "no fence exists until the next input");
    assert(card.tailSentinel === true, "high-miss sentinel is present after the switch");
    assert(
      card.containers.every((container) =>
        container.elements.every((element) => element.forcedByProtection !== true),
      ),
      "normal-mode protection tokens are removed by the high-miss rebuild",
    );

    await focusEditor(page);
    await page.keyboard.type("x");
    await waitText(page, "hello worldx");
    await page.waitForTimeout(80);
    card = await snapshot(page, "next input opens a high-miss fence");
    assert(card.activeFence?.lifecycle === "open", "next input after switch opens a fence");
    assert(card.mode === "E", "the new fence input enters E inside the fence");
    assert(card.text === "hello worldx", "the typed character reaches the new fence");
    await page.close();
  }

  // -------------------------------------------------------------------------
  // S4: normal T containers carry protection tokens; switching to high must
  // rebuild the whole frame so normal token boundaries do not leak into
  // high-miss deletion.
  // -------------------------------------------------------------------------
  currentScenario = "S4-normal-containers-do-not-leak-into-high";
  console.log(`\n[${currentScenario}]`);
  {
    const page = await openPage();
    await focusEditor(page);
    await page.keyboard.type("hello world");
    await waitText(page, "hello world");
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(
      () =>
        window.__stateFormalDev.runtime.mode === "T" &&
        window.__stateFormalDev.runtime.cursor === 11,
    );
    await page.waitForTimeout(80);
    let card = await snapshot(page, "normal T with protection tokens");
    assert(
      card.containers.some((container) =>
        container.elements.some((element) => element.forcedByProtection === true),
      ),
      "normal T has protection single-character tokens",
    );

    await page.locator(".split-main").click();
    await page.waitForFunction(
      () => window.__stateFormalDev.runtime.settings.errorMode === "high",
    );
    await page.waitForTimeout(80);
    card = await snapshot(page, "switch high rebuilds normal containers away");
    assert(card.mode === "T", "switch from normal T stays T");
    assert(
      card.containers.every((container) =>
        container.elements.every((element) => element.forcedByProtection !== true),
      ),
      "normal protection tokens are gone after switching high",
    );

    await page.keyboard.press("Backspace");
    await waitText(page, "hello ");
    card = await snapshot(page, "token-boundary deletes English word world");
    assert(card.text === "hello ", "high-miss token-boundary uses high tokenizer tokens after switch");
    assert(card.cursor === 6, "cursor lands at the start of the deleted English token");
    await page.close();
  }

  // -------------------------------------------------------------------------
  // S5: leaving a token by keyboard must switch E -> T; T left then moves four
  // protected tokens. This guards the "leaving a token never enters T" report.
  // -------------------------------------------------------------------------
  currentScenario = "S5-leave-token-keyboard-enters-T";
  console.log(`\n[${currentScenario}]`);
  {
    const page = await openPage();
    await focusEditor(page);
    await page.keyboard.type("hello world");
    await waitText(page, "hello world");
    let card = await snapshot(page, "normal E while typing");
    assert(card.mode === "E", "normal typing starts in E");
    assert(card.focus !== null, "E has a focused token");

    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => window.__stateFormalDev.runtime.mode === "T");
    await page.waitForTimeout(80);
    card = await snapshot(page, "ArrowRight at token end leaves E for T");
    assert(card.mode === "T", "leaving the E token at its right edge enters T");
    assert(card.focus === null, "T has no E focus");
    assert(card.cursor === 11, "cursor stays at the frame end");

    await page.keyboard.press("ArrowLeft");
    await page.waitForTimeout(80);
    card = await snapshot(page, "T ArrowLeft moves four protected tokens (11 -> 7)");
    assert(card.mode === "T", "T navigation does not re-enter E");
    assert(card.cursor === 7, "T ArrowLeft moves four single-character protected tokens");
    assert(card.focus === null, "T navigation has no focus");
    await page.close();
  }

  // -------------------------------------------------------------------------
  // S6: mouse click on a token enters E; clicking a gap leaves the token and
  // enters T; keyboard left at the E boundary also enters T.
  // -------------------------------------------------------------------------
  currentScenario = "S6-mouse-token-gap-E-T";
  console.log(`\n[${currentScenario}]`);
  {
    const page = await openPage();
    await focusEditor(page);
    await page.keyboard.type("hello world");
    await waitText(page, "hello world");
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(
      () =>
        window.__stateFormalDev.runtime.mode === "T" &&
        window.__stateFormalDev.runtime.cursor === 11,
    );
    await page.waitForTimeout(80);
    await snapshot(page, "normal T after leaving the E token");
    assert(
      (await page.locator(".editor-content .tok").count()) >= 2,
      "normal T shows protected and unprotected token elements",
    );

    await clickTokenCenter(page, "hello");
    let card = await snapshot(page, "click token hello");
    assert(card.mode === "E", "clicking a token in T enters E");
    assert(card.focus?.text === "hello", "E focus is the clicked token");

    await clickGapStart(page, 0);
    card = await snapshot(page, "click the gap after hello");
    assert(card.mode === "T", "clicking a gap outside the E token leaves E for T");
    assert(card.focus === null, "T after gap click has no focus");
    assert(card.cursor === 5, "gap click positions the cursor at the gap start");

    // At cursor 5 the next normal-mode retokenize protects the last four
    // characters before the cursor ("ello"), so hello is no longer one token.
    await clickTokenAt(page, 0);
    card = await snapshot(page, "click the first token again");
    assert(card.mode === "E", "clicking a token re-enters E");
    assert(card.focus !== null, "the clicked token is focused in E");

    // At least one ArrowLeft must leave the token and enter T.
    let lefts = 0;
    while (
      (await page.evaluate(() => window.__stateFormalDev.runtime.mode)) === "E" &&
      lefts < 6
    ) {
      await page.keyboard.press("ArrowLeft");
      lefts += 1;
      await page.waitForTimeout(40);
    }
    card = await snapshot(page, "ArrowLeft leaves the clicked token for T");
    assert(lefts > 0 && lefts <= 6, "the token is left within a few character steps");
    assert(card.mode === "T", "ArrowLeft at the left token edge enters T");
    assert(card.focus === null, "T after left boundary has no focus");
    await page.close();
  }

  // -------------------------------------------------------------------------
  // S7: Enter semantics: clean normal tail commits in one press (E included),
  // empty frame commits a newline, non-tail Enter only returns to the tail,
  // high-miss fence still needs an explicit close before the commit Enter.
  // -------------------------------------------------------------------------
  currentScenario = "S7-enter-clean-tail-empty-and-fence";
  console.log(`\n[${currentScenario}]`);
  {
    const page = await openPage();
    await focusEditor(page);
    await page.keyboard.type("hello world");
    await waitText(page, "hello world");
    let card = await snapshot(page, "normal E at clean tail");
    assert(card.mode === "E", "normal typing is in E");
    assert(card.canCommitOnEnter === true, "clean tail is committable from E");

    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__stateFormalDev.runtime.commitPending === true);
    card = await snapshot(page, "one Enter commits from normal E");
    assert(card.mode === "T", "commit exits E");
    assert(card.lastCommit?.insertedText === "hello world\n", "one Enter commits text + newline");
    assert(card.commitPending === true, "commit is pending for the host");
    await page.evaluate(() => window.__stateFormalDev.client.finishCommit());
    await page.waitForFunction(() => window.__stateFormalDev.runtime.text === "");
    await page.waitForTimeout(60);

    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__stateFormalDev.runtime.commitPending === true);
    card = await snapshot(page, "empty frame Enter commits a newline");
    assert(card.text === "", "empty frame stays empty");
    assert(card.lastCommit?.insertedText === "\n", "empty Enter always commits a newline");
    await page.evaluate(() => window.__stateFormalDev.client.finishCommit());
    await page.waitForFunction(() => window.__stateFormalDev.runtime.commitPending === false);

    await page.keyboard.type("hello world");
    await waitText(page, "hello world");
    await page.keyboard.press("ArrowLeft");
    await page.waitForFunction(() => window.__stateFormalDev.runtime.cursor === 10);
    await page.waitForTimeout(60);
    card = await snapshot(page, "normal E away from tail");
    assert(card.canCommitOnEnter === false, "caret away from tail is not a clean tail");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(80);
    card = await snapshot(page, "Enter away from tail only locates the tail");
    assert(card.mode === "T", "Enter away from tail exits E");
    assert(card.cursor === 11, "Enter away from tail returns to the frame end");
    assert(card.commitPending === false, "Enter away from tail does not commit");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__stateFormalDev.runtime.commitPending === true);
    card = await snapshot(page, "second Enter at clean tail commits");
    assert(card.lastCommit?.insertedText === "hello world\n", "second Enter commits");
    await page.evaluate(() => window.__stateFormalDev.client.finishCommit());
    await page.close();
  }
  {
    const page = await openPage();
    await enableHigh(page);
    await focusEditor(page);
    await page.keyboard.type("hello,world");
    await waitText(page, "hello,world");
    await page.waitForFunction(
      () => window.__stateFormalDev.runtime.activeFence?.lifecycle === "open",
    );
    let card = await snapshot(page, "high-miss open fence at tail");
    assert(card.canCommitOnEnter === false, "an active fence is not a clean tail");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__stateFormalDev.runtime.activeFence === null);
    await page.waitForTimeout(80);
    card = await snapshot(page, "first high-miss Enter closes the fence");
    assert(card.commitPending === false, "closing the fence does not commit");
    assert(card.mode === "T", "fence close exits to T");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__stateFormalDev.runtime.commitPending === true);
    card = await snapshot(page, "second high-miss Enter commits");
    assert(card.lastCommit?.insertedText === "hello,world\n", "second Enter commits after fence close");
    await page.evaluate(() => window.__stateFormalDev.client.finishCommit());
    await page.close();
  }

  // -------------------------------------------------------------------------
  // S8: the More menu can copy a full debug state card to the clipboard.
  // -------------------------------------------------------------------------
  currentScenario = "S8-copy-debug-state-card";
  console.log(`\n[${currentScenario}]`);
  {
    const page = await openPage();
    await focusEditor(page);
    await page.keyboard.type("hello");
    await waitText(page, "hello");
    await page.locator(".btn", { hasText: "更多" }).click();
    await page.locator(".menu-item", { hasText: "复制状态卡片（调试）" }).click();
    await page.locator(".btn", { hasText: "已复制状态" }).waitFor({ timeout: 5000 });
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    const copied = JSON.parse(clipboard);
    assert(copied.mode === "E", "copied state card contains mode");
    assert(copied.text === "hello", "copied state card contains text");
    assert(copied.canCommitOnEnter === true, "copied state card contains clean-tail state");
    assert(Array.isArray(copied.containers), "copied state card contains containers");
    assert(copied.focus?.text === "hello", "copied state card contains focus details");
    await snapshot(page, "state card copied from More menu");
    await page.close();
  }

  // -------------------------------------------------------------------------
  // S9: inside frozen normal E, leaving the visual token by mouse (gap or
  // another token) enters T; clicking another token then enters E on it.
  // -------------------------------------------------------------------------
  currentScenario = "S9-frozen-E-visual-token-boundary";
  console.log(`\n[${currentScenario}]`);
  {
    const page = await openPage();
    await focusEditor(page);
    await page.keyboard.type("hello world");
    await waitText(page, "hello world");
    await snapshot(page, "normal E focused on one frozen text element");
    await clickGapStart(page, 0);
    let card = await snapshot(page, "click visual gap inside frozen E leaves for T");
    assert(card.mode === "T", "clicking a visual gap inside frozen E enters T");
    assert(card.focus === null, "T after gap click has no focus");
    assert(card.cursor === 5, "gap click positions the cursor at the gap start");
    await page.close();
  }
  {
    const page = await openPage();
    await focusEditor(page);
    await page.keyboard.type("hello world");
    await waitText(page, "hello world");
    await clickTokenCenter(page, "hello");
    const card = await snapshot(page, "click visual token inside frozen E");
    assert(card.mode === "E", "clicking another visual token enters E on it");
    assert(card.focus?.text === "hello", "the clicked visual token is the new E focus");
    assert(card.cursor === 2, "cursor follows the clicked position");
    await page.close();
  }

  // -------------------------------------------------------------------------
  // S10: repeated Chinese input, tail protection is fixed (exactly four
  // un-underlined chars at the tail) and single ArrowLeft presses use the
  // visual token boundary before T's four-token movement.
  // -------------------------------------------------------------------------
  currentScenario = "S10-repeated-chinese-arrows-stable-tail";
  console.log(`\n[${currentScenario}]`);
  {
    const page = await openPage();
    await focusEditor(page);
    const repeated = "你好".repeat(9);
    await page.keyboard.type(repeated);
    await waitText(page, repeated);
    const initialDisplay = await readTokenDisplay(page);
    const initialProtected = initialDisplay.filter((token) => token.protected);
    assert(
      initialProtected.length === 4,
      `exactly four tail characters have no underline (got ${JSON.stringify(initialProtected)})`,
    );
    assert(
      initialProtected.map((token) => token.text).join("") === "你好你好",
      "the four protected characters are the fixed last four characters",
    );
    let card = await snapshot(page, "18 Han chars typed at normal E tail");
    assert(card.mode === "E", "typing ends in E");
    assert(card.cursor === 18, "caret is at the frame end");

    // The four protected tail characters are one character-level E block:
    // 18 -> 17 -> 16 -> 15 -> 14 (E, one char per ArrowLeft), then leaving the
    // block enters T and T moves four tokens: 14 -> 6 -> 0.
    const expected = [
      { cursor: 17, mode: "E" },
      { cursor: 16, mode: "E" },
      { cursor: 15, mode: "E" },
      { cursor: 14, mode: "E" },
      { cursor: 6, mode: "T" },
      { cursor: 0, mode: "T" },
      { cursor: 0, mode: "T" },
    ];
    for (let step = 0; step < expected.length; step += 1) {
      await page.keyboard.press("ArrowLeft");
      await page.waitForTimeout(80);
      card = await snapshot(page, `single ArrowLeft #${step + 1}`);
      assert(
        card.cursor === expected[step].cursor,
        `ArrowLeft #${step + 1} cursor=${expected[step].cursor} (got ${card.cursor})`,
      );
      assert(
        card.mode === expected[step].mode,
        `ArrowLeft #${step + 1} mode=${expected[step].mode} (got ${card.mode})`,
      );
      const display = await readTokenDisplay(page);
      assert(
        JSON.stringify(display) === JSON.stringify(initialDisplay),
        `underline tokens stay fixed after ArrowLeft #${step + 1}`,
      );
    }
    // Keep pressing one ArrowLeft at a time; nothing changes anymore.
    for (let step = 0; step < 5; step += 1) {
      await page.keyboard.press("ArrowLeft");
      await page.waitForTimeout(40);
    }
    card = await snapshot(page, "after 12 single ArrowLeft presses");
    assert(card.cursor === 0 && card.mode === "T", "T left stops at the frame start");
    assert(
      JSON.stringify(await readTokenDisplay(page)) === JSON.stringify(initialDisplay),
      "underline tokens remain fixed after all single-arrow presses",
    );
    await page.close();
  }

  // -------------------------------------------------------------------------
  // S11: T ArrowRight across a non-empty comma gap lands on the next token's
  // start (8 -> 11, 10 -> 11), not on the previous token tail or next tail.
  // -------------------------------------------------------------------------
  currentScenario = "S11-T-right-skips-comma-gap";
  console.log(`\n[${currentScenario}]`);
  {
    const page = await openPage();
    await focusEditor(page);
    const text = "你好你好你好你好你好，你好你好你好你好你好你好你好";
    await page.keyboard.type(text);
    await waitText(page, text);
    const display = await readTokenDisplay(page);
    assert(
      display.filter((token) => token.protected).length === 4,
      "only the four tail characters are protected",
    );

    // Click the comma gap while E is frozen: E exits to T and the caret is at
    // the gap start (10).
    await clickGapStart(page, 0);
    let card = await snapshot(page, "T cursor at comma gap start");
    assert(card.mode === "T" && card.cursor === 10, "gap click gives T cursor 10");

    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(80);
    card = await snapshot(page, "T ArrowRight from gap 10 -> token start 11");
    assert(card.cursor === 11, `ArrowRight from gap should land on 11 (got ${card.cursor})`);
    assert(card.mode === "T", "gap navigation stays in T");

    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(80);
    card = await snapshot(page, "T ArrowRight from token start 11 -> 13");
    assert(card.cursor === 13, "right movement continues to the next token start 13");

    // Go back near the gap: 13 -> (T left 4 tokens) 4 -> 6 -> 8 -> 11 -> 13.
    await page.keyboard.press("ArrowLeft");
    await page.waitForFunction(() => window.__stateFormalDev.runtime.cursor === 4);
    const cursors = [];
    for (let step = 0; step < 4; step += 1) {
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(80);
      card = await snapshot(page, `returning right step ${step + 2}`);
      cursors.push(card.cursor);
    }
    assert(
      JSON.stringify(cursors) === JSON.stringify([6, 8, 11, 13]),
      `token start before gap 8 should jump to 11 (got ${JSON.stringify(cursors)})`,
    );
    assert(card.mode === "T", "the gap jump remains in T");
    assert(
      JSON.stringify(await readTokenDisplay(page)) === JSON.stringify(display),
      "underline tokens stay fixed while moving across the comma gap",
    );
    await page.close();
  }

  // -------------------------------------------------------------------------
  // S12: a multi-symbol gap ("，，") is inside the protected block (all four
  // protectable characters are protected), so E steps through it by character.
  // After leaving E, reach the gap start by keyboard (Shift+Right, Right) and
  // verify T ArrowRight skips the whole two-char gap to the next token start.
  // -------------------------------------------------------------------------
  currentScenario = "S12-T-right-skips-multi-symbol-gap";
  console.log(`\n[${currentScenario}]`);
  {
    const page = await openPage();
    await focusEditor(page);
    await page.keyboard.type("你好，，你好");
    await waitText(page, "你好，，你好");
    let card = await snapshot(page, "E with four protected chars around a two-char gap");
    assert(card.mode === "E", "typing ends in E");

    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => window.__stateFormalDev.runtime.mode === "T");
    await page.waitForTimeout(60);
    card = await snapshot(page, "ArrowRight leaves protected block for T at 6");
    assert(card.cursor === 6, "leaving the protected block lands at the tail 6");

    await page.keyboard.press("ArrowLeft");
    await page.waitForFunction(() => window.__stateFormalDev.runtime.cursor === 0);
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => window.__stateFormalDev.runtime.cursor === 1);
    await page.waitForTimeout(60);
    card = await snapshot(page, "T token start before two-char gap (cursor 1)");
    assert(card.mode === "T" && card.cursor === 1, "cursor is at token start 1");

    // Keyboard-only route to the gap start: Shift+Right selects the token
    // before the gap (cursor at its tail 2), then plain Right collapses the
    // selection to its end (2 = gap start).
    await page.keyboard.press("Shift+ArrowRight");
    await page.waitForTimeout(80);
    card = await snapshot(page, "Shift+Right selects the token ending at gap start 2");
    assert(
      card.cursor === 2 && card.selectionRange[0] === 1 && card.selectionRange[1] === 2,
      "Shift+Right puts the cursor at the tail of token [1,2]",
    );
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(
      () =>
        window.__stateFormalDev.runtime.cursor === 2 &&
        window.__stateFormalDev.runtime.selectionAnchor === null,
    );
    await page.waitForTimeout(60);
    card = await snapshot(page, "plain Right collapses selection to gap start 2");
    assert(card.mode === "T" && card.cursor === 2, "T cursor is at two-char gap start 2");

    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(80);
    card = await snapshot(page, "T ArrowRight skips the whole two-char gap to 4");
    assert(card.cursor === 4, `ArrowRight from 2 should land on 4 (got ${card.cursor})`);

    await page.keyboard.press("ArrowLeft");
    await page.waitForFunction(() => window.__stateFormalDev.runtime.cursor === 0);
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => window.__stateFormalDev.runtime.cursor === 1);
    await page.waitForTimeout(60);
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(80);
    card = await snapshot(page, "T ArrowRight from 1 skips gap to 4");
    assert(card.cursor === 4, `ArrowRight from 1 should land on 4 (got ${card.cursor})`);

    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(80);
    card = await snapshot(page, "T ArrowRight 4 -> 5");
    assert(card.cursor === 5, "right movement continues to the next protected char 5");
    await page.close();
  }

  if (pageErrors.length > 0) {
    throw new Error(`browser errors:\n${pageErrors.join("\n")}`);
  }
  console.log("\nScenario E2E passed");
} catch (error) {
  console.error(`\nScenario E2E failed in ${currentScenario}: ${error.message ?? error}`);
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
  fs.mkdirSync(path.dirname(tracePath), { recursive: true });
  fs.writeFileSync(tracePath, trace.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  console.log(`State-card trace: ${tracePath}`);
}
