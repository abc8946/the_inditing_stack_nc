import { chromium } from "playwright-core";

const edgePath = process.env.EDGE_PATH;
const launchOptions = edgePath
  ? { executablePath: edgePath, headless: true }
  : { channel: "msedge", headless: true };
const baseUrl =
  process.env.FORMAL_UI_URL ?? "http://127.0.0.1:5173/formal.html?kernel=legacy";
const browser = await chromium.launch(launchOptions);
const pageErrors = [];

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function attachErrors(page, label) {
  page.on("pageerror", (error) => pageErrors.push(`${label} pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") {
      pageErrors.push(`${label} console: ${message.text()}`);
    }
  });
}

async function openPage(viewport = { width: 1200, height: 270 }) {
  const page = await browser.newPage({ viewport });
  attachErrors(page, "formal");
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.waitForSelector(".app-frame");
  await page.waitForFunction(() => Boolean(window.__formalDev?.ui));
  return page;
}

async function state(page) {
  return page.evaluate(() => window.__formalDev.session.getState());
}

async function clear(page) {
  await page.locator(".editor-content").focus();
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Backspace");
  await page.waitForTimeout(30);
}

async function type(page, text) {
  await page.locator(".editor-content").focus();
  await page.keyboard.type(text);
  await page.waitForTimeout(40);
}

async function layout(page) {
  return page.evaluate(() => {
    const pick = (selector) => document.querySelector(selector);
    const rect = (selector) => {
      const box = pick(selector).getBoundingClientRect();
      return { width: box.width, height: box.height, top: box.top };
    };
    const frame = pick(".app-frame");
    const panel = pick(".function-panel");
    return {
      frame: rect(".app-frame"),
      editor: rect(".editor-pane"),
      splitter: rect(".splitter"),
      panel: rect(".function-panel"),
      density: frame.dataset.density,
      tight: frame.dataset.tight,
      supported: pick("#app").dataset.supported,
      scaled: pick("#app").dataset.scaled,
      panelClientHeight: panel.clientHeight,
      panelScrollHeight: panel.scrollHeight,
      panelClientWidth: panel.clientWidth,
      panelScrollWidth: panel.scrollWidth,
      panelOverflowY: getComputedStyle(panel).overflowY,
    };
  });
}

function near(actual, expected, tolerance = 0.75) {
  return Math.abs(actual - expected) <= tolerance;
}

async function selectBackspaceSuite(page, label) {
  await page.locator(".split-arrow").click();
  await page.waitForSelector(".formal-menu");
  await page.locator(".menu-item", { hasText: label }).click();
  await page.waitForTimeout(30);
}

// ---------------------------------------------------------------------------
// 1. Normal mode: layout, token rendering, queue, candidates, right click,
//    undo/redo, native selection.
// ---------------------------------------------------------------------------

const normal = await openPage();
let metrics = await layout(normal);
assert(metrics.frame.height === 270, "270px frame height");
assert(metrics.editor.height === 105, "270px editor height");
assert(metrics.splitter.height === 8, "270px splitter height");
assert(metrics.panel.height === 157, "270px panel height");
assert(metrics.density === "normal", "270px uses normal density");
assert(metrics.panelScrollHeight === metrics.panelClientHeight, "270px panel must not scroll");

await type(normal, "张三很饿，他看到街边有烤肠，夜色慢慢落下来");
const tokenSummary = await normal.evaluate(() => ({
  tones: [...document.querySelectorAll(".editor-content .tok")].map((el) => el.className),
  protectedCount: document.querySelectorAll(".editor-content .tok.protected").length,
  hits: document.querySelectorAll(".underlay-box.hit").length,
}));
assert(tokenSummary.tones.some((name) => name.includes("tone-a")), "token tone A");
assert(tokenSummary.tones.some((name) => name.includes("tone-b")), "token tone B");
assert(tokenSummary.protectedCount >= 4, "low-error protection characters are present");
assert(tokenSummary.hits > 0, "hit backgrounds are rendered");

await clear(normal);
await type(normal, "他 她 它");
const queue = await normal.evaluate(() => ({
  rows: [...document.querySelectorAll(".queue-table tbody tr")].map((row) => ({
    slot: row.dataset.slot,
    label: row.querySelector(".queue-label")?.textContent,
    columns: [...row.querySelectorAll("td")].reduce(
      (total, cell) => total + Number(cell.getAttribute("colspan") ?? 1),
      0,
    ),
    candidates: [...row.querySelectorAll(".cand:not(.empty)")].map((cand) => cand.textContent),
    empty: row.querySelectorAll(".cand.empty").length,
    badges: row.querySelectorAll(".d-badge").length,
  })),
  rowCount: document.querySelectorAll(".queue-table tbody tr").length,
  dText: document.querySelector(".d-status")?.textContent,
}));
assert(queue.rowCount === 3, "three queue rows");
assert(queue.rows.map((row) => row.label).join("") === "ABC", "queue labels A/B/C");
assert(queue.rows.every((row) => row.columns === 4), "every queue row keeps four slots");
assert(queue.rows[0].candidates.join("|") === "1他|2她|3它", "A candidates follow config order");
assert(queue.rows[0].badges === 0, "no D badge before defaults are set");
assert(queue.dText.includes("未设置"), "D status starts unset");

await normal.locator(".btn", { hasText: "选候选" }).click();
await normal.waitForTimeout(40);
const selected = await normal.evaluate(() => ({
  names: [...document.querySelectorAll(".cand.selected")].map((el) => el.textContent),
  candidateTargetIndex: window.__formalDev.session.getState().candidateTargetIndex,
  focused: document.activeElement?.className,
}));
assert(selected.candidateTargetIndex === 0, "Up selects the first candidate in the cycle");
assert(selected.names.length === 1 && selected.names[0].includes("他"), "A row shows the selected candidate");
assert(selected.focused.includes("editor-content"), "button focus returns to the editor");

await normal.locator(".btn", { hasText: "设为全局别名默认" }).click();
await normal.waitForTimeout(40);
const persisted = await normal.evaluate(() => ({
  dValue: document.querySelector(".d-status strong")?.textContent,
  badges: [...document.querySelectorAll(".d-badge")].map((el) => el.textContent),
  aRowBadges: document.querySelectorAll('.queue-table tr[data-slot="A"] .d-badge').length,
}));
assert(persisted.dValue === "他", "D status records the persisted target");
assert(persisted.badges.length === 1, "D badge appears once");
assert(persisted.aRowBadges === 1, "D badge is on the A row");

await clear(normal);
await type(normal, "张叁");
const hitRect = await normal.evaluate(() => {
  const rect = document.querySelector(".underlay-box.hit")?.getBoundingClientRect();
  return rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
});
assert(hitRect, "right-click target hit exists");
await normal.mouse.click(hitRect.x + hitRect.width / 2, hitRect.y + hitRect.height / 2, {
  button: "right",
});
await normal.waitForTimeout(40);
assert((await state(normal)).text === "张三", "right click replaces with the default target");
assert((await normal.locator(".editor-content").innerText()) === "张三", "right-click DOM renders the replacement");

await normal.locator(".editor-content").focus();
await normal.keyboard.press("Control+z");
await normal.waitForTimeout(40);
assert((await state(normal)).text === "张叁", "Ctrl+Z undoes the right-click replacement");
await normal.keyboard.press("Control+y");
await normal.waitForTimeout(40);
assert((await state(normal)).text === "张三", "Ctrl+Y redoes the replacement");

await clear(normal);
await type(normal, "他");
await normal.keyboard.press("ArrowUp");
await normal.keyboard.press("ArrowDown");
await normal.waitForTimeout(40);
assert((await state(normal)).text === "她", "Up then Down replaces with the selected candidate");
assert((await state(normal)).matches.length === 0, "replacement removes that hit from the current scan");
await normal.keyboard.press("Control+z");
await normal.waitForTimeout(40);
const undone = await state(normal);
assert(undone.text === "他", "undo restores the replaced text");
assert(undone.matches.length === 1, "undo restores the scan state");

await clear(normal);
await type(normal, "alpha beta");
await normal.keyboard.down("Shift");
await normal.keyboard.press("ArrowLeft");
await normal.keyboard.up("Shift");
await normal.keyboard.type("x");
await normal.waitForTimeout(40);
assert((await state(normal)).text === "alpha betx", "Shift+Arrow selects and typing replaces it");
await normal.keyboard.press("Control+z");
await normal.waitForTimeout(40);
assert((await state(normal)).text === "alpha beta", "undo restores the selection replacement");

await clear(normal);
await type(normal, "abc");
await normal.keyboard.press("Control+a");
await normal.waitForTimeout(40);
await normal.keyboard.press("Backspace");
await normal.waitForTimeout(40);
assert((await state(normal)).text === "", "native Ctrl+A plus kernel delete clears the frame");

// More menu and high-miss arrow menu are reachable and dispatch commands.
await normal.locator(".btn", { hasText: "更多" }).click();
await normal.waitForSelector(".formal-menu");
assert((await normal.locator(".formal-menu .menu-item").count()) >= 4, "More menu has its entries");
await normal.locator(".menu-item", { hasText: "按字符编辑" }).click();
await normal.waitForTimeout(30);
assert((await state(normal)).editMode === "character", "More menu switches edit mode");
await normal.locator(".btn", { hasText: "更多" }).click();
await normal.locator(".menu-item", { hasText: "按 Token 编辑" }).click();
await normal.waitForTimeout(30);
assert((await state(normal)).editMode === "token", "More menu returns to token mode");

await clear(normal);
await type(
  normal,
  "这是一个很长的输入用于验证编辑器内部滚动和光标跟随行为，".repeat(5) + "他",
);
const overflow = await normal.evaluate(() => {
  const viewport = document.querySelector(".editor-viewport");
  const viewportRect = viewport.getBoundingClientRect();
  const boxes = [...document.querySelectorAll(".underlay-box.hit")].map((element) => {
    const rect = element.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom };
  });
  return {
    scrollTop: viewport.scrollTop,
    scrollHeight: viewport.scrollHeight,
    clientHeight: viewport.clientHeight,
    viewportTop: viewportRect.top,
    viewportBottom: viewportRect.bottom,
    boxes,
  };
});
assert(overflow.scrollTop > 0, "long content scrolls inside the two-line editor");
assert(
  overflow.boxes.length > 0 &&
    overflow.boxes.every(
      (box) => box.top >= overflow.viewportTop - 1 && box.bottom <= overflow.viewportBottom + 1,
    ),
  "hit overlays stay aligned and fully visible after editor scrolling",
);
await normal.close();

// ---------------------------------------------------------------------------
// 2. High-miss mode: open fence, Space gate, Enter window/commit, empty fence,
//    and IME composition through the DevTools protocol.
// ---------------------------------------------------------------------------

const highPage = await openPage();
await highPage.locator(".split-main").click();
await highPage.waitForTimeout(30);
let highState = await highPage.evaluate(() => {
  const button = document.querySelector(".split-btn");
  return {
    cls: button.className,
    pressed: document.querySelector(".split-main").getAttribute("aria-pressed"),
    errorMode: window.__formalDev.session.getState().errorMode,
  };
});
assert(highState.cls.includes("is-filled"), "high-miss button becomes filled");
assert(highState.pressed === "true" && highState.errorMode === "high", "high-miss mode toggles");

await type(highPage, "他");
highState = await state(highPage);
assert(highState.text === "他" && highState.fence?.state === "open", "first tail input opens a fence");
assert((await highPage.locator(".underlay-box.fence.open").count()) >= 1, "open fence background is drawn");
assert(
  (await highPage.locator(".editor-content").evaluate((el) => getComputedStyle(el).caretColor)) ===
    "rgb(185, 60, 55)",
  "caret is red inside the fence",
);
assert((await highPage.locator(".queue-table tbody tr").count()) === 1, "scanning stays active in high-miss mode");

await highPage.keyboard.press(" ");
await highPage.waitForTimeout(40);
highState = await state(highPage);
assert(highState.fence?.state === "window", "Space closes the fence into a processing window");
assert(highState.text === "他", "Space gate does not insert a space");
assert((await highPage.locator(".underlay-box.fence.window").count()) >= 1, "hatched window background is drawn");

await highPage.keyboard.press("Enter");
await highPage.waitForTimeout(40);
highState = await state(highPage);
assert(highState.fence === null && highState.text === "他", "Enter exits the processing window without committing");
assert(await highPage.evaluate(() => window.__formalDev.lastCommit === null), "window exit is not a commit");

await highPage.keyboard.press("Enter");
await highPage.waitForTimeout(40);
assert((await state(highPage)).text === "", "second Enter commits and clears the frame");
assert(
  (await highPage.evaluate(() => window.__formalDev.lastCommit?.insertedText)) === "他\n",
  "commit appends the configured trailing newline",
);

await type(highPage, "a");
await highPage.keyboard.press("Backspace");
await highPage.waitForTimeout(40);
highState = await state(highPage);
assert(highState.text === "" && highState.fence?.state === "open", "empty fence is retained");
assert(
  await highPage.locator(".editor-content").evaluate((el) => el.classList.contains("caret-red")),
  "empty fence still uses the red caret",
);
assert((await highPage.locator(".underlay-box.fence").count()) === 0, "empty fence draws no background");
await type(highPage, "b");
highState = await state(highPage);
assert(highState.fence?.start === 0, "typing into an empty fence keeps its original start");
assert((await highPage.locator(".underlay-box.fence").count()) >= 1, "retyped fence background returns");
await highPage.keyboard.press("Enter");
await highPage.waitForTimeout(40);
assert((await state(highPage)).fence === null, "Enter cancels the open fence");
await clear(highPage);

// IME: native composition must not touch kernel state until commit.
await highPage.locator(".editor-content").focus();
const cdp = await highPage.context().newCDPSession(highPage);
await cdp.send("Input.imeSetComposition", {
  text: "ni",
  selectionStart: 2,
  selectionEnd: 2,
  replacementStart: 0,
  replacementEnd: 0,
});
await highPage.waitForTimeout(60);
const composing = await highPage.evaluate(() => ({
  state: window.__formalDev.session.getState().text,
  dom: document.querySelector(".editor-content").textContent,
  composing: document.querySelector(".editor-pane").classList.contains("is-composing"),
  fence: window.__formalDev.session.getState().fence,
}));
assert(composing.state === "", "IME composition is not written into the frame");
assert(composing.dom === "ni" && composing.composing, "native composition stays on the input surface");
assert(composing.fence === null, "IME composition does not open a fence before commit");
await cdp.send("Input.insertText", { text: "你" });
await highPage.waitForTimeout(80);
highState = await state(highPage);
assert(highState.text === "你", "committed IME text reaches the frame");
assert(highState.fence?.state === "open", "committed IME text opens a fence in high-miss mode");
assert(
  await highPage.locator(".editor-pane").evaluate((el) => !el.classList.contains("is-composing")),
  "composition state ends after commit",
);
await highPage.close();

// ---------------------------------------------------------------------------
// 2b. High-miss processing window: Backspace marks old draft, typing consumes
//     it, typing past the old length stays in the window, and finalization
//     discards only the unconsumed old draft.
// ---------------------------------------------------------------------------

const windowPage = await openPage();
await windowPage.locator(".split-main").click();
await windowPage.locator(".split-arrow").click();
await windowPage.waitForSelector(".formal-menu");
assert(
  (await windowPage.locator(".formal-menu .menu-item").count()) >= 5,
  "high-miss menu exposes Backspace suite entries",
);
await windowPage.locator(".menu-item", { hasText: "Backspace：范围覆写" }).click();
await windowPage.waitForTimeout(30);
assert(
  (await state(windowPage)).backspaceSuite === "range-overwrite",
  "range-overwrite suite can be selected from the high-miss menu",
);
await type(windowPage, "abcd");
await windowPage.keyboard.press(" ");
await windowPage.waitForTimeout(40);
await windowPage.keyboard.press("Backspace");
await windowPage.waitForTimeout(50);

let windowState = await state(windowPage);
assert(
  windowState.fence?.state === "window" &&
    windowState.window?.overwriteStarted === true,
  "Backspace starts window overwrite",
);
assert(
  JSON.stringify(windowState.window?.oldDraftRanges) ===
    JSON.stringify([{ start: 0, end: 4 }]),
  "the whole window becomes old draft",
);
assert(
  (await windowPage.locator(".underlay-box.old-draft").count()) >= 1,
  "old-draft strike overlay is drawn",
);
const oldDraftVisual = await windowPage.evaluate(() => ({
  highlight:
    typeof CSS !== "undefined" &&
    typeof CSS.highlights?.has === "function" &&
    CSS.highlights.has("text-input-stack-old-draft"),
  oldTokens: document.querySelectorAll(".editor-content .tok.old-token").length,
}));
assert(oldDraftVisual.highlight, "old-draft low-contrast highlight is registered");
assert(oldDraftVisual.oldTokens >= 1, "old-draft token underlines are weakened");

await type(windowPage, "xy");
await windowPage.waitForTimeout(40);
windowState = await state(windowPage);
assert(windowState.text === "xycd", "native typing consumes old draft");
assert(
  JSON.stringify(windowState.window?.oldDraftRanges) ===
    JSON.stringify([{ start: 2, end: 4 }]),
  "remaining old-draft range shrinks after overwrite",
);
assert(
  (await windowPage.locator(".editor-content").textContent()) === "xycd",
  "editor DOM follows the consumed old draft",
);

await type(windowPage, "efgh");
await windowPage.waitForTimeout(40);
windowState = await state(windowPage);
assert(
  windowState.text === "xyefgh" && windowState.fence?.state === "window",
  "input longer than the old draft remains in the window",
);
assert(windowState.window?.overwriteStarted === true, "overwrite state persists");
assert(windowState.window?.oldDraftRanges.length === 0, "old draft is fully consumed");
assert(
  (await windowPage.locator(".underlay-box.old-draft").count()) === 0,
  "old-draft overlay disappears after all old draft is consumed",
);
assert(
  await windowPage.evaluate(
    () => !CSS.highlights?.has("text-input-stack-old-draft"),
  ),
  "old-draft highlight is removed after all old draft is consumed",
);

await windowPage.keyboard.press("Enter");
await windowPage.waitForTimeout(40);
windowState = await state(windowPage);
assert(
  windowState.text === "xyefgh" && windowState.fence === null && windowState.window === null,
  "Enter closes a fully consumed window without changing new text",
);

await clear(windowPage);
await type(windowPage, "wxyz");
await windowPage.keyboard.press(" ");
await windowPage.waitForTimeout(40);
await windowPage.keyboard.press("Backspace");
await windowPage.waitForTimeout(40);
await type(windowPage, "Q");
await windowPage.waitForTimeout(40);
windowState = await state(windowPage);
assert(windowState.text === "Qxyz", "short replacement leaves old draft");
await windowPage.keyboard.press("Enter");
await windowPage.waitForTimeout(40);
windowState = await state(windowPage);
assert(windowState.text === "Q", "window finalization discards unconsumed old draft");
assert(windowState.fence === null && windowState.window === null, "window state is gone");
await windowPage.close();

// ---------------------------------------------------------------------------
// 2c. High-miss Y1: the first arrow reaches a window edge, and moving beyond
//     that edge again exits the processing window.
// ---------------------------------------------------------------------------

const y1Page = await openPage();
await y1Page.locator(".split-main").click();
await selectBackspaceSuite(y1Page, "Backspace：范围覆写");
assert(
  (await state(y1Page)).backspaceSuite === "range-overwrite",
  "range-overwrite suite is active for Y1",
);
await type(y1Page, "abcd");
await y1Page.keyboard.press(" ");
await y1Page.waitForTimeout(40);
await y1Page.keyboard.press("ArrowLeft");
await y1Page.waitForTimeout(40);
let y1State = await state(y1Page);
assert(y1State.cursor === 0, "first ArrowLeft jumps to the window start");
assert(
  y1State.window?.y1?.active === true &&
    y1State.window?.y1?.keptSide === "left" &&
    y1State.window?.y1?.boundary === 0,
  "first ArrowLeft remembers the retained left side",
);
await y1Page.keyboard.press("ArrowLeft");
await y1Page.waitForTimeout(40);
y1State = await state(y1Page);
assert(
  y1State.fence === null && y1State.window === null && y1State.text === "abcd",
  "moving past the window edge exits without changing text",
);
await y1Page.close();

// ---------------------------------------------------------------------------
// 2d. Window exits: left arrow may exit, right arrow stays, Space exits.
// ---------------------------------------------------------------------------

const exitPage = await openPage();
await exitPage.locator(".split-main").click();
await type(exitPage, "abcd");
await exitPage.keyboard.press(" ");
await exitPage.waitForTimeout(40);
await exitPage.keyboard.press("ArrowRight");
await exitPage.waitForTimeout(40);
let exitState = await state(exitPage);
assert(
  exitState.fence?.state === "window" &&
    exitState.window !== null &&
    exitState.cursor === 4,
  "right arrow at the window end keeps the window active",
);
await exitPage.keyboard.press("ArrowLeft");
await exitPage.waitForTimeout(40);
exitState = await state(exitPage);
assert(
  exitState.cursor === 0 && exitState.fence?.state === "window",
  "normal left arrow first reaches the window start",
);
await exitPage.keyboard.press("ArrowLeft");
await exitPage.waitForTimeout(40);
exitState = await state(exitPage);
assert(
  exitState.fence === null &&
    exitState.window === null &&
    exitState.text === "abcd" &&
    exitState.cursor === 0,
  "left arrow can exit the window",
);
await exitPage.close();

const spaceExitPage = await openPage();
await spaceExitPage.locator(".split-main").click();
await type(spaceExitPage, "abcd");
await spaceExitPage.keyboard.press(" ");
await spaceExitPage.waitForTimeout(40);
await spaceExitPage.keyboard.press(" ");
await spaceExitPage.waitForTimeout(40);
const spaceExitState = await state(spaceExitPage);
assert(
  spaceExitState.fence === null &&
    spaceExitState.window === null &&
    spaceExitState.text === "abcd" &&
    spaceExitState.cursor === 4,
  "Space exits an active window while keeping the text and caret",
);
await spaceExitPage.close();

// ---------------------------------------------------------------------------
// 3. Layout sizes, splitter clamp, and scale behavior.
// ---------------------------------------------------------------------------

const layoutPage = await openPage();
for (const height of [270, 200, 180, 160, 153, 152]) {
  await layoutPage.setViewportSize({ width: 1200, height });
  await layoutPage.waitForTimeout(100);
  metrics = await layout(layoutPage);
  if (height === 270) {
    assert(metrics.editor.height === 105 && metrics.panel.height === 157, "270px heights");
    assert(metrics.density === "normal" && metrics.tight === "false", "270px normal density");
  }
  if (height === 200) {
    assert(metrics.editor.height === 105 && metrics.panel.height === 87, "200px heights");
    assert(metrics.density === "compact" && metrics.tight === "false", "200px compact density");
    assert(metrics.panelScrollHeight === metrics.panelClientHeight, "200px panel must not scroll");
  }
  if (height === 180) {
    assert(metrics.editor.height === 96 && metrics.panel.height === 76, "180px heights");
    assert(metrics.tight === "true", "180px releases inner padding");
    assert(metrics.panelScrollHeight === metrics.panelClientHeight, "180px panel must not scroll");
  }
  if (height === 160) {
    assert(metrics.scaled === "true", "160px scales the frozen 180px layout");
    assert(near(metrics.frame.height, 160), "160px visual frame height");
    assert(near(metrics.editor.height, (96 * 160) / 180, 1.5), "160px scaled editor height");
    assert(near(metrics.panel.height, (76 * 160) / 180, 1.5), "160px scaled panel height");
  }
  if (height === 153) {
    assert(metrics.supported === "true", "153px is the absolute support floor");
    assert(near(metrics.frame.height, 153), "153px visual frame height");
  }
  if (height === 152) {
    assert(metrics.supported === "false", "152px is unsupported");
    assert(near(metrics.frame.height, 153), "unsupported height clamps at 0.85 scale");
  }
}

await layoutPage.setViewportSize({ width: 746, height: 258 });
await layoutPage.waitForTimeout(100);
metrics = await layout(layoutPage);
assert(metrics.panelScrollHeight === metrics.panelClientHeight, "narrow 258px panel wraps without vertical scrolling");
assert(metrics.panelScrollWidth === metrics.panelClientWidth, "narrow panel does not overflow horizontally");
const clippedControls = await layoutPage.evaluate(() => {
  const pane = document.querySelector(".control-pane").getBoundingClientRect();
  return [...document.querySelectorAll(".btn, .d-status, .split-btn")].filter((element) => {
    const rect = element.getBoundingClientRect();
    return (
      rect.right > pane.right + 0.5 ||
      rect.left < pane.left - 0.5 ||
      rect.bottom > window.innerHeight + 0.5
    );
  }).length;
});
assert(clippedControls === 0, "narrow host panel does not clip controls");

await layoutPage.setViewportSize({ width: 600, height: 270 });
await layoutPage.waitForTimeout(100);
metrics = await layout(layoutPage);
assert(metrics.scaled === "true", "narrow width scales the frozen 760px layout");
assert(near(metrics.frame.width, 600, 1), "600px width fills the viewport after scaling");
assert(near(metrics.frame.height, 270, 1), "width scaling preserves the visual height");
assert(
  near(metrics.editor.height, (105 * 600) / 760, 1.5),
  "600px scaled editor height",
);
assert(
  metrics.panelScrollWidth === metrics.panelClientWidth,
  "width-scaled panel does not overflow horizontally",
);
const widthClippedControls = await layoutPage.evaluate(() => {
  const pane = document.querySelector(".control-pane").getBoundingClientRect();
  return [...document.querySelectorAll(".btn, .d-status, .split-btn")].filter((element) => {
    const rect = element.getBoundingClientRect();
    return (
      rect.right > pane.right + 0.5 ||
      rect.left < pane.left - 0.5 ||
      rect.bottom > window.innerHeight + 0.5
    );
  }).length;
});
assert(widthClippedControls === 0, "width-scaled controls are not clipped");

await layoutPage.setViewportSize({ width: 1200, height: 270 });
await layoutPage.waitForTimeout(80);
async function dragSplitter(page, deltaY) {
  const box = await page.locator(".splitter").boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + deltaY, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(60);
}
await dragSplitter(layoutPage, 60);
metrics = await layout(layoutPage);
assert(near(metrics.editor.height, 165, 1), "splitter drag grows the editor");
assert(near(metrics.panel.height, 97, 1), "splitter drag shrinks the panel");
await dragSplitter(layoutPage, 300);
metrics = await layout(layoutPage);
assert(near(metrics.editor.height, 175, 1) && near(metrics.panel.height, 87, 1), "2:1 drag limit");
await dragSplitter(layoutPage, -300);
metrics = await layout(layoutPage);
assert(near(metrics.editor.height, 96, 1) && near(metrics.panel.height, 166, 1), "two-line editor floor");
assert(
  (await layoutPage.locator(".splitter").getAttribute("aria-valuenow")) === "96",
  "splitter exposes its current editor height",
);
await layoutPage.close();

await browser.close();

if (pageErrors.length > 0) {
  console.error("browser errors:\n" + pageErrors.join("\n"));
  process.exitCode = 1;
} else {
  console.log("Formal UI smoke test passed");
}
