import { chromium } from "playwright-core";

const base = process.env.INPUT_STACK_DEV_URL ?? "http://127.0.0.1:5173";
const edgePath = process.env.EDGE_PATH;
const browser = await chromium.launch(
  edgePath ? { executablePath: edgePath, headless: true } : { channel: "msedge", headless: true },
);
const page = await browser.newPage({ viewport: { width: 1680, height: 360 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

const snapshot = () =>
  page.evaluate(() => {
    const runtime = window.__stateFormalDev?.runtime;
    if (!runtime) return null;
    return {
      text: runtime.text,
      cursor: runtime.cursor,
      anchor: runtime.selectionAnchor,
      editMode: runtime.settings.editMode,
      aliasDefault: runtime.aliasDefault,
    };
  });

try {
  await page.goto(`${base}/formal.html?ui=v12`, { waitUntil: "networkidle" });
  assert((await page.locator(".v12-root").count()) === 1, "V12 root missing");
  assert((await page.locator(".app").getAttribute("class")) === "app novice", "novice shell missing");

  await page.locator(".editor-content").click();
  await page.keyboard.type("张三他", { delay: 30 });
  await page.waitForTimeout(550);
  assert((await page.locator(".editor-content").innerText()) === "张三他", "typing failed");
  assert((await page.locator(".cand-table tbody tr").count()) === 1, "only the alias candidate row should render");
  assert((await page.locator(".underlay-box.hit.anchor").count()) >= 1, "ordinary anchor highlight missing");
  assert((await page.locator(".default-pronoun-btn").innerText()) === "他", "initial pronoun not 他");
  assert((await page.locator(".v12-inline-hint-float").innerText()).includes("↗"), "inline hint missing");
  const candTexts = (await page.locator(".cand .word").allInnerTexts()).map((text) => text.trim());
  assert(!candTexts.includes("他") && !candTexts.includes("张三"), `self candidates should be hidden: ${JSON.stringify(candTexts)}`);

  await page.locator(".default-pronoun-btn").click();
  await page.waitForTimeout(300);
  assert((await page.locator(".default-pronoun-btn").innerText()) === "她", "pronoun cycle to 她 failed");
  assert((await snapshot()).text === "张三他", "pronoun changed text");
  assert((await snapshot()).aliasDefault === "她", "pronoun not stored in kernel");

  const anchorBox = await page.locator(".editor-content .tok").first().boundingBox();
  assert(anchorBox, "anchor token has no bounding box");
  await page.mouse.click(anchorBox.x + anchorBox.width / 2, anchorBox.y + anchorBox.height / 2, { button: "right" });
  await page.waitForTimeout(200);
  await page.locator(".v12-context-item", { hasText: "张叁" }).click();
  await page.waitForTimeout(350);
  assert((await page.locator(".editor-content").innerText()) === "张叁他", "anchor right-click replacement failed");
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(350);
  assert((await page.locator(".editor-content").innerText()) === "张三他", "undo failed");

  // Keyboard: Ctrl token movement + Shift char selection + Ctrl+Shift grab.
  await page.locator(".editor-content").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("你好，，世界", { delay: 25 });
  await page.waitForTimeout(350);
  let state = await snapshot();
  assert(state.text === "你好，，世界" && state.cursor === 6, "second text setup failed");
  await page.keyboard.press("Control+ArrowLeft");
  await page.waitForTimeout(150);
  state = await snapshot();
  assert(state.cursor === 5, `Ctrl+Left protected token move expected 5, got ${state.cursor}`);
  await page.keyboard.press("Shift+ArrowLeft");
  await page.waitForTimeout(150);
  state = await snapshot();
  assert(state.cursor === 4 && state.anchor === 5, "Shift+Left char selection failed");
  await page.keyboard.press("Control+Shift+ArrowLeft");
  await page.waitForTimeout(300);
  state = await snapshot();
  assert(state.text === "你好世，，界", `grab move expected 你好世，，界, got ${state.text}`);
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(300);
  state = await snapshot();
  assert(state.text === "你好，，世界", "grab undo failed");

  // Advanced profile: explicit layout param on the browser harness.
  await page.goto(`${base}/formal.html?ui=v12&layout=advanced`, { waitUntil: "networkidle" });
  await page.locator(".editor-content").click();
  await page.keyboard.type("夜色慢慢落下来，风从巷口吹过来，慢慢走吧！？", { delay: 3 });
  await page.waitForTimeout(500);
  const metrics = await page.evaluate(() => {
    const app = document.querySelector(".app");
    const editor = document.querySelector(".v12-editor-host");
    const bottom = document.querySelector(".bottom-row");
    return {
      cls: app?.className,
      app: app?.getBoundingClientRect().height,
      editor: editor?.getBoundingClientRect().height,
      bottom: bottom?.getBoundingClientRect().height,
      rlTop: Boolean(document.querySelector(".fn-reverse-l .rl-top")),
      pron: Boolean(document.querySelector(".rl-column .default-pronoun-btn")),
    };
  });
  assert(metrics.cls === "app adv", "advanced app class missing");
  assert(metrics.app === 154 && metrics.editor === 56 && metrics.bottom === 96, `bad advanced sizes ${JSON.stringify(metrics)}`);
  assert(metrics.rlTop && metrics.pron, "advanced reverse-L missing");
  assert(errors.length === 0, `page errors: ${errors.join(" | ")}`);
  console.log("V12 formal UI smoke passed");
} finally {
  await browser.close();
}
