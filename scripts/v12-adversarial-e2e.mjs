import { chromium } from "playwright-core";

/**
 * V12 adversarial checks: keyboard-only states that could leak native browser
 * behavior, replace tokens unexpectedly, or lose undo across visible modes.
 * Run `pnpm dev`, then `pnpm adversarial:v12`.
 */
const base = process.env.V12_UI_URL ?? "http://127.0.0.1:5173";
const browser = await chromium.launch({ channel: "msedge", headless: true });
const errors = [];
let current = "";
function assert(condition, message) {
  if (!condition) throw new Error(`${current}: ${message}`);
}
const wait = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));
const card = (page) => page.evaluate(() => window.__stateFormalDev.getStateCard());
async function open() {
  const page = await browser.newPage({ viewport: { width: 1680, height: 360 } });
  page.on("pageerror", (error) => errors.push(`${current} pageerror: ${error.message}`));
  await page.goto(`${base}/formal.html?ui=v12`, { waitUntil: "networkidle" });
  await page.locator(".editor-content").click();
  return page;
}
async function typeText(page, text) {
  await page.keyboard.type(text, { delay: 20 });
  await wait(350);
}

try {
  current = "boundary-grab-no-native-selection";
  {
    const page = await open();
    await typeText(page, "你好");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await wait(250);
    let c = await card(page);
    assert(c.cursor === 0, "setup cursor should be 0");
    await page.keyboard.press("Control+Shift+ArrowLeft");
    await wait(300);
    c = await card(page);
    assert(c.text === "你好", "boundary grab must not edit text");
    assert(c.cursor === 0 && c.selectionAnchor === null, `boundary grab leaked a native selection: ${JSON.stringify(c.selectionRange)}`);
    await page.close();
  }

  current = "token-mode-insert-not-replace";
  {
    const page = await open();
    await typeText(page, "你好");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await wait(200);
    await page.keyboard.press("F2");
    await wait(250);
    await page.keyboard.type("x", { delay: 20 });
    await wait(400);
    let c = await card(page);
    assert(c.editMode === "token", "should be Token mode");
    assert(c.text === "x你好", `Token mode entry should insert x, got ${JSON.stringify(c.text)}`);
    assert(c.mode === "E", "Token mode typing should enter E");
    await page.keyboard.press("Control+z");
    await wait(350);
    c = await card(page);
    assert(c.text === "你好", "Ctrl+Z should undo the token-mode insertion");
    await page.close();
  }

  current = "undo-survives-visible-mode-switches";
  {
    const page = await open();
    await typeText(page, "甲");
    let c = await card(page);
    assert(c.text === "甲", "setup text failed");
    await page.keyboard.press("F2");
    await wait(220);
    await page.keyboard.press("F3");
    await wait(320);
    await page.keyboard.press("F3");
    await wait(320);
    c = await card(page);
    assert(c.editMode === "token" && c.errorMode === "normal", "mode switches should be visible");
    await page.keyboard.press("Control+z");
    await wait(350);
    c = await card(page);
    assert(c.text === "", `undo after mode switches should remove 甲, got ${JSON.stringify(c.text)}`);
    await page.close();
  }

  current = "normal-mode-ctrl-backspace-is-not-window-overwrite";
  {
    const page = await open();
    await typeText(page, "abcd");
    await page.keyboard.press("Control+Backspace");
    await wait(350);
    const c = await card(page);
    assert(c.errorMode === "normal" && c.activeFence === null && c.window === null, "normal mode must not open a window or old-draft range");
    await page.close();
  }

  current = "open-fence-ctrl-backspace-is-not-window-overwrite";
  {
    const page = await open();
    await page.keyboard.press("F3");
    await wait(200);
    await typeText(page, "abcd");
    let c = await card(page);
    assert(c.activeFence?.lifecycle === "open" && c.window === null, "setup should be an open fence");
    await page.keyboard.press("Control+Backspace");
    await wait(350);
    c = await card(page);
    assert(c.window === null, "open fence must not gain old-draft window state");
    assert(c.activeFence?.lifecycle !== "window", "open fence must not implicitly become a window");
    await page.close();
  }

  current = "escape-closes-help-without-editing";
  {
    const page = await open();
    await typeText(page, "甲");
    await page.locator('[data-action="help"]').first().click();
    await wait(200);
    assert(await page.locator(".modal").count(), "help modal should open");
    await page.keyboard.press("Escape");
    await wait(250);
    assert((await page.locator(".modal").count()) === 0, "Esc should close help modal");
    const c = await card(page);
    assert(c.text === "甲", "help/Esc must not edit the frame");
    await page.close();
  }

  assert(errors.length === 0, `page errors: ${errors.join(" | ")}`);
  console.log("V12 adversarial E2E passed (6 families)");
} finally {
  await browser.close();
}
