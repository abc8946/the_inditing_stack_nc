import { chromium } from "playwright-core";

/** High-miss window normal-end auto replacement + right-click bubble undo. */
const base = process.env.V12_UI_URL ?? "http://127.0.0.1:5173";
const browser = await chromium.launch({ channel: "msedge", headless: true });
const errors = [];
async function open() {
  const page = await browser.newPage({ viewport: { width: 1680, height: 420 } });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${base}/formal.html?ui=v12&layout=advanced`, { waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const client = window.__stateFormalDev.client;
    client.send({
      type: "set-config",
      config: { replacements: ["_账号", "_截止"], aliases: { _他: ["他", "她", "它"] } },
    });
    client.send({
      type: "set-bubble-layout",
      layout: { "normal:截止": { row: 2, x: 20 }, "alias:他": { row: 0, x: 10 } },
    });
    client.send({ type: "set-error-mode", mode: "high" });
  });
  await page.waitForTimeout(350);
  await page.locator(".editor-content").click();
  return page;
}
const card = (page) => page.evaluate(() => window.__stateFormalDev.getStateCard());
const wait = (ms = 350) => new Promise((resolve) => setTimeout(resolve, ms));
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
try {
  const page = await open();
  await page.keyboard.type("x帐号截至", { delay: 20 });
  await wait(450);
  assert((await card(page)).text === "x帐号截至", "setup text mismatch");
  await page.keyboard.press("Space");
  await wait(250);
  assert((await card(page)).activeFence?.lifecycle === "window", "first Space should open window");
  await page.keyboard.press("Space");
  await wait(400);
  let c = await card(page);
  assert(c.text === "x帐号截止", `Space window normal end should auto replace row-3 target: ${c.text}`);
  assert(c.activeFence === null, "window should be closed after auto replace");
  // Right-click any bubble undoes the last auto replacement (A: latest step).
  await page.locator('.v12-bubble[data-bubble="alias:他"]').click({ button: "right" });
  await wait(400);
  c = await card(page);
  assert(c.text === "x帐号截至", `right-click bubble should undo auto replacement: ${c.text}`);
  // After an unrelated edit, right-click undo must not roll it back.
  await page.locator(".editor-content").click();
  await page.keyboard.type("啊", { delay: 20 });
  await wait(350);
  const before = (await card(page)).text;
  await page.locator('.v12-bubble[data-bubble="normal:截止"]').click({ button: "right" });
  await wait(350);
  assert((await card(page)).text === before, "right-click must not undo unrelated later edits (A)");
  await page.close();

  const off = await open();
  await off.evaluate(() => {
    window.__stateFormalDev.client.send({ type: "set-high-miss-auto-replace-enabled", enabled: false });
  });
  await wait(200);
  await off.keyboard.type("x帐号截至", { delay: 20 });
  await wait(450);
  await off.keyboard.press("Space");
  await wait(250);
  await off.keyboard.press("Space");
  await wait(350);
  assert((await card(off)).text === "x帐号截至", "disabled auto replacement switch must not replace text");
  await off.close();
  assert(errors.length === 0, `page errors: ${errors.join(" | ")}`);
  console.log("V12 high-miss auto replacement E2E passed (Space only, row-3 target, right-click undo, A history, switch off)");
} finally {
  await browser.close();
}
