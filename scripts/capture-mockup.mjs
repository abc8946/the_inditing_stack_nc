import { chromium } from "playwright-core";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceName = process.argv[2] ?? "design/ui-mockup.html";
const outputName = process.argv[3] ?? sourceName.replace(/\.html$/i, ".png");
const source = path.resolve(root, sourceName);
const output = path.resolve(root, outputName);
const viewportWidth = Number(process.env.MOCKUP_WIDTH ?? 1680);
const viewportHeight = Number(process.env.MOCKUP_HEIGHT ?? 900);
const edgePath = process.env.EDGE_PATH;
const launchOptions = edgePath
  ? { executablePath: edgePath, headless: true }
  : { channel: "msedge", headless: true };

const browser = await chromium.launch(launchOptions);
const page = await browser.newPage({
  viewport: { width: viewportWidth, height: viewportHeight },
  deviceScaleFactor: 1,
});

await page.goto(pathToFileURL(source).href, { waitUntil: "load" });
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: output, fullPage: true });
await browser.close();
console.log(`captured ${output}`);
