import { chromium } from "playwright-core";

const edgePath = process.env.EDGE_PATH;
const launchOptions = edgePath
  ? { executablePath: edgePath, headless: true }
  : { channel: "msedge", headless: true };
const baseUrl =
  process.env.STATE_FORMAL_UI_URL ?? "http://127.0.0.1:5173/formal.html";

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

const browser = await chromium.launch(launchOptions);
const pageErrors = [];
const page = await browser.newPage({ viewport: { width: 1200, height: 270 } });
page.on("pageerror", (error) => pageErrors.push(`pageerror: ${error.message}`));
page.on("console", (message) => {
  if (message.type() === "error") {
    pageErrors.push(`console: ${message.text()}`);
  }
});

await page.goto(baseUrl, { waitUntil: "networkidle" });
await page.waitForSelector(".app-frame");
await page.waitForFunction(() => Boolean(window.__stateFormalDev?.ui));

const readRuntime = (target = page) =>
  target.evaluate(() => {
    const dev = window.__stateFormalDev;
    const runtime = dev.runtime;
    return {
      text: runtime.text,
      mode: runtime.mode,
      cursor: runtime.cursor,
      commitPending: runtime.commitPending,
      candidateTargetIndex: runtime.candidateTargetIndex,
      lastCommit: runtime.lastCommit,
      commits: dev.commits.length,
      lastError: dev.lastError,
    };
  });

await page.locator(".editor-content").focus();
await page.keyboard.type("他");
await page.waitForFunction(() => window.__stateFormalDev.runtime.text === "他");
await page.waitForTimeout(60);

let runtime = await readRuntime();
assert(runtime.text === "他", "native typing reaches the new kernel");
assert(runtime.mode === "E", "T text entry enters E");
assert(runtime.lastError === null, "no command error after typing");

const typed = await page.evaluate(() => ({
  tokens: [...document.querySelectorAll(".editor-content .tok")].map(
    (element) => element.textContent,
  ),
  hits: document.querySelectorAll(".underlay-box.hit").length,
  queueRows: document.querySelectorAll(".queue-table tbody tr").length,
}));
assert(typed.tokens.includes("他"), "token underline is rendered");
assert(typed.hits >= 1, "hit background is rendered");
assert(typed.queueRows >= 1, "candidate queue is rendered");

await page.keyboard.press("ArrowUp");
await page.waitForFunction(
  () => window.__stateFormalDev.runtime.candidateTargetIndex === 1,
);
await page.keyboard.press("ArrowDown");
await page.waitForFunction(() => window.__stateFormalDev.runtime.text === "她");
await page.waitForTimeout(60);
runtime = await readRuntime();
assert(runtime.text === "她", "candidate replacement reaches the new kernel");
assert(runtime.mode === "E", "replacement keeps E when possible");
assert(runtime.lastError === null, "no command error after replacement");

const replaced = await page.evaluate(() => ({
  tokens: [...document.querySelectorAll(".editor-content .tok")].map(
    (element) => element.textContent,
  ),
  queueRows: document.querySelectorAll(".queue-table tbody tr").length,
}));
assert(replaced.tokens.includes("她"), "replacement re-renders the token");
assert(replaced.queueRows === 0, "replacement clears the current hit");

await page.keyboard.press("Space");
await page.waitForFunction(() => window.__stateFormalDev.runtime.text === "她 ");
await page.waitForTimeout(40);
runtime = await readRuntime();
assert(runtime.mode === "E", "normal-mode Space stays in E");
assert(runtime.text === "她 ", "normal-mode Space inserts text");

await page.keyboard.press("Enter");
await page.waitForFunction(
  () => window.__stateFormalDev.runtime.commitPending === true,
);
await page.waitForTimeout(40);
runtime = await readRuntime();
assert(runtime.mode === "T", "clean-tail Enter exits E to T while committing");
assert(runtime.cursor === 2, "clean-tail Enter commits at the frame end");
assert(runtime.commits === 1, "one Enter at a clean normal tail starts one commit");
assert(runtime.lastCommit?.text === "她 ", "commit carries the frame text");
assert(runtime.lastCommit?.insertedText === "她 \n", "commit appends newline");

const finished = await page.evaluate(() =>
  window.__stateFormalDev.client.finishCommit(),
);
assert(finished === true, "finishCommit succeeds");
await page.waitForFunction(() => window.__stateFormalDev.runtime.text === "");
await page.waitForTimeout(40);
const cleared = await page.evaluate(() => ({
  tokens: document.querySelectorAll(".editor-content .tok").length,
  text: window.__stateFormalDev.runtime.text,
}));
assert(cleared.text === "" && cleared.tokens === 0, "frame is cleared after commit");

// High-miss mode: fence -> window -> finalize -> sentinel commit.
await page.locator(".split-main").click();
await page.waitForFunction(() => window.__stateFormalDev.runtime.settings.errorMode === "high");
await page.waitForTimeout(40);
await page.locator(".editor-content").focus();
await page.keyboard.type("他");
await page.waitForFunction(
  () =>
    window.__stateFormalDev.runtime.text === "他" &&
    window.__stateFormalDev.runtime.activeFence?.lifecycle === "open",
);
await page.waitForTimeout(60);
let highRuntime = await readRuntime();
assert(highRuntime.mode === "E", "high-miss tail input enters E");
assert(
  (await page.locator(".underlay-box.fence.open").count()) >= 1,
  "open fence background is drawn",
);
assert(
  (await page.locator(".queue-table tbody tr").count()) >= 1,
  "scanning stays active in high-miss mode",
);

