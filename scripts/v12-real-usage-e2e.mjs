import { chromium } from "playwright-core";

/**
 * V12 realistic user-workflow scenarios. Run `pnpm dev`, then `pnpm usage:v12`.
 * These intentionally follow an author's workflow (anchors, aliases, Tab-only
 * replacement, punctuation, undo/redo and bubble placement) rather than poking
 * internal commands one by one.
 */
const base = process.env.V12_UI_URL ?? "http://127.0.0.1:5173";
const browser = await chromium.launch({ channel: "msedge", headless: true });
const errors = [];
let current = "";
const completed = [];
function assert(condition, message) {
  if (!condition) {
    throw new Error(`${current}: ${message}`);
  }
}
const wait = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));
const card = (page) => page.evaluate(() => window.__stateFormalDev.getStateCard());
async function open(width = 1440) {
  const page = await browser.newPage({ viewport: { width, height: 360 } });
  page.on("pageerror", (error) => errors.push(`${current} pageerror: ${error.message}`));
  await page.goto(`${base}/formal.html?ui=v12&layout=advanced`, { waitUntil: "networkidle" });
  await page.locator(".editor-content").click();
  return page;
}
async function setConfig(page, config) {
  await page.evaluate((nextConfig) => {
    window.__stateFormalDev.client.send({ type: "set-config", config: nextConfig });
  }, config);
  await wait(250);
}
async function typeText(page, text) {
  await page.keyboard.type(text, { delay: 15 });
  await wait(400);
}
async function pasteText(page, text) {
  await page.evaluate((clipboardText) => {
    const content = document.querySelector(".editor-content");
    const data = new DataTransfer();
    data.setData("text/plain", clipboardText);
    content.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, text);
  await wait(500);
}
async function pointForText(page, needle, occurrence = 0) {
  const point = await page.evaluate(
    ({ needle, occurrence }) => {
      const content = document.querySelector(".editor-content");
      if (!content) return null;
      const full = content.textContent ?? "";
      let index = -1;
      let from = 0;
      for (let i = 0; i <= occurrence; i += 1) {
        index = full.indexOf(needle, from);
        if (index < 0) return null;
        from = index + 1;
      }
      const start = index;
      const end = index + needle.length;
      const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
      let pos = 0;
      let startNode = null;
      let startOffset = 0;
      let endNode = null;
      let endOffset = 0;
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const len = node.data.length;
        if (startNode === null && start >= pos && start <= pos + len) {
          startNode = node;
          startOffset = Math.max(0, start - pos);
        }
        if (startNode !== null && end >= pos && end <= pos + len) {
          endNode = node;
          endOffset = Math.max(0, end - pos);
          break;
        }
        pos += len;
      }
      if (!startNode || !endNode) return null;
      const range = document.createRange();
      range.setStart(startNode, startOffset);
      range.setEnd(endNode, endOffset);
      const rect = range.getBoundingClientRect();
      if (!rect || rect.width === 0) return null;
      return {
        x: rect.left + Math.min(rect.width / 2, 10),
        y: rect.top + rect.height / 2,
      };
    },
    { needle, occurrence },
  );
  assert(point, `could not locate text ${JSON.stringify(needle)} for right click`);
  return point;
}
async function rightClickText(page, needle, occurrence = 0) {
  const point = await pointForText(page, needle, occurrence);
  await page.mouse.click(point.x, point.y, { button: "right" });
  await wait(220);
}
async function chooseMenu(page, label) {
  const item = page.locator(".v12-context-item", { hasText: label }).first();
  assert((await item.count()) > 0, `context menu item ${label} missing`);
  await item.click();
  await wait(400);
}
async function run(name, fn) {
  current = name;
  const page = await open();
  try {
    await fn(page);
    completed.push(name);
  } finally {
    await page.close();
  }
}

