import { chromium } from "playwright-core";

const edgePath = process.env.EDGE_PATH;
const launchOptions = edgePath
  ? { executablePath: edgePath, headless: true }
  : { channel: "msedge", headless: true };
const browser = await chromium.launch(launchOptions);
const url = process.env.UI_URL ?? "http://127.0.0.1:5173";

const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
page.on("console", (message) => {
  if (message.type() === "error") {
    errors.push(`console: ${message.text()}`);
  }
});

await page.goto(url, { waitUntil: "networkidle" });
console.log("title:", await page.title());

const frame = page.locator("#frame");
const preview = page.locator("#preview");

async function replacementSummary() {
  return await page.locator("#debug").evaluate((element) => {
    const data = JSON.parse(element.textContent ?? "{}");
    return {
      matches: (data.matches ?? []).map((match) => ({
        key: match.key,
        kind: match.kind,
        text: match.text,
      })),
      focusMatchId: data.focusMatchId,
      aliasDefault: data.aliasDefault,
      candidateTargetIndex: data.candidateTargetIndex,
      fence: data.fence,
    };
  });
}

// 1. Normal text input and scanning across punctuation.
await frame.fill("他张，三。他们");
await page.waitForTimeout(50);
const scan = await replacementSummary();
console.log("scan:", JSON.stringify(scan));
if (scan.matches.length !== 3) {
  throw new Error("expected 3 matches for 他张，三。他们");
}
if (scan.matches[1]?.text !== "张，三") {
  throw new Error("expected cross-punctuation match 张，三");
}

// 2. Candidate cycle, persist D=她, then Up selects 它 and Down replaces.
await frame.fill("他");
await frame.focus();
await page.keyboard.press("ArrowUp");
await page.locator("#persist-alias").click();
const persisted = await replacementSummary();
console.log("after persist:", JSON.stringify(persisted));
if (persisted.aliasDefault !== "她") {
  throw new Error("expected alias default 她");
}
await frame.focus();
await page.keyboard.press("ArrowUp");
await page.keyboard.press("ArrowDown");
const replaced = await replacementSummary();
console.log("after replace:", JSON.stringify(replaced));
if ((await frame.inputValue()) !== "它") {
  throw new Error("expected 它 after Up/Down");
}
if (replaced.matches.length !== 0) {
  throw new Error("expected replaced hit to be removed from the current scan");
}

// 3. Next input triggers a fresh scan and re-detects the alias.
await frame.focus();
await page.keyboard.type("x");
const rescanned = await replacementSummary();
console.log("after x:", JSON.stringify(rescanned));
if (rescanned.matches.length !== 1) {
  throw new Error("expected the replaced alias to be re-detected after typing");
}

// 4. Right-click uses the default target.
await frame.fill("张，三");
await page.locator(".match").first().click({ button: "right" });
if ((await frame.inputValue()) !== "张三") {
  throw new Error("expected right-click to replace with 张三");
}

// 5. High-error fence/window path and commit.
await frame.fill("");
await page.locator("#toggle-error").click();
await frame.focus();
await frame.fill("你");
const fenceOpen = await replacementSummary();
console.log("fence open:", JSON.stringify(fenceOpen.fence));
if (fenceOpen.fence?.state !== "open") {
  throw new Error("expected fence open");
}
if ((await preview.locator(".fence-marker").count()) !== 1) {
  throw new Error("expected one fence marker");
}
await page.keyboard.press(" ");
const fenceWindow = await replacementSummary();
console.log("fence window:", JSON.stringify(fenceWindow.fence));
if (fenceWindow.fence?.state !== "window") {
  throw new Error("expected fence window");
}
await page.keyboard.press("Enter");
const afterWindowEnter = await replacementSummary();
if (afterWindowEnter.fence !== null) {
  throw new Error("expected window state to close on Enter");
}
await page.keyboard.press("Enter");
if ((await frame.inputValue()) !== "") {
  throw new Error("expected frame to clear after commit");
}
const targetValue = await page.locator("#target").inputValue();
console.log("target:", JSON.stringify(targetValue));
if (!targetValue.endsWith("你\n")) {
  throw new Error("expected target to receive 你 plus trailing newline");
}

// 6. Ctrl+Z via UI restores the last committed state history was cleared,
// so this should be a no-op message rather than a crash.
await frame.focus();
await page.keyboard.press("Control+z");

if (errors.length > 0) {
  console.error("browser errors:\n" + errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log("UI smoke test passed");
}

await browser.close();