await page.keyboard.press(" ");
await page.waitForFunction(
  () => window.__stateFormalDev.runtime.activeFence?.lifecycle === "window",
);
await page.waitForTimeout(40);
highRuntime = await readRuntime();
assert(highRuntime.text === "他", "high-miss Space gate does not insert a space");
assert(
  (await page.locator(".underlay-box.fence.window").count()) >= 1,
  "hatched window background is drawn",
);

// Candidate replacement stays inside the active window and keeps E.
await page.keyboard.press("ArrowUp");
await page.waitForFunction(
  () => window.__stateFormalDev.runtime.candidateTargetIndex === 1,
);
await page.keyboard.press("ArrowDown");
await page.waitForFunction(() => window.__stateFormalDev.runtime.text === "她");
await page.waitForTimeout(60);
highRuntime = await readRuntime();
const windowReplacement = await page.evaluate(() => ({
  fence: window.__stateFormalDev.runtime.activeFence?.lifecycle ?? null,
  queueRows: document.querySelectorAll(".queue-table tbody tr").length,
  tokens: [...document.querySelectorAll(".editor-content .tok")].map(
    (element) => element.textContent,
  ),
}));
assert(highRuntime.mode === "E", "window candidate replacement stays in E");
assert(windowReplacement.fence === "window", "window candidate replacement keeps the window");
assert(windowReplacement.queueRows === 0, "window candidate replacement clears the hit");
assert(windowReplacement.tokens.includes("她"), "window candidate re-renders its token");
assert(highRuntime.commits === 1, "window candidate replacement is not a commit");

await page.keyboard.press("Enter");
await page.waitForFunction(
  () => window.__stateFormalDev.runtime.activeFence === null,
);
await page.waitForTimeout(40);
highRuntime = await readRuntime();
assert(highRuntime.mode === "T", "window Enter exits to T");
assert(highRuntime.commits === 1, "window Enter does not commit");
assert(highRuntime.text === "她", "window Enter keeps the replaced frame text");

await page.keyboard.press("Enter");
await page.waitForFunction(
  () => window.__stateFormalDev.runtime.commitPending === true,
);
await page.waitForTimeout(40);
highRuntime = await readRuntime();
assert(highRuntime.commits === 2, "sentinel Enter starts the commit");
assert(highRuntime.lastCommit?.insertedText === "她\n", "high-miss commit appends newline");

const highFinished = await page.evaluate(() =>
  window.__stateFormalDev.client.finishCommit(),
);
assert(highFinished === true, "high-miss finishCommit succeeds");
await page.waitForFunction(() => window.__stateFormalDev.runtime.text === "");
const highCleared = await page.evaluate(() => ({
  text: window.__stateFormalDev.runtime.text,
  sentinel: window.__stateFormalDev.runtime.tailSentinel !== null,
  errorMode: window.__stateFormalDev.runtime.settings.errorMode,
}));
assert(
  highCleared.text === "" && highCleared.sentinel && highCleared.errorMode === "high",
  "high-miss frame clears while keeping sentinel and mode",
);

// IME composition must stay native until commit, then enter the high-miss fence.
await page.locator(".editor-content").focus();
const cdp = await page.context().newCDPSession(page);
await cdp.send("Input.imeSetComposition", {
  text: "ni",
  selectionStart: 2,
  selectionEnd: 2,
  replacementStart: 0,
  replacementEnd: 0,
});
await page.waitForTimeout(60);
const composing = await page.evaluate(() => ({
  state: window.__stateFormalDev.runtime.text,
  dom: document.querySelector(".editor-content").textContent,
  composing: document.querySelector(".editor-pane").classList.contains("is-composing"),
  fence: window.__stateFormalDev.runtime.activeFence,
}));
assert(composing.state === "", "IME composition is not written into the new kernel");
assert(composing.dom === "ni" && composing.composing, "native composition stays on the input surface");
assert(composing.fence === null, "IME composition does not open a fence before commit");

await cdp.send("Input.insertText", { text: "你" });
await page.waitForFunction(() => window.__stateFormalDev.runtime.text === "你");
await page.waitForTimeout(80);
highRuntime = await readRuntime();
const ime = await page.evaluate(() => ({
  fence: window.__stateFormalDev.runtime.activeFence?.lifecycle ?? null,
  composing: document.querySelector(".editor-pane").classList.contains("is-composing"),
  tokens: [...document.querySelectorAll(".editor-content .tok")].map(
    (element) => element.textContent,
  ),
}));
assert(ime.fence === "open", "committed IME text opens an open fence");
assert(ime.composing === false, "composition state ends after commit");
assert(ime.tokens.includes("你"), "committed IME text is rendered as a token");
assert(highRuntime.lastError === null, "no command error after IME commit");