try {
  await run("proofreading-an-article-with-anchors", async (page) => {
    await setConfig(page, {
      replacements: ["_账号", "_截止", "_其他"],
      aliases: { _他: ["他", "她", "它"] },
    });
    const draft = "请检查您的帐号信息，截至日期前完成校对，其她问题请告诉他。";
    await typeText(page, draft);
    let c = await card(page);
    assert(c.text === draft, `typing the proofreading draft failed: ${c.text}`);
    assert(c.matches.length === 4, `expected three anchor groups plus one alias, got ${c.matches.length}`);
    assert((await page.locator(".underlay-box.hit.anchor").count()) >= 3, "homophone anchor highlights missing");
    const candidateWords = (await page.locator(".cand .word").allInnerTexts()).map((text) => text.trim());
    assert(JSON.stringify(candidateWords) === JSON.stringify(["她", "它"]), `only alias candidates should show: ${JSON.stringify(candidateWords)}`);

    await rightClickText(page, "帐号");
    assert((await page.locator(".v12-context-title").innerText()).includes("锚点替换"), "proofreading menu should be an anchor menu");
    await chooseMenu(page, "账号");
    c = await card(page);
    assert(c.text === draft.replace("帐号", "账号"), `right-click proofreading fix failed: ${c.text}`);

    await page.keyboard.press("Control+z");
    await wait(350);
    assert((await card(page)).text === draft, "undo should restore the author draft");
    await page.keyboard.press("Control+y");
    await wait(350);
    assert((await card(page)).text === draft.replace("帐号", "账号"), "redo should reapply the proofreading fix");

    await rightClickText(page, "截至");
    await chooseMenu(page, "截止");
    await rightClickText(page, "其她");
    await chooseMenu(page, "其他");
    c = await card(page);
    const expected = "请检查您的账号信息，截止日期前完成校对，其他问题请告诉他。";
    assert(c.text === expected, `final proofread text mismatch: ${c.text}`);
    assert((await page.locator(".cand .word").allInnerTexts()).map((t) => t.trim()).includes("她"), "alias candidates should still be available after anchor fixes");
  });

  await run("author-uses-only-tab-to-change-a-pronoun", async (page) => {
    await setConfig(page, {
      replacements: ["_其他"],
      aliases: { _他: ["他", "她", "它"] },
    });
    const draft = "其他人都说他很认真。";
    await typeText(page, draft);
    let c = await card(page);
    assert(c.text === draft, "story draft setup failed");
    // No F4/F7: editor -> edit-mode group -> error-mode group -> replace entry.
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await wait(250);
    let active = await page.evaluate(() => ({
      action: document.activeElement?.getAttribute("data-action"),
      cls: document.activeElement?.className,
      text: document.activeElement?.textContent?.trim(),
    }));
    assert(active.action === "choose-candidate", `Tab+Enter should enter the alias candidate panel: ${JSON.stringify(active)}`);
    await page.keyboard.press("Enter");
    await wait(400);
    c = await card(page);
    assert(c.text === "其他人都说她很认真。", `alias candidate Enter should change 他 to 她, got ${c.text}`);
    await page.keyboard.press("Control+z");
    await wait(350);
    assert((await card(page)).text === draft, "undo after keyboard-only pronoun change failed");
  });

  await run("paste-a-multiline-article-and-fix-anchors-in-place", async (page) => {
    await setConfig(page, {
      replacements: ["_账号", "_截止", "_其他"],
      aliases: {},
    });
    const article = "【第一段】帐号安全很重要。\n截至今天，其她事项另行通知。\n——完——";
    const flattened = article.replace(/\n/g, " ");
    await pasteText(page, article);
    let c = await card(page);
    assert(c.text === flattened, `multiline paste should flatten line breaks to spaces: ${JSON.stringify(c.text)}`);
    assert((await page.locator(".cand .cand").count()) === 0, "anchor-only article must not show candidate cards");
    await rightClickText(page, "截至");
    await chooseMenu(page, "截止");
    await rightClickText(page, "其她");
    await chooseMenu(page, "其他");
    c = await card(page);
    assert(c.text === flattened.replace("截至", "截止").replace("其她", "其他"), `multiline replacements damaged surrounding text: ${JSON.stringify(c.text)}`);
    assert((await page.locator(".cand-empty").count()) === 1, "anchor-only article should show the empty alias placeholder");
  });

  await run("author-places-alias-bubbles-beside-anchors", async (page) => {
    await setConfig(page, {
      replacements: ["_账号", "_截止"],
      aliases: { _的: ["的", "地", "得"], _其他: ["其他", "其它"] },
    });
    await page.evaluate(() => {
      window.__stateFormalDev.client.send({
        type: "set-bubble-layout",
        layout: {
          "alias:的": { row: 0, x: 0 },
          "alias:其他": { row: 0, x: 50 },
        },
      });
    });
    await wait(250);
    const draft = "其它账号的截止日期已经确认。";
    await typeText(page, draft);
    const bubbles = () => page.locator(".v12-bubble.is-alias").allInnerTexts();
    assert(JSON.stringify(await bubbles()) === JSON.stringify(["的", "其他"]), `bubble tray setup failed: ${JSON.stringify(await bubbles())}`);
    await page.locator('.v12-bubble.is-alias[data-alias="qi,ta"]').click();
    await wait(350);
    assert((await bubbles())[1] === "其它", "clicking alias bubble should cycle default 其他 → 其它");
    await page.locator('.v12-bubble.is-alias[data-alias="de"]').click();
    await wait(350);
    assert((await bubbles())[0] === "地", "clicking alias bubble should cycle default 的 → 地");
    assert((await card(page)).text === draft, "cycling alias defaults must not rewrite the draft");
    assert((await page.locator(".underlay-box.hit.anchor").count()) >= 2, "anchors should remain highlighted beside bubbles");
  });

  await run("ordinary-typing-is-not-interrupted-by-proofreading-anchors", async (page) => {
    await setConfig(page, {
      replacements: ["_账号", "_截止"],
      aliases: {},
    });
    await typeText(page, "Hello world 2026。");
    const before = await card(page);
    assert(before.matches.length === 0, "unrelated text should not match anchors");
    await page.keyboard.press("Shift+ArrowLeft");
    await wait(150);
    await page.keyboard.press("Shift+ArrowLeft");
    await wait(150);
    await page.keyboard.press("Backspace");
    await wait(300);
    const c = await card(page);
    assert(c.text === "Hello world 202", `ordinary selection deletion failed: ${JSON.stringify(c.text)}`);
    assert((await page.locator(".cand-empty").count()) === 1, "no-match text should not invent candidate rows");
    assert((await page.locator(".underlay-box.hit.anchor").count()) === 0, "no-match text should not invent anchor highlights");
  });

  await run("author-keeps-the-rare-character-from-a-compound-word", async (page) => {
    await setConfig(page, { replacements: [], aliases: {} });
    await page.keyboard.insertText("魍魉");
    await wait(350);
    let c = await card(page);
    assert(c.text === "魍魉" && c.cursor === 2, `compound-word setup failed: ${JSON.stringify(c.text)}`);
    await page.keyboard.press("Alt+Backspace");
    await wait(350);
    c = await card(page);
    assert(c.text === "魉", `Alt+Backspace should remove 魍 and keep 魉: ${JSON.stringify(c.text)}`);
    assert(c.cursor === 1, `caret should remain after 魉: ${c.cursor}`);
    await page.keyboard.press("Control+z");
    await wait(300);
    assert((await card(page)).text === "魍魉", "undo should restore the compound word after Alt+Backspace");
    // With only one grapheme left there is no character to the left of it: no-op.
    await page.keyboard.press("Control+y");
    await wait(250);
    await page.keyboard.press("Alt+Backspace");
    await wait(250);
    assert((await card(page)).text === "魉", "Alt+Backspace at the start of a single remaining char must be a safe no-op");
  });

  assert(errors.length === 0, `page errors: ${errors.join(" | ")}`);
  console.log(`V12 realistic-usage E2E passed (${completed.length} workflows)`);
  for (const name of completed) console.log(`  ✓ ${name}`);
} finally {
  await browser.close();
}
