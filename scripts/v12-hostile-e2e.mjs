import { chromium } from "playwright-core";

/**
 * V12 hostile-input / misuse scenarios. Run `pnpm dev`, then `pnpm hostile:v12`.
 * Every case records an explicit reasonable expectation; the script prints a
 * verdict per case instead of stopping at the first failure so hostile-input
 * behavior can be evaluated as a set.
 */
const base = process.env.V12_UI_URL ?? "http://127.0.0.1:5173";
const browser = await chromium.launch({ channel: "msedge", headless: true });
const pageErrors = [];
let current = "";
const verdicts = [];
let currentDetail = null;
const wait = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));
function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}
const card = (page) => page.evaluate(() => window.__stateFormalDev.getStateCard());
async function open(width = 1440) {
  const page = await browser.newPage({ viewport: { width, height: 360 } });
  page.on("pageerror", (error) => pageErrors.push(`${current}: ${error.message}`));
  await page.goto(`${base}/formal.html?ui=v12&layout=advanced`, { waitUntil: "networkidle" });
  await page.locator(".editor-content").click();
  return page;
}
async function setConfig(page, config) {
  // These hostile cases were written around always-active legacy-style
  // canonical entries; under bubble v2 bare means explicit, so declare them
  // implicit for cases that expect matching without a placed bubble.
  const normalized =
    config && typeof config === "object" && Array.isArray(config.replacements)
      ? {
          ...config,
          replacements: config.replacements.map((word) =>
            typeof word === "string" && !word.startsWith("#") && !word.startsWith("_")
              ? `_${word}`
              : word,
          ),
          ...(config.aliases && typeof config.aliases === "object"
            ? {
                aliases: Object.fromEntries(
                  Object.entries(config.aliases).map(([name, targets]) => [
                    name.startsWith("#") || name.startsWith("_") ? name : `_${name}`,
                    targets,
                  ]),
                ),
              }
            : {}),
        }
      : config;
  await page.evaluate((nextConfig) => {
    window.__stateFormalDev.client.send({ type: "set-config", config: nextConfig });
  }, normalized);
  await wait(260);
}
async function typeText(page, text) {
  await page.keyboard.type(text, { delay: 15 });
  await wait(350);
}
async function insertText(page, text, settle = 500) {
  await page.keyboard.insertText(text);
  await wait(settle);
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
  assert(point, `could not locate ${JSON.stringify(needle)}`);
  return point;
}
async function rightClickText(page, needle, occurrence = 0) {
  const point = await pointForText(page, needle, occurrence);
  await page.mouse.click(point.x, point.y, { button: "right" });
  await wait(200);
}
async function menuOpen(page) {
  return page.evaluate(() => {
    const menu = document.querySelector(".v12-context-menu");
    return Boolean(menu && !menu.hidden);
  });
}
async function run(name, expectation, fn) {
  current = name;
  currentDetail = null;
  const page = await open();
  const beforeErrors = pageErrors.length;
  try {
    await fn(page);
    const newErrors = pageErrors.slice(beforeErrors);
    assert(newErrors.length === 0, `page errors: ${newErrors.join(" | ")}`);
    verdicts.push({ name, status: "PASS", note: expectation, detail: currentDetail });
  } catch (error) {
    verdicts.push({
      name,
      status: "FAIL",
      note: expectation,
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    await page.close();
  }
}

try {
  await run(
    "html-payloads-are-literal-text-everywhere",
    "malicious HTML in config/text never executes; menus/bubbles/candidates/editor render it as text",
    async (page) => {
      const payload = '张三<img src=x onerror="window.__pwned=1">';
      await setConfig(page, {
        replacements: [payload],
        aliases: {
          其他: ['<img src=x onerror="window.__pwned=3">', "其他"],
        },
      });
      await page.evaluate(() => {
        window.__stateFormalDev.client.send({
          type: "set-bubble-layout",
          layout: { "alias:其他": { row: 0, x: 0 } },
        });
      });
      await wait(250);
      await typeText(page, "张三其他");
      let c = await card(page);
      assert(c.text === "张三其他", `setup text mismatch: ${c.text}`);
      assert((await page.locator(".underlay-box.hit.anchor").count()) >= 1, "payload anchor should still highlight");
      assert((await page.locator(".v12-bubble.is-alias").innerText()).includes("<img"), "HTML alias default should be visible as literal text in bubble");
      assert((await page.locator(".cand").first().innerText()).includes("<img"), "HTML alias candidate should be visible as literal text");
      await rightClickText(page, "张三");
      assert((await page.locator(".v12-context-menu").innerText()).includes("<img"), "HTML anchor payload should be visible as literal text in menu");
      await page.locator(".v12-context-item").first().click();
      await wait(350);
      c = await card(page);
      assert(c.text.includes('<img src=x onerror="window.__pwned=1">'), `replacement should insert literal payload: ${c.text}`);
      const dom = await page.evaluate(() => ({
        pwned: window.__pwned ?? null,
        imgs: document.querySelectorAll(".v12-root img, .v12-root svg, .v12-root script").length,
        menuOpen: document.querySelector(".v12-context-menu")?.innerHTML ?? "",
      }));
      assert(dom.pwned === null, `malicious payload executed: ${dom.pwned}`);
      assert(dom.imgs === 0, `payload created injected elements: ${dom.imgs}`);
      assert(!dom.menuOpen.includes("<img"), "menu should be cleared after choosing");
    },
  );

  await run(
    "invalid-config-is-rejected-without-losing-the-working-config",
    "malformed/unsafe config sends surface an error and never partially replace text/matches",
    async (page) => {
      await setConfig(page, { replacements: ["张三"], aliases: {} });
      await typeText(page, "张三");
      const baseline = await card(page);
      const baselineItemCount = await page.evaluate(
        () => window.__stateFormalDev.runtime.config.items.length,
      );
      const invalids = [
        { label: "non-Han replacement", config: { replacements: ["abc"], aliases: {} } },
        { label: "replacements not an array", config: { replacements: "张三", aliases: {} } },
        { label: "duplicate derived pinyin", config: { replacements: ["张三"], aliases: { 张叁: ["张叁"] } } },
        { label: "empty alias targets", config: { replacements: ["张三"], aliases: { 他: [] } } },
      ];
      for (const invalid of invalids) {
        const errorBefore = await page.evaluate(() => window.__stateFormalDev.lastError);
        await page.evaluate((nextConfig) => {
          window.__stateFormalDev.client.send({ type: "set-config", config: nextConfig });
        }, invalid.config);
        await wait(120);
        const state = await page.evaluate(() => ({
          error: window.__stateFormalDev.lastError,
          text: window.__stateFormalDev.runtime.text,
          itemCount: window.__stateFormalDev.runtime.config.items.length,
        }));
        assert(state.error && state.error !== errorBefore, `${invalid.label}: no new error was surfaced`);
        assert(state.text === baseline.text, `${invalid.label}: text was changed`);
        assert(state.itemCount === baselineItemCount, `${invalid.label}: config was partially replaced (${state.itemCount} vs ${baselineItemCount})`);
        assert((await card(page)).matches.length === baseline.matches.length, `${invalid.label}: matches changed`);
      }
      // Still usable afterwards.
      await page.locator(".editor-content").click();
      await page.keyboard.press("Control+z");
      await wait(300);
      assert((await card(page)).text === "张", "first undo should remove the last typed char after rejected configs");
      await page.keyboard.press("Control+z");
      await wait(300);
      assert((await card(page)).text === "", "second undo should clear the remaining typed char after rejected configs");
      await typeText(page, "张三");
      assert((await card(page)).text === "张三", "editor should still accept typing after rejected configs");
      assert((await page.locator(".underlay-box.hit.anchor").count()) >= 1, "working anchor config should still highlight");
    },
  );

  await run(
    "right-click-never-opens-on-unmatched-text-or-no-op-anchor",
    "context menu is offered only when a matched group has a different anchor target",
    async (page) => {
      await setConfig(page, { replacements: ["张三"], aliases: {} });
      await typeText(page, "张三你好");
      await rightClickText(page, "你好");
      assert(!(await menuOpen(page)), "right-click on unmatched text should keep the menu closed");
      await rightClickText(page, "张三");
      assert(!(await menuOpen(page)), "self-only anchor has no replacement action and should not open a menu");
      assert((await card(page)).text === "张三你好", "right-click no-op must not edit text");
    },
  );

  await run(
    "longest-anchor-wins-without-overlapping-matches",
    "overlapping anchor prefixes never create duplicate hits or an ambiguous replacement",
    async (page) => {
      await setConfig(page, { replacements: ["张", "张三", "三"], aliases: {} });
      await typeText(page, "张叁");
      const c = await card(page);
      assert(c.matches.length === 1 && c.matches[0].text === "张叁", `longest match must win once: ${JSON.stringify(c.matches.map((m) => m.text))}`);
      assert((await page.locator(".underlay-box.hit.anchor").count()) === 1, "overlapping anchors should paint one highlight");
      await rightClickText(page, "张叁");
      assert(await menuOpen(page), "longest anchor group should still expose its right-click replacement");
      assert((await page.locator(".v12-context-menu").innerText()).includes("张三"), "right-click should offer the longest anchor target");
    },
  );

  await run(
    "self-only-alias-and-empty-config-are-safe-no-ops",
    "empty candidate lists and self-only aliases never delete text or crash keyboard panel flow",
    async (page) => {
      await setConfig(page, { replacements: [], aliases: { 他: ["他"] } });
      await typeText(page, "他");
      assert((await page.locator(".cand-empty").count()) === 1, "self-only alias should show empty candidate placeholder");
      await rightClickText(page, "他");
      assert(!(await menuOpen(page)), "self-only alias has no alternative for right-click");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await wait(200);
      let active = await page.evaluate(() => document.activeElement?.className ?? "");
      assert(active.includes("cand-pane"), `empty candidate panel should receive focus: ${active}`);
      await page.keyboard.press("Backspace");
      await wait(200);
      assert((await card(page)).text === "他", "Backspace in empty candidate panel must not delete editor text");
      await page.keyboard.press("Escape");
      await wait(200);
      active = await page.evaluate(() => document.activeElement?.className ?? "");
      assert(active.includes("editor-content"), `Esc should return to editor: ${active}`);
      assert((await card(page)).text === "他", "text must remain unchanged through the empty panel flow");
    },
  );

  await run(
    "replacement-panel-focus-scope-resists-programmatic-focus-escape",
    "while panel is open, Tab/Shift+Tab are contained; Backspace dismissal and Esc restore editor focus without editing text",
    async (page) => {
      await setConfig(page, { replacements: [], aliases: { 他: ["他", "她", "它"] } });
      await typeText(page, "他");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await wait(200);
      // Hostile page script tries to yank focus out of the panel.
      await page.evaluate(() => document.querySelector(".editor-content")?.focus());
      await page.keyboard.press("Tab");
      await wait(150);
      let active = await page.evaluate(() => ({
        action: document.activeElement?.getAttribute("data-action"),
        cls: document.activeElement?.className ?? "",
      }));
      assert(active.action === "choose-candidate" && active.cls.includes("cand"), `Tab must pull focus back into the panel: ${JSON.stringify(active)}`);
      await page.keyboard.press("Shift+Tab");
      await wait(150);
      active = await page.evaluate(() => ({
        action: document.activeElement?.getAttribute("data-action"),
        cls: document.activeElement?.className ?? "",
      }));
      assert(active.action === "choose-candidate", `Shift+Tab must stay inside the panel: ${JSON.stringify(active)}`);
      // Dismiss the focused row twice; neither Backspace may delete editor text.
      await page.keyboard.press("Backspace");
      await wait(250);
      await page.keyboard.press("Backspace");
      await wait(250);
      assert((await card(page)).text === "他", "Backspace inside panel must never delete editor text");
      assert((await card(page)).text === "他", "text must still be intact after repeated panel Backspace");
      await page.keyboard.press("Escape");
      await wait(200);
      active = await page.evaluate(() => document.activeElement?.className ?? "");
      assert(active.includes("editor-content"), "Esc must restore focus to editor after hostile pointer/focus");
    },
  );

  await run(
    "undo-while-anchor-menu-is-open-must-not-leave-a-live-stale-menu",
    "view changes invalidate an open context menu; stale match ids cannot corrupt the now-shorter text",
    async (page) => {
      await setConfig(page, { replacements: ["张三"], aliases: {} });
      await typeText(page, "张叁");
      await rightClickText(page, "张叁");
      assert(await menuOpen(page), "anchor menu should open before undo");
      await page.keyboard.press("Control+z");
      await wait(300);
      assert((await card(page)).text === "张", `one undo should remove the last typed char only: ${JSON.stringify((await card(page)).text)}`);
      const stillOpen = await menuOpen(page);
      if (stillOpen) {
        // If a stale menu was left, clicking it must still not corrupt text.
        await page.locator(".v12-context-item").first().click();
        await wait(250);
        assert((await card(page)).text === "张", "clicking a stale menu item must not edit text");
      }
      assert(!(await menuOpen(page)), "view change should close the context menu");
    },
  );

  await run(
    "rapid-bubble-clicks-stay-consistent",
    "five synchronous cycles produce a deterministic default and never edit text",
    async (page) => {
      await setConfig(page, { replacements: [], aliases: { 的: ["的", "地", "得"] } });
      await page.evaluate(() => {
        window.__stateFormalDev.client.send({
          type: "set-bubble-layout",
          layout: { "alias:的": { row: 0, x: 0 } },
        });
      });
      await wait(250);
      await typeText(page, "的");
      await page.evaluate(() => {
        for (let i = 0; i < 5; i += 1) {
          document.querySelector('.v12-bubble.is-alias[data-alias="de"]')?.click();
        }
      });
      await wait(400);
      const bubble = await page.locator(".v12-bubble.is-alias").innerText();
      assert(bubble === "得", `five cycles should end at 得, got ${bubble}`);
      const c = await card(page);
      assert(c.text === "的", "rapid bubble cycling must not edit text");
      assert(c.aliasItems[0].defaultTarget === "得", "rapid bubble cycling should end in a consistent kernel default");
      assert((await page.locator(".underlay-box.hit.anchor").count()) === 0, "alias cycling must not create anchor highlights");
    },
  );

  await run(
    "large-article-does-not-duplicate-or-hang",
    "a 1200-character article with 400 anchors + 400 aliases settles with exact matches and no page errors",
    async (page) => {
      await setConfig(page, { replacements: ["张三"], aliases: { 他: ["他", "她", "它"] } });
      const text = "张三他".repeat(400);
      const started = Date.now();
      await insertText(page, text, 1500);
      const elapsed = Date.now() - started;
      const c = await card(page);
      assert(c.text === text, `large article text was altered: length ${c.text.length} vs ${text.length}`);
      assert(c.matches.length === 800, `expected exactly 400 anchors + 400 aliases, got ${c.matches.length}`);
      assert(c.matches.filter((m) => m.text === "张三").length === 400, "anchor count mismatch in large article");
      const aliasRows = await page.locator(".cand-table tbody tr").count();
      assert(aliasRows >= 1 && aliasRows <= 3, `only at most three alias rows may render, got ${aliasRows}`);
      assert((await page.locator(".underlay-box.hit.anchor").count()) >= 400, "large article anchors should still be highlighted");
      currentDetail = `settled in ${elapsed}ms`;
    },
  );

  await run(
    "literal-regex-metacharacters-are-not-executed-or-lost",
    "anchors containing regex punctuation remain literal and right-click replacement inserts them verbatim",
    async (page) => {
      await setConfig(page, { replacements: ["张.三", "张[三]", "张三+"], aliases: {} });
      await typeText(page, "张叁");
      assert((await card(page)).matches.length === 1, "three anchors sharing pinyin should produce one pinyin group");
      await rightClickText(page, "张叁");
      const menuText = await page.locator(".v12-context-menu").innerText();
      for (const literal of ["张.三", "张[三]", "张三+"]) {
        assert(menuText.includes(literal), `menu should contain literal ${literal}: ${menuText}`);
      }
      await page.locator(".v12-context-item", { hasText: "张[三]" }).click();
      await wait(300);
      assert((await card(page)).text === "张[三]", `replacement should insert regex metacharacters verbatim: ${(await card(page)).text}`);
    },
  );

  assert(pageErrors.length === 0, `uncaught page errors: ${pageErrors.join(" | ")}`);
  const failed = verdicts.filter((verdict) => verdict.status === "FAIL");
  console.log(`V12 hostile E2E completed: ${verdicts.length} cases, ${verdicts.length - failed.length} passed, ${failed.length} failed`);
  for (const verdict of verdicts) {
    console.log(`  ${verdict.status === "PASS" ? "✓" : "✗"} ${verdict.name}${verdict.detail ? ` (${verdict.detail})` : ""}`);
    if (verdict.error) console.log(`      observed: ${verdict.error}`);
  }
  if (failed.length > 0) {
    process.exitCode = 1;
  }
} finally {
  await browser.close();
}