// Range-overwrite: Backspace marks the old draft, typing consumes it, Enter
// finalizes and drops whatever remains.
const rangePage = await browser.newPage({ viewport: { width: 1200, height: 270 } });
rangePage.on("pageerror", (error) => pageErrors.push(`range pageerror: ${error.message}`));
rangePage.on("console", (message) => {
  if (message.type() === "error") {
    pageErrors.push(`range console: ${message.text()}`);
  }
});
await rangePage.goto(baseUrl, { waitUntil: "networkidle" });
await rangePage.waitForSelector(".app-frame");
await rangePage.waitForFunction(() => Boolean(window.__stateFormalDev?.ui));
await rangePage.locator(".split-main").click();
await rangePage.waitForFunction(
  () => window.__stateFormalDev.runtime.settings.errorMode === "high",
);
await rangePage.locator(".split-arrow").click();
await rangePage.waitForSelector(".formal-menu");
await rangePage.locator(".menu-item", { hasText: "Backspace：范围覆写" }).click();
await rangePage.waitForFunction(
  () => window.__stateFormalDev.runtime.settings.backspaceSuite === "range-overwrite",
);
await rangePage.locator(".editor-content").focus();
await rangePage.keyboard.type("abcd");
await rangePage.waitForFunction(() => window.__stateFormalDev.runtime.text === "abcd");
await rangePage.keyboard.press(" ");
await rangePage.waitForFunction(
  () => window.__stateFormalDev.runtime.activeFence?.lifecycle === "window",
);

await rangePage.keyboard.press("Backspace");
await rangePage.waitForFunction(
  () => window.__stateFormalDev.runtime.getWindowInfo()?.overwriteStarted === true,
);
await rangePage.waitForTimeout(40);
let rangeRuntime = await readRuntime(rangePage);
let rangeWindow = await rangePage.evaluate(() => ({
  info: window.__stateFormalDev.runtime.getWindowInfo(),
  oldDraftOverlays: document.querySelectorAll(".underlay-box.old-draft").length,
  oldTokens: document.querySelectorAll(".editor-content .tok.old-token").length,
}));
assert(rangeRuntime.text === "abcd", "Backspace does not delete in range-overwrite");
assert(
  JSON.stringify(rangeWindow.info?.oldDraftRanges) === JSON.stringify([{ start: 0, end: 4 }]),
  "whole window becomes old draft",
);
assert(rangeWindow.oldDraftOverlays >= 1, "old-draft overlay is drawn");
assert(rangeWindow.oldTokens >= 1, "old-draft tokens are weakened");

await rangePage.keyboard.type("x");
await rangePage.waitForFunction(() => window.__stateFormalDev.runtime.text === "xbcd");
await rangePage.waitForTimeout(40);
await rangePage.keyboard.type("y");
await rangePage.waitForFunction(() => window.__stateFormalDev.runtime.text === "xycd");
await rangePage.waitForTimeout(40);
rangeRuntime = await readRuntime(rangePage);
rangeWindow = await rangePage.evaluate(() => ({
  info: window.__stateFormalDev.runtime.getWindowInfo(),
  text: document.querySelector(".editor-content").textContent,
}));
assert(rangeRuntime.text === "xycd", "typing consumes old draft");
assert(
  JSON.stringify(rangeWindow.info?.oldDraftRanges) === JSON.stringify([{ start: 2, end: 4 }]),
  "old-draft range shrinks",
);
assert(rangeWindow.text === "xycd", "editor DOM follows old-draft consumption");

for (const [character, expected] of [
  ["e", "xyed"],
  ["f", "xyef"],
  ["g", "xyefg"],
  ["h", "xyefgh"],
]) {
  await rangePage.keyboard.type(character);
  await rangePage.waitForFunction(
    (value) => window.__stateFormalDev.runtime.text === value,
    expected,
  );
}
await rangePage.waitForTimeout(40);
rangeWindow = await rangePage.evaluate(() => ({
  info: window.__stateFormalDev.runtime.getWindowInfo(),
  text: window.__stateFormalDev.runtime.text,
}));
assert(rangeWindow.text === "xyefgh", "input beyond old draft stays in window");
assert(rangeWindow.info?.overwriteStarted === true, "overwrite state persists");
assert(rangeWindow.info?.oldDraftRanges.length === 0, "old draft fully consumed");

await rangePage.keyboard.press("Enter");
await rangePage.waitForFunction(
  () => window.__stateFormalDev.runtime.activeFence === null,
);
await rangePage.waitForTimeout(40);
rangeRuntime = await readRuntime(rangePage);
assert(rangeRuntime.text === "xyefgh", "finalize keeps consumed text");
assert(rangeRuntime.mode === "T", "finalize exits to T");
assert(rangeRuntime.commits === 0, "window finalize is not a commit");
await rangePage.close();

