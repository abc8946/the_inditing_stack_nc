import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

/**
 * Empirical key-availability probe inside a real, isolated VS Code window.
 *
 * It opens the input-stack webview, injects key listeners in both the workbench
 * and the webview, presses F1-F12 / Alt+Arrow keys, and records which side saw
 * the event, whether the default was prevented, and which UI changed.
 *
 * Run: node scripts/key-availability-probe.mjs
 * Report: artifacts/key-availability-<timestamp>.json
 */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const codeExe =
  process.env.VSCODE_EXE ??
  "C:\\Users\\Administrator\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe";
if (!fs.existsSync(codeExe)) throw new Error(`VS Code executable not found: ${codeExe}`);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const reportPath = path.resolve(
  path.join(
    "artifacts",
    `key-availability-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
  ),
);

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : null;
      server.close(() => {
        if (port) resolve(port);
        else reject(new Error("Could not allocate a debugging port"));
      });
    });
  });
}

const base = fs.mkdtempSync(path.join(os.tmpdir(), "input-stack-key-probe-"));
const userDataDir = path.join(base, "user-data");
const extensionsDir = path.join(base, "extensions");
const workspaceDir = path.join(base, "workspace");
const settingsDir = path.join(userDataDir, "User");
fs.mkdirSync(settingsDir, { recursive: true });
fs.mkdirSync(extensionsDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });
const targetPath = path.join(workspaceDir, "a.txt");
fs.writeFileSync(targetPath, "first tab\n");
const otherPath = path.join(workspaceDir, "b.txt");
fs.writeFileSync(otherPath, "second tab\n");
fs.writeFileSync(
  path.join(settingsDir, "settings.json"),
  JSON.stringify(
    {
      "textCreationInputStack.configPath": "",
      "workbench.startupEditor": "none",
      "security.workspace.trust.enabled": false,
      "files.autoSave": "off",
      "update.mode": "none",
      "telemetry.telemetryLevel": "off",
      "extensions.autoUpdate": false,
      "workbench.editor.enablePreview": false,
    },
    null,
    2,
  ),
);

const port = await freePort();
const args = [
  `--user-data-dir=${userDataDir}`,
  `--extensions-dir=${extensionsDir}`,
  `--extensionDevelopmentPath=${repoRoot}`,
  `--remote-debugging-port=${port}`,
  "--disable-extensions",
  "--disable-workspace-trust",
  "--disable-updates",
  "--disable-gpu",
  "--skip-welcome",
  "--skip-release-notes",
  "--new-window",
  targetPath,
];
const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
delete childEnv.VSCODE_DEV;

console.log("Launching VS Code key probe (isolated profile)...");
const child = spawn(codeExe, args, { stdio: "ignore", windowsHide: true, env: childEnv });
let browser = null;
const report = {
  startedAt: new Date().toISOString(),
  vscodeVersion: null,
  keys: [],
  notes: [],
};
let failure = null;
try {
  let version = null;
  for (let attempt = 0; attempt < 120 && !version; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) version = await response.json();
    } catch {
      // wait for debugging endpoint
    }
    if (!version) await delay(250);
  }
  if (!version) throw new Error("VS Code debugging endpoint did not become available");
  report.vscodeVersion = version.Browser ?? version["User-Agent"] ?? null;

  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const pages = browser.contexts().flatMap((context) => context.pages());
  const page = pages[0];
  if (!page) throw new Error("VS Code workbench page not found");
  await page.waitForSelector(".monaco-workbench", { timeout: 30000 });
  await delay(1800);

  async function runCommand(title) {
    await page.keyboard.press("Control+Shift+P");
    await delay(450);
    await page.keyboard.type(title);
    await delay(550);
    await page.keyboard.press("Enter");
    await delay(1200);
  }

  await runCommand("打开输入栈");

  let frame = null;
  for (let attempt = 0; attempt < 80 && !frame; attempt += 1) {
    for (const candidate of page.frames()) {
      if (!candidate.url().startsWith("vscode-webview://")) continue;
      try {
        if ((await candidate.locator(".editor-content").count()) > 0) {
          frame = candidate;
          break;
        }
      } catch {
        // frame still navigating
      }
    }
    if (!frame) await delay(250);
  }
  if (!frame) throw new Error("input-stack webview frame not found");

  // Open a second editor tab so Alt+Left/Right can be observed. The input-stack
  // view lives in the bottom panel, so its webview frame remains mounted.
  await page.keyboard.press("Control+p");
  await delay(300);
  await page.keyboard.type("b.txt");
  await delay(500);
  await page.keyboard.press("Enter");
  await delay(900);
  await page.keyboard.press("Control+p");
  await delay(300);
  await page.keyboard.type("a.txt");
  await delay(500);
  await page.keyboard.press("Enter");
  await delay(900);
  let refreshedFrame = null;
  for (let attempt = 0; attempt < 40 && !refreshedFrame; attempt += 1) {
    for (const candidate of page.frames()) {
      if (!candidate.url().startsWith("vscode-webview://")) continue;
      try {
        if ((await candidate.locator(".editor-content").count()) > 0) {
          refreshedFrame = candidate;
          break;
        }
      } catch {
        // frame navigating
      }
    }
    if (!refreshedFrame) await delay(250);
  }
  console.log("frames after tabs:", page.frames().map((candidate) => candidate.url()).join(" | "));
  if (!refreshedFrame) {
    throw new Error("input-stack webview disappeared after opening editor tabs");
  }
  frame = refreshedFrame;

  // Listeners: capture-phase, independent of the app's own key handlers.
  await page.evaluate(() => {
    window.__keyProbeWB = [];
    document.addEventListener(
      "keydown",
      (event) => {
        window.__keyProbeWB.push({
          type: "keydown",
          key: event.key,
          code: event.code,
          alt: event.altKey,
          ctrl: event.ctrlKey,
          shift: event.shiftKey,
          meta: event.metaKey,
          location: event.location,
          keyCode: event.keyCode,
          defaultPrevented: event.defaultPrevented,
          target: event.target?.tagName ?? null,
          targetClass: String(event.target?.className ?? "").slice(0, 100),
        });
      },
      true,
    );
  });
  await frame.evaluate(() => {
    window.__keyProbeWV = [];
    document.addEventListener(
      "keydown",
      (event) => {
        window.__keyProbeWV.push({
          type: "keydown",
          key: event.key,
          code: event.code,
          alt: event.altKey,
          ctrl: event.ctrlKey,
          shift: event.shiftKey,
          meta: event.metaKey,
          location: event.location,
          keyCode: event.keyCode,
          defaultPrevented: event.defaultPrevented,
          target: event.target?.tagName ?? null,
          targetClass: String(event.target?.className ?? "").slice(0, 100),
        });
      },
      true,
    );
    document.addEventListener("keyup", (event) => {
      window.__keyProbeWV.push({ type: "keyup", key: event.key, code: event.code });
    });
  });

  const uiSnapshot = () =>
    page.evaluate(() => {
      const visible = (selector) => {
        const element = document.querySelector(selector);
        if (!element) return false;
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          style.opacity !== "0"
        );
      };
      const activeTabs = [...document.querySelectorAll(".tab.active")].map((element) =>
        (element.textContent ?? "").trim().slice(0, 60),
      );
      const quick = document.querySelector(".quick-input-widget");
      const quickVisible = quick
        ? getComputedStyle(quick).display !== "none" && quick.getBoundingClientRect().height > 0
        : false;
      return {
        activeTabs,
        quickInput: quickVisible,
        findWidget: visible(".find-widget") || visible(".simple-find-part"),
        debugToolbar: visible(".debug-toolbar"),
        notifications: visible(".notifications-toasts"),
        dialog: visible(".monaco-dialog-box"),
        menu: [...document.querySelectorAll(".monaco-menu, .monaco-menu-container, .context-view, .menubar-menu-items-holder, [role='menu']")].some((element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
        }),
        outer: [window.outerWidth, window.outerHeight],
        inner: [window.innerWidth, window.innerHeight],
        activeTag: document.activeElement?.tagName ?? null,
        activeClass: String(document.activeElement?.className ?? "").slice(0, 100),
        webviewFocused:
          document.activeElement?.tagName === "IFRAME" ||
          Boolean(document.querySelector(".webview-view iframe:focus")),
      };
    });

  async function focusWebview() {
    // Close any modal/popup left by the previous key.
    const ui = await uiSnapshot();
    if (ui.quickInput || ui.dialog) {
      await page.keyboard.press("Escape");
      await delay(250);
    }
    await frame.locator(".editor-content").click({ position: { x: 12, y: 12 } }).catch(() => {});
    await delay(120);
  }

  async function cleanupAfter(key, before, after) {
    if (after.quickInput || after.dialog || after.menu) {
      await page.keyboard.press("Escape");
      await delay(250);
    }
    if (after.debugToolbar) {
      await page.keyboard.press("Shift+F5");
      await delay(350);
      await page.keyboard.press("Escape");
      await delay(200);
    }
    if (key === "F11" || JSON.stringify(before.outer) !== JSON.stringify(after.outer)) {
      // Restore fullscreen toggled by F11. Give VS Code a moment to settle.
      await page.keyboard.press("F11");
      await delay(500);
    }
    // If a key opened an extra page (e.g. DevTools), keep the main workbench.
    const openPages = browser.contexts().flatMap((context) => context.pages());
    for (const extra of openPages) {
      if (extra !== page) await extra.close().catch(() => {});
    }
  }

  const keys = [
    "F2", "F3", "F4", "F6", "F7", "F8", "Shift+F4",
    "F1", "F5", "F9", "F10", "F11", "F12",
    "Alt+ArrowLeft", "Alt+ArrowRight",
    "Alt+W", "Alt+A", "Alt+S", "Alt+D",
    "Control+ArrowLeft", "Control+ArrowRight",
    "Control+Shift+ArrowLeft", "Control+Shift+ArrowRight",
    "Shift+W", "Shift+A", "Shift+S", "Shift+D",
    "RightShift+W", "RightShift+A", "RightShift+ArrowLeft",
    "RightAlt+ArrowLeft", "RightAlt+ArrowRight", "RightAlt+W",
    "Escape",
  ];
  const rightCombos = {
    "RightShift+W": { down: "ShiftRight", press: "W" },
    "RightShift+A": { down: "ShiftRight", press: "A" },
    "RightShift+ArrowLeft": { down: "ShiftRight", press: "ArrowLeft" },
    "RightAlt+ArrowLeft": { down: "AltRight", press: "ArrowLeft" },
    "RightAlt+ArrowRight": { down: "AltRight", press: "ArrowRight" },
    "RightAlt+W": { down: "AltRight", press: "W" },
  };

  for (const key of keys) {
    let entry = { key };
    try {
      await focusWebview();
      const before = await uiSnapshot();
      const beforeFrameText = await frame.locator(".editor-content").textContent().catch(() => null);
      await page.evaluate(() => {
        window.__keyProbeWB = [];
      });
      await frame.evaluate(() => {
        window.__keyProbeWV = [];
      });
      const right = rightCombos[key];
      if (right) {
        await page.keyboard.down(right.down);
        await delay(60);
        await page.keyboard.press(right.press);
        await delay(60);
        await page.keyboard.up(right.down);
      } else {
        await page.keyboard.press(key);
      }
      await delay(650);
      const after = await uiSnapshot();
      const afterFrameText = await frame.locator(".editor-content").textContent().catch(() => null);
      const wbEvents = await page.evaluate(() => window.__keyProbeWB ?? []);
      const wvEvents = await frame.evaluate(() => window.__keyProbeWV ?? []);
      const webviewKeydowns = wvEvents.filter((event) => event.type === "keydown");
      const wbKeydowns = wbEvents.filter((event) => event.type === "keydown");
      entry = {
        ...entry,
        before,
        after,
        beforeFrameText,
        afterFrameText,
        webviewSaw: webviewKeydowns.length > 0,
        webviewKeydowns,
        workbenchSaw: wbKeydowns.length > 0,
        workbenchKeydowns: wbKeydowns,
        uiChanged: {
          activeTabs: JSON.stringify(before.activeTabs) !== JSON.stringify(after.activeTabs),
          quickInput: before.quickInput !== after.quickInput,
          findWidget: before.findWidget !== after.findWidget,
          debugToolbar: before.debugToolbar !== after.debugToolbar,
          notifications: before.notifications !== after.notifications,
          dialog: before.dialog !== after.dialog,
          menu: before.menu !== after.menu,
          outer: JSON.stringify(before.outer) !== JSON.stringify(after.outer),
          activeClass: before.activeClass !== after.activeClass,
        },
      };
      entry.verdict = entry.webviewSaw
        ? "webview-received"
        : entry.uiChanged.activeTabs ||
            entry.uiChanged.quickInput ||
            entry.uiChanged.findWidget ||
            entry.uiChanged.debugToolbar ||
            entry.uiChanged.notifications ||
            entry.uiChanged.dialog ||
            entry.uiChanged.menu ||
            entry.uiChanged.outer
          ? "workbench-handled"
          : entry.workbenchSaw
            ? "workbench-keydown-observed"
            : "not-observed";
      console.log(
        `${key.padEnd(14)} ${entry.verdict.padEnd(28)} webview=${entry.webviewSaw} wb=${entry.workbenchSaw} ui=${JSON.stringify(entry.uiChanged)} tabs=${JSON.stringify(after.activeTabs)} text=${JSON.stringify(beforeFrameText)}->${JSON.stringify(afterFrameText)}`,
      );
      await cleanupAfter(key, before, after);
      if (/^Shift\+[WASD]$/.test(key) && beforeFrameText !== afterFrameText) {
        // The current app has no hotkey here yet, so Shift+letter typed an
        // uppercase letter. Clear the frame before probing the next key.
        await page.keyboard.press("Control+a");
        await delay(60);
        await page.keyboard.press("Backspace");
        await delay(180);
      }
    } catch (error) {
      entry.error = error instanceof Error ? error.message : String(error);
      console.log(`${key.padEnd(14)} ERROR ${entry.error}`);
    }
    report.keys.push(entry);
    await focusWebview().catch(() => {});
  }

  // What is the active tab now, and can we still type after the probe?
  report.final = await uiSnapshot();
  await focusWebview();
  await frame.locator(".editor-content").click({ position: { x: 12, y: 12 } }).catch(() => {});
  await page.keyboard.type("测");
  await delay(350);
  report.finalText = await frame.locator(".editor-content").textContent().catch(() => null);
  report.notes.push("Extra pages opened during probe were closed; workbench stayed alive.");
} catch (error) {
  failure = error;
  report.error = error instanceof Error ? error.stack ?? error.message : String(error);
} finally {
  if (browser) await browser.close().catch(() => {});
  child.kill();
  await delay(700);
  try {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // best-effort cleanup
  }
}

report.finishedAt = new Date().toISOString();
report.success = !failure;
fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
console.log(`Report: ${reportPath}`);
if (failure) {
  console.error(`Key probe failed: ${failure.message ?? failure}`);
  process.exitCode = 1;
}
