import { chromium } from "playwright-core";

/** Bubble v2 advanced-panel behavior. Run `pnpm dev`, then `pnpm bubble:v12`. */
const base = process.env.V12_UI_URL ?? "http://127.0.0.1:5173";
const browser = await chromium.launch({ channel: "msedge", headless: true });
const page = await browser.newPage({ viewport: { width: 1680, height: 420 } });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const wait = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
try {
  await page.goto(`${base}/formal.html?ui=v12&layout=advanced`, { waitUntil: "networkidle" });
  await wait(300);
  await page.evaluate(() => {
    const client = window.__stateFormalDev.client;
    client.send({
      type: "set-config",
      config: {
        replacements: ["_张三", "_张叁"],
        aliases: { _他: ["他", "她", "它"], _某: ["甲", "乙"] },
      },
    });
    client.send({
      type: "set-bubble-layout",
      layout: {
        "normal:张叁": { row: 2, x: 100, color: "#e8c84b" },
        "alias:他": { row: 0, x: 10 },
        "alias:某": { row: 1, x: 50 },
      },
    });
  });
  await wait(450);
  let state = await page.evaluate(() => ({
    bubbles: [...document.querySelectorAll(".v12-bubble")].map((element) => ({
      identity: element.dataset.bubble,
      text: element.querySelector(".v12-bubble-label")?.textContent,
      left: element.style.left,
      top: element.style.top,
      underline: getComputedStyle(element.querySelector(".v12-bubble-label")).textDecorationLine,
    })),
    pronounVisible: Boolean(document.querySelector(".rl-column .default-pronoun-btn")),
    divider: Boolean(document.querySelector(".v12-bubble-divider")),
    trash: Boolean(document.querySelector(".v12-bubble-trash")),
  }));
  assert(state.bubbles.length === 3, `expected 3 bubbles, got ${JSON.stringify(state.bubbles)}`);
  assert(state.bubbles.find((bubble) => bubble.identity === "normal:张叁")?.underline === "underline", "ordinary anchor bubble text must be underlined");
  assert(state.bubbles.find((bubble) => bubble.identity === "normal:张叁")?.top === "44px", "row 2 should be at top 44px");
  assert(!state.pronounVisible, "advanced mode should hide the old dedicated pronoun button");
  assert(state.divider && state.trash, "red divider / trash zone missing");
  // Anchor bubble 张叁 is promoted ahead of config-first 张三.
  await page.locator(".editor-content").click();
  await page.keyboard.type("张三他某", { delay: 20 });
  await wait(450);
  const matches = await page.evaluate(() =>
    window.__stateFormalDev.runtime.matches.map((match) => ({
      text: match.text,
      kind: match.item.kind,
      targets: match.item.targets,
    })),
  );
  assert(JSON.stringify(matches[0].targets) === JSON.stringify(["张叁", "张三"]), `anchor priority wrong: ${JSON.stringify(matches)}`);
  assert(matches.some((match) => match.text === "某"), "implicit alias should match while global switch defaults true");
  // Duplicate pinyin placement surfaces a direct error.
  await page.evaluate(() => {
    const runtime = window.__stateFormalDev.runtime;
    window.__stateFormalDev.client.send({
      type: "set-bubble-layout",
      layout: { ...runtime.settings.bubbleLayout, "normal:张三": { row: 0, x: 60 } },
    });
  });
  await wait(350);
  const errorText = await page.locator(".v12-bubble-error").innerText();
  assert(errorText.includes("同一拼音只能放置一个气泡") && errorText.includes("zhang,san"), `duplicate error missing: ${errorText}`);
  // Remove duplicate, drag 张叁 to row 1; color controls belong to the sidebar.
  await page.evaluate(() => {
    const runtime = window.__stateFormalDev.runtime;
    const layout = { ...runtime.settings.bubbleLayout };
    delete layout["normal:张三"];
    window.__stateFormalDev.client.send({ type: "set-bubble-layout", layout });
  });
  await wait(350);
  const box = await page.locator('.v12-bubble[data-bubble="normal:张叁"]').boundingBox();
  await page.mouse.move(box.x + 10, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x - 20, box.y - 20, { steps: 8 });
  await page.mouse.up();
  await wait(400);
  state = await page.evaluate(() => window.__stateFormalDev.runtime.settings.bubbleLayout);
  assert(state["normal:张叁"].row === 1 && state["normal:张叁"].x === 70, `drag should snap to row 1 with persisted x: ${JSON.stringify(state)}`);
  assert((await page.locator(".v12-bubble-color").count()) === 0, "color picker must live in the left sidebar, not inside bubbles");
  await page.evaluate(() => {
    const runtime = window.__stateFormalDev.runtime;
    const layout = { ...runtime.settings.bubbleLayout };
    layout["normal:张叁"] = { ...layout["normal:张叁"], color: "#ff8800" };
    window.__stateFormalDev.client.send({ type: "set-bubble-layout", layout });
  });
  await wait(350);
  state = await page.evaluate(() => window.__stateFormalDev.runtime.settings.bubbleLayout);
  assert(state["normal:张叁"].color === "#ff8800", `sidebar color should persist in layout: ${JSON.stringify(state)}`);
  const borderColor = await page.locator('.v12-bubble[data-bubble="normal:张叁"]').evaluate((el) => getComputedStyle(el).borderColor);
  assert(borderColor === "rgb(255, 136, 0)", `bubble border should reflect sidebar color: ${borderColor}`);
  // Drag alias 某 into trash: bubble disappears and entry becomes disabled.
  const bubbleBox = await page.locator('.v12-bubble[data-bubble="alias:某"]').boundingBox();
  const trashBox = await page.locator(".v12-bubble-trash").boundingBox();
  await page.mouse.move(bubbleBox.x + 10, bubbleBox.y + 10);
  await page.mouse.down();
  await page.mouse.move(trashBox.x + 10, trashBox.y + 8, { steps: 10 });
  await page.mouse.up();
  await wait(450);
  const afterTrash = await page.evaluate(() => ({
    hasBubble: Boolean(document.querySelector('.v12-bubble[data-bubble="alias:某"]')),
    entry: window.__stateFormalDev.getStateCard().bubbleEntries.find((entry) => entry.identity === "alias:某"),
    layout: window.__stateFormalDev.runtime.settings.bubbleLayout["alias:某"],
  }));
  assert(!afterTrash.hasBubble && afterTrash.entry.enabled === false, `trash should disable and remove bubble: ${JSON.stringify(afterTrash)}`);
  assert(afterTrash.layout && afterTrash.layout.row === 1, "trash should keep layout metadata for re-enable");
  assert(errors.length === 0, `page errors: ${errors.join(" | ")}`);
  console.log("V12 bubble v2 E2E passed (3-row layout, underline, priority, duplicate error, drag/color/trash)");
} finally {
  await browser.close();
}