// Y1: first left reaches the window start, second left ends the window.
const y1Page = await browser.newPage({ viewport: { width: 1200, height: 270 } });
y1Page.on("pageerror", (error) => pageErrors.push(`y1 pageerror: ${error.message}`));
y1Page.on("console", (message) => {
  if (message.type() === "error") {
    pageErrors.push(`y1 console: ${message.text()}`);
  }
});
await y1Page.goto(baseUrl, { waitUntil: "networkidle" });
await y1Page.waitForSelector(".app-frame");
await y1Page.waitForFunction(() => Boolean(window.__stateFormalDev?.ui));
await y1Page.locator(".split-main").click();
await y1Page.waitForFunction(
  () => window.__stateFormalDev.runtime.settings.errorMode === "high",
);
await y1Page.locator(".split-arrow").click();
await y1Page.waitForSelector(".formal-menu");
await y1Page.locator(".menu-item", { hasText: "Backspace：范围覆写" }).click();
await y1Page.waitForFunction(
  () => window.__stateFormalDev.runtime.settings.backspaceSuite === "range-overwrite",
);
await y1Page.locator(".editor-content").focus();
await y1Page.keyboard.type("abcd");
await y1Page.waitForFunction(() => window.__stateFormalDev.runtime.text === "abcd");
await y1Page.keyboard.press(" ");
await y1Page.waitForFunction(
  () => window.__stateFormalDev.runtime.activeFence?.lifecycle === "window",
);

await y1Page.keyboard.press("ArrowLeft");
await y1Page.waitForFunction(
  () => window.__stateFormalDev.runtime.getWindowInfo()?.y1.active === true,
);
await y1Page.waitForTimeout(40);
let y1Runtime = await readRuntime(y1Page);
let y1Info = await y1Page.evaluate(() =>
  window.__stateFormalDev.runtime.getWindowInfo(),
);
assert(y1Runtime.cursor === 0, "first left jumps to window start");
assert(
  y1Info?.y1.keptSide === "left" && y1Info?.y1.boundary === 0,
  "first left remembers retained left side",
);
assert(y1Runtime.text === "abcd", "Y1 navigation does not delete");

await y1Page.keyboard.press("ArrowLeft");
await y1Page.waitForFunction(
  () => window.__stateFormalDev.runtime.activeFence === null,
);
await y1Page.waitForTimeout(40);
y1Runtime = await readRuntime(y1Page);
assert(y1Runtime.text === "abcd", "Y1 exit keeps text");
assert(y1Runtime.cursor === 0, "Y1 exit leaves cursor at the window start");
assert(y1Runtime.mode === "T", "Y1 exit returns to T");
await y1Page.close();

// Character mode inside a high-miss window: Backspace marks old draft, native
// typing consumes it, and Enter finalizes the unconsumed remainder.
const charPage = await browser.newPage({ viewport: { width: 1200, height: 270 } });
charPage.on("pageerror", (error) => pageErrors.push(`char pageerror: ${error.message}`));
charPage.on("console", (message) => {
  if (message.type() === "error") {
    pageErrors.push(`char console: ${message.text()}`);
  }
});
await charPage.goto(baseUrl, { waitUntil: "networkidle" });
await charPage.waitForSelector(".app-frame");
await charPage.waitForFunction(() => Boolean(window.__stateFormalDev?.ui));
await charPage.locator(".split-main").click();
await charPage.waitForFunction(
  () => window.__stateFormalDev.runtime.settings.errorMode === "high",
);
await charPage.locator(".split-arrow").click();
await charPage.waitForSelector(".formal-menu");
await charPage.locator(".menu-item", { hasText: "Backspace：范围覆写" }).click();
await charPage.waitForFunction(
  () => window.__stateFormalDev.runtime.settings.backspaceSuite === "range-overwrite",
);
await charPage.locator(".editor-content").focus();
await charPage.keyboard.type("abcd");
await charPage.waitForFunction(() => window.__stateFormalDev.runtime.text === "abcd");
await charPage.keyboard.press(" ");
await charPage.waitForFunction(
  () => window.__stateFormalDev.runtime.activeFence?.lifecycle === "window",
);

await charPage.getByRole("button", { name: /更多/ }).click();
await charPage.waitForSelector(".formal-menu");
await charPage.locator(".menu-item", { hasText: "按字符编辑" }).click();
await charPage.waitForFunction(
  () => window.__stateFormalDev.runtime.settings.editMode === "character",
);
await charPage.waitForTimeout(40);
await charPage.locator(".editor-content").focus();
await charPage.keyboard.press("Backspace");
await charPage.waitForFunction(
  () => window.__stateFormalDev.runtime.getWindowInfo()?.overwriteStarted === true,
);
await charPage.waitForTimeout(40);
let charRuntime = await readRuntime(charPage);
let charWindow = await charPage.evaluate(() => ({
  info: window.__stateFormalDev.runtime.getWindowInfo(),
  oldDraftOverlays: document.querySelectorAll(".underlay-box.old-draft").length,
}));
assert(charRuntime.mode === "T", "character mode stays out of E");
assert(charRuntime.text === "abcd", "character-mode Backspace does not delete");
assert(
  JSON.stringify(charWindow.info?.oldDraftRanges) === JSON.stringify([{ start: 0, end: 4 }]),
  "character-mode Backspace marks the whole window old draft",
);
assert(charWindow.oldDraftOverlays >= 1, "character-mode old draft is drawn");

await charPage.keyboard.type("x");
await charPage.waitForFunction(() => window.__stateFormalDev.runtime.text === "xbcd");
await charPage.waitForTimeout(40);
await charPage.keyboard.type("y");
await charPage.waitForFunction(() => window.__stateFormalDev.runtime.text === "xycd");
await charPage.waitForTimeout(40);
charRuntime = await readRuntime(charPage);
charWindow = await charPage.evaluate(() => ({
  info: window.__stateFormalDev.runtime.getWindowInfo(),
}));
assert(charRuntime.mode === "T", "character-mode overwrite stays out of E");
assert(
  JSON.stringify(charWindow.info?.oldDraftRanges) === JSON.stringify([{ start: 2, end: 4 }]),
  "character-mode old draft shrinks",
);

await charPage.keyboard.press("Enter");
await charPage.waitForFunction(
  () => window.__stateFormalDev.runtime.activeFence === null,
);
await charPage.waitForTimeout(40);
charRuntime = await readRuntime(charPage);
assert(charRuntime.text === "xy", "character-mode finalize drops unconsumed old draft");
assert(charRuntime.commits === 0, "character-mode finalize is not a commit");
await charPage.close();

// Character mode from the start in high-miss: the first tail input opens a
// fence automatically, and Space/Backspace/typing/Enter run the window flow.
const charFencePage = await browser.newPage({ viewport: { width: 1200, height: 270 } });
charFencePage.on("pageerror", (error) => pageErrors.push(`char-fence pageerror: ${error.message}`));
charFencePage.on("console", (message) => {
  if (message.type() === "error") {
    pageErrors.push(`char-fence console: ${message.text()}`);
  }
});
await charFencePage.goto(baseUrl, { waitUntil: "networkidle" });
await charFencePage.waitForSelector(".app-frame");
await charFencePage.waitForFunction(() => Boolean(window.__stateFormalDev?.ui));
await charFencePage.locator(".split-main").click();
await charFencePage.waitForFunction(
  () => window.__stateFormalDev.runtime.settings.errorMode === "high",
);
await charFencePage.getByRole("button", { name: /更多/ }).click();
await charFencePage.waitForSelector(".formal-menu");
await charFencePage.locator(".menu-item", { hasText: "按字符编辑" }).click();
await charFencePage.waitForFunction(
  () => window.__stateFormalDev.runtime.settings.editMode === "character",
);
await charFencePage.locator(".split-arrow").click();
await charFencePage.waitForSelector(".formal-menu");
await charFencePage.locator(".menu-item", { hasText: "Backspace：范围覆写" }).click();
await charFencePage.waitForFunction(
  () => window.__stateFormalDev.runtime.settings.backspaceSuite === "range-overwrite",
);
await charFencePage.locator(".editor-content").focus();
await charFencePage.keyboard.type("abcd");
await charFencePage.waitForFunction(() => window.__stateFormalDev.runtime.text === "abcd");
await charFencePage.waitForTimeout(60);
let charFenceRuntime = await readRuntime(charFencePage);
let charFenceView = await charFencePage.evaluate(() => ({
  fence: window.__stateFormalDev.runtime.activeFence?.lifecycle ?? null,
  fenceStart: window.__stateFormalDev.runtime.activeFence?.fenceStart ?? null,
  containers: window.__stateFormalDev.runtime.containers.map((entry) => entry.kind),
  overlays: document.querySelectorAll(".underlay-box.fence.open").length,
}));
assert(charFenceRuntime.mode === "T", "character-mode auto-fence stays out of E");
assert(charFenceRuntime.text === "abcd", "character-mode auto-fence keeps native text");
assert(charFenceView.fence === "open", "character-mode tail input opens an open fence");
assert(charFenceView.fenceStart === 0, "character-mode fence starts at the tail offset");
assert(
  JSON.stringify(charFenceView.containers) === JSON.stringify(["fence", "sentinel"]),
  "character-mode auto-fence uses fence + sentinel containers",
);
assert(charFenceView.overlays >= 1, "character-mode open fence is drawn");

await charFencePage.keyboard.press(" ");
await charFencePage.waitForFunction(
  () => window.__stateFormalDev.runtime.activeFence?.lifecycle === "window",
);
await charFencePage.keyboard.press("Backspace");
await charFencePage.waitForFunction(
  () => window.__stateFormalDev.runtime.getWindowInfo()?.overwriteStarted === true,
);
await charFencePage.waitForTimeout(40);
let charFenceWindow = await charFencePage.evaluate(() => ({
  info: window.__stateFormalDev.runtime.getWindowInfo(),
  cursor: window.__stateFormalDev.runtime.cursor,
}));
assert(
  JSON.stringify(charFenceWindow.info?.oldDraftRanges) === JSON.stringify([{ start: 0, end: 4 }]),
  "character-mode auto-fence window marks the old draft",
);
assert(charFenceWindow.cursor === 0, "character-mode old draft moves the caret to the start");
await charFencePage.keyboard.type("x");
await charFencePage.waitForFunction(() => window.__stateFormalDev.runtime.text === "xbcd");
await charFencePage.waitForTimeout(40);
await charFencePage.keyboard.type("y");
await charFencePage.waitForFunction(() => window.__stateFormalDev.runtime.text === "xycd");
await charFencePage.waitForTimeout(40);
charFenceRuntime = await readRuntime(charFencePage);
assert(charFenceRuntime.mode === "T", "character-mode auto-fence overwrite stays out of E");
assert(charFenceRuntime.text === "xycd", "character-mode auto-fence consumes old draft");

await charFencePage.keyboard.press("Enter");
await charFencePage.waitForFunction(
  () => window.__stateFormalDev.runtime.activeFence === null,
);
await charFencePage.waitForTimeout(40);
charFenceRuntime = await readRuntime(charFencePage);
assert(charFenceRuntime.text === "xy", "character-mode auto-fence finalize drops old draft");
assert(charFenceRuntime.commits === 0, "character-mode auto-fence finalize is not a commit");
await charFencePage.close();

// High-miss window in T: native input at the window tail enters E inside the
// window instead of opening a container outside it.
const tailPage = await browser.newPage({ viewport: { width: 1200, height: 270 } });
tailPage.on("pageerror", (error) => pageErrors.push(`tail pageerror: ${error.message}`));
tailPage.on("console", (message) => {
  if (message.type() === "error") {
    pageErrors.push(`tail console: ${message.text()}`);
  }
});
await tailPage.goto(baseUrl, { waitUntil: "networkidle" });
await tailPage.waitForSelector(".app-frame");
await tailPage.waitForFunction(() => Boolean(window.__stateFormalDev?.ui));
await tailPage.locator(".split-main").click();
await tailPage.waitForFunction(
  () => window.__stateFormalDev.runtime.settings.errorMode === "high",
);
await tailPage.locator(".editor-content").focus();
await tailPage.keyboard.type("abcd");
await tailPage.waitForFunction(() => window.__stateFormalDev.runtime.text === "abcd");
await tailPage.keyboard.press(" ");
await tailPage.waitForFunction(
  () => window.__stateFormalDev.runtime.activeFence?.lifecycle === "window",
);
await tailPage.keyboard.press("ArrowRight");
await tailPage.waitForFunction(
  () =>
    window.__stateFormalDev.runtime.mode === "T" &&
    window.__stateFormalDev.runtime.activeFence?.lifecycle === "window",
);
await tailPage.waitForTimeout(40);
let tailRuntime = await readRuntime(tailPage);
assert(tailRuntime.mode === "T", "right arrow at window end exits E to T");
assert(tailRuntime.cursor === 4, "T window cursor stays at the window end");
assert(tailRuntime.text === "abcd", "T window keeps the frame text");

await tailPage.keyboard.type("e");
await tailPage.waitForFunction(() => window.__stateFormalDev.runtime.text === "abcde");
await tailPage.waitForTimeout(60);
tailRuntime = await readRuntime(tailPage);
const tailView = await tailPage.evaluate(() => ({
  fence: window.__stateFormalDev.runtime.activeFence?.lifecycle ?? null,
  containers: window.__stateFormalDev.runtime.containers.map((entry) => entry.kind),
  tokens: [...document.querySelectorAll(".editor-content .tok")].map(
    (element) => element.textContent,
  ),
}));
assert(tailRuntime.mode === "E", "T window tail input enters E");
assert(tailView.fence === "window", "T window tail input stays inside the window");
assert(
  JSON.stringify(tailView.containers) === JSON.stringify(["fence", "sentinel"]),
  "T window tail input does not create an outside container",
);
assert(tailView.tokens.includes("abcde"), "T window tail input re-renders the fence token");
assert(tailRuntime.commits === 0, "T window tail input is not a commit");

await tailPage.keyboard.press("Enter");
await tailPage.waitForFunction(
  () => window.__stateFormalDev.runtime.activeFence === null,
);
await tailPage.waitForTimeout(40);
tailRuntime = await readRuntime(tailPage);
assert(tailRuntime.text === "abcde", "T window tail input survives finalize");
assert(tailRuntime.mode === "T", "T window tail finalize exits to T");
assert(tailRuntime.commits === 0, "T window tail finalize is not a commit");
await tailPage.close();

// Mouse drag selection, T selection replacement without a second fall_E, and
// clipboard copy/paste through the native paste path.
const mousePage = await browser.newPage({ viewport: { width: 1200, height: 270 } });
await mousePage.context().grantPermissions(["clipboard-read", "clipboard-write"]);
mousePage.on("pageerror", (error) => pageErrors.push(`mouse pageerror: ${error.message}`));
mousePage.on("console", (message) => {
  if (message.type() === "error") {
    pageErrors.push(`mouse console: ${message.text()}`);
  }
});
await mousePage.goto(baseUrl, { waitUntil: "networkidle" });
await mousePage.waitForSelector(".app-frame");
await mousePage.waitForFunction(() => Boolean(window.__stateFormalDev?.ui));
await mousePage.locator(".editor-content").focus();
await mousePage.keyboard.type("你好世界");
await mousePage.waitForFunction(() => window.__stateFormalDev.runtime.text === "你好世界");
await mousePage.keyboard.press("ArrowRight");
await mousePage.waitForFunction(
  () =>
    window.__stateFormalDev.runtime.mode === "T" &&
    window.__stateFormalDev.runtime.cursor === 4,
);
await mousePage.waitForTimeout(60);

const tokenBoxes = () =>
  mousePage.evaluate(() =>
    [...document.querySelectorAll(".editor-content .tok")].map((element) => {
      const box = element.getBoundingClientRect();
      return {
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        text: element.textContent,
      };
    }),
  );
const dragSelect = async (from, to) => {
  const boxes = await tokenBoxes();
  const start = boxes[from];
  const end = boxes[to];
  await mousePage.mouse.move(start.x + 2, start.y + start.height / 2);
  await mousePage.mouse.down();
  await mousePage.mouse.move(end.x + end.width - 2, end.y + end.height / 2, {
    steps: 5,
  });
  await mousePage.mouse.up();
  await mousePage.waitForTimeout(120);
};

await dragSelect(1, 2);
let mouseRuntime = await readRuntime(mousePage);
let mouseSelection = await mousePage.evaluate(() => window.getSelection()?.toString() ?? "");
assert(mouseSelection === "好世", "mouse drag selects two adjacent tokens");
assert(
  (await mousePage.evaluate(() => {
    const runtime = window.__stateFormalDev.runtime;
    return JSON.stringify(runtime.getSelectionRange());
  })) === JSON.stringify([1, 3]),
  "mouse drag selection reaches the kernel",
);

await mousePage.keyboard.type("X");
await mousePage.waitForFunction(() => window.__stateFormalDev.runtime.text === "你X界");
await mousePage.waitForTimeout(60);
mouseRuntime = await readRuntime(mousePage);
assert(mouseRuntime.mode === "E", "T selection replacement enters E");
assert(mouseRuntime.text === "你X界", "T selection replacement does not replace the next token");
const afterReplacement = await mousePage.evaluate(() => ({
  dom: document.querySelector(".editor-content")?.textContent,
  tokens: [...document.querySelectorAll(".editor-content .tok")].map(
    (element) => element.textContent,
  ),
}));
assert(afterReplacement.dom === "你X界", "selection replacement re-renders the DOM");
assert(
  afterReplacement.tokens.join("") === "你X界" &&
    afterReplacement.tokens.some((token) => token.includes("界")),
  "following token survives selection replacement",
);

const boxesForCopy = await tokenBoxes();
await dragSelect(0, boxesForCopy.length - 1);
const copiedSelection = await mousePage.evaluate(() => window.getSelection()?.toString() ?? "");
assert(copiedSelection === "你X界", "drag selects the whole current replacement text");
await mousePage.keyboard.press("Control+C");
await mousePage.waitForTimeout(80);
const clipboardText = await mousePage.evaluate(() => navigator.clipboard.readText());
assert(clipboardText === "你X界", "Ctrl+C copies the selected text");
await mousePage.keyboard.press("ArrowRight");
await mousePage.waitForFunction(
  () =>
    window.__stateFormalDev.runtime.cursor === 3 &&
    window.__stateFormalDev.runtime.selectionAnchor === null,
);
await mousePage.keyboard.press("Control+V");
await mousePage.waitForFunction(
  () => window.__stateFormalDev.runtime.text === "你X界你X界",
);
await mousePage.waitForTimeout(80);
mouseRuntime = await readRuntime(mousePage);
const afterPaste = await mousePage.evaluate(() => ({
  dom: document.querySelector(".editor-content")?.textContent,
  tokens: [...document.querySelectorAll(".editor-content .tok")].map(
    (element) => element.textContent,
  ),
}));
assert(mouseRuntime.mode === "E", "native paste enters/stays in E");
assert(afterPaste.dom === "你X界你X界", "Ctrl+V pastes through native adopt");
assert(afterPaste.tokens.join("") === "你X界你X界", "pasted text is rendered in the tokens");
await mousePage.close();

// Normal-mode E: underlines update live while the runtime keeps the focused
// token container frozen; trailing punctuation must be deleted before a token.
const underlinePage = await browser.newPage({ viewport: { width: 1200, height: 270 } });
underlinePage.on("pageerror", (error) => pageErrors.push(`underline pageerror: ${error.message}`));
underlinePage.on("console", (message) => {
  if (message.type() === "error") {
    pageErrors.push(`underline console: ${message.text()}`);
  }
});
await underlinePage.goto(baseUrl, { waitUntil: "networkidle" });
await underlinePage.waitForSelector(".app-frame");
await underlinePage.waitForFunction(() => Boolean(window.__stateFormalDev?.ui));
await underlinePage.locator(".editor-content").focus();
await underlinePage.keyboard.type("张三很饿");
await underlinePage.waitForFunction(() => window.__stateFormalDev.runtime.text === "张三很饿");
let underlineState = null;
for (let attempt = 0; attempt < 40; attempt += 1) {
  underlineState = await underlinePage.evaluate(() => ({
    tokens: [...document.querySelectorAll(".editor-content .tok")].map(
      (element) => element.textContent,
    ),
    protected: document.querySelectorAll(".editor-content .tok.protected").length,
    mode: window.__stateFormalDev.runtime.mode,
  }));
  if (underlineState.tokens.length >= 4 && underlineState.protected >= 4) {
    break;
  }
  await underlinePage.waitForTimeout(50);
}
assert(underlineState.mode === "E", "ordinary typing remains in E");
assert(
  underlineState.tokens.length >= 4 && underlineState.protected >= 4,
  `underlines update live while typing in E (got ${JSON.stringify(underlineState)})`,
);

await underlinePage.keyboard.type("，");
await underlinePage.waitForFunction(() => window.__stateFormalDev.runtime.text === "张三很饿，");
await underlinePage.waitForTimeout(80);
await underlinePage.keyboard.press("ArrowRight");
await underlinePage.waitForFunction(
  () =>
    window.__stateFormalDev.runtime.mode === "T" &&
    window.__stateFormalDev.runtime.cursor === 5,
);
await underlinePage.waitForTimeout(60);
await underlinePage.keyboard.press("Backspace");
await underlinePage.waitForFunction(() => window.__stateFormalDev.runtime.text === "张三很饿");
await underlinePage.waitForTimeout(60);
let underlineRuntime = await readRuntime(underlinePage);
assert(underlineRuntime.text === "张三很饿", "trailing punctuation is deleted before the token");
assert(underlineRuntime.cursor === 4, "trailing punctuation deletion keeps the caret after the token");
await underlinePage.close();

// High-miss window release: the window becomes a multi-element group, not one
// continuous token; T Backspace deletes token units, and trailing punctuation
// is deleted before the previous token.
const groupPage = await browser.newPage({ viewport: { width: 1200, height: 270 } });
groupPage.on("pageerror", (error) => pageErrors.push(`group pageerror: ${error.message}`));
groupPage.on("console", (message) => {
  if (message.type() === "error") {
    pageErrors.push(`group console: ${message.text()}`);
  }
});
await groupPage.goto(baseUrl, { waitUntil: "networkidle" });
await groupPage.waitForSelector(".app-frame");
await groupPage.waitForFunction(() => Boolean(window.__stateFormalDev?.ui));
await groupPage.locator(".split-main").click();
await groupPage.waitForFunction(
  () => window.__stateFormalDev.runtime.settings.errorMode === "high",
);
await groupPage.locator(".editor-content").focus();
await groupPage.keyboard.type("甲乙，丙丁");
await groupPage.waitForFunction(() => window.__stateFormalDev.runtime.text === "甲乙，丙丁");
await groupPage.keyboard.press(" ");
await groupPage.waitForFunction(
  () => window.__stateFormalDev.runtime.activeFence?.lifecycle === "window",
);
await groupPage.keyboard.press("Enter");
await groupPage.waitForFunction(
  () => window.__stateFormalDev.runtime.activeFence === null,
);
await groupPage.waitForTimeout(100);
const groupView = await groupPage.evaluate(() => {
  const runtime = window.__stateFormalDev.runtime;
  const group = runtime.containers[0];
  return {
    kinds: runtime.containers.map((entry) => entry.kind),
    groupKind: group?.kind,
    elements: group?.elements.map((element) => ({
      kind: element.kind,
      text: runtime.text.slice(element.start, element.end),
    })),
    tokens: [...document.querySelectorAll(".editor-content .tok")].map(
      (element) => element.textContent,
    ),
    mode: runtime.mode,
    cursor: runtime.cursor,
  };
});
assert(groupView.groupKind === "window-group", "finalized window keeps its group identity");
assert(
  JSON.stringify(groupView.kinds) === JSON.stringify(["window-group", "sentinel"]),
  "finalized window is not flattened into top-level tokens",
);
assert(
  groupView.elements.filter((entry) => entry.kind === "token").length >= 2,
  `finalized window has multiple token elements (got ${JSON.stringify(groupView.elements)})`,
);
assert(
  groupView.elements.some((entry) => entry.kind === "gap"),
  "finalized window keeps its punctuation gap element",
);
assert(groupView.tokens.length >= 2, "released text renders multiple underlines");
assert(groupView.mode === "T" && groupView.cursor === 5, "finalized window returns to T at the end");

await groupPage.keyboard.press("Backspace");
await groupPage.waitForFunction(() => window.__stateFormalDev.runtime.text === "甲乙，");
await groupPage.waitForTimeout(60);
let groupRuntime = await readRuntime(groupPage);
assert(groupRuntime.text === "甲乙，", "T Backspace after release deletes the last token unit");
assert(groupRuntime.cursor === 3, "token-unit deletion leaves the caret before the trailing gap");

await groupPage.keyboard.press("Backspace");
await groupPage.waitForFunction(() => window.__stateFormalDev.runtime.text === "甲乙");
await groupPage.waitForTimeout(60);
groupRuntime = await readRuntime(groupPage);
assert(groupRuntime.text === "甲乙", "T Backspace deletes trailing punctuation before the token");
assert(groupRuntime.cursor === 2, "trailing punctuation deletion leaves the caret after the token");
await groupPage.close();

await browser.close();
if (pageErrors.length > 0) {
  throw new Error(`browser errors:\n${pageErrors.join("\n")}`);
}
console.log("state formal UI smoke passed");
