import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const codeExe =
  process.env.VSCODE_EXE ??
  "C:\\Users\\Administrator\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe";

if (!fs.existsSync(codeExe)) {
  throw new Error(`VS Code executable not found: ${codeExe}`);
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : null;
      server.close(() => {
        if (port) {
          resolve(port);
        } else {
          reject(new Error("Could not allocate a debugging port"));
        }
      });
    });
  });
}

const base = fs.mkdtempSync(path.join(os.tmpdir(), "input-stack-vscode-webview-"));
const userDataDir = path.join(base, "user-data");
const extensionsDir = path.join(base, "extensions");
const workspaceDir = path.join(base, "workspace");
const settingsDir = path.join(userDataDir, "User");
fs.mkdirSync(settingsDir, { recursive: true });
fs.mkdirSync(extensionsDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });
const targetPath = path.join(workspaceDir, "target.txt");
fs.writeFileSync(targetPath, "");
fs.writeFileSync(
  path.join(settingsDir, "settings.json"),
  JSON.stringify(
    {
      "textCreationInputStack.configPath": "",
      "workbench.startupEditor": "none",
      "security.workspace.trust.enabled": false,
      "files.autoSave": "afterDelay",
      "files.autoSaveDelay": 200,
      "update.mode": "none",
      "telemetry.telemetryLevel": "off",
      "extensions.autoUpdate": false,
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
  workspaceDir,
  targetPath,
];
const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
delete childEnv.VSCODE_DEV;

console.log("Launching VS Code Webview smoke...");
const child = spawn(codeExe, args, {
  stdio: "ignore",
  windowsHide: true,
  env: childEnv,
});
let timedOut = false;
const timer = setTimeout(() => {
  timedOut = true;
  child.kill();
}, 90000);

let browser = null;
let failure = null;
try {
  let version = null;
  for (let attempt = 0; attempt < 100 && !version; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) {
        version = await response.json();
      }
    } catch {
      // Keep polling until VS Code's debugging endpoint is up.
    }
    if (!version) {
      await delay(300);
    }
  }
  assert(version, "VS Code debugging endpoint becomes available");

  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const pages = browser.contexts().flatMap((context) => context.pages());
  const page = pages[0];
  assert(page, "VS Code workbench page is available");
  await page.waitForSelector(".monaco-workbench", { timeout: 30000 });
  await delay(1500);

  // Open the formal input-stack view through the real command palette.
  await page.keyboard.press("Control+Shift+P");
  await delay(400);
  await page.keyboard.type("打开输入栈");
  await delay(500);
  await page.keyboard.press("Enter");
  await delay(1500);

  let frame = null;
  for (let attempt = 0; attempt < 40 && !frame; attempt += 1) {
    for (const candidate of page.frames()) {
      if (!candidate.url().startsWith("vscode-webview://")) {
        continue;
      }
      try {
        if ((await candidate.locator(".editor-content").count()) > 0) {
          frame = candidate;
          break;
        }
      } catch {
        // Frame may still be navigating; retry.
      }
    }
    if (!frame) {
      await delay(300);
    }
  }
  assert(frame, "formal webview frame loads inside VS Code");

  await frame.locator(".editor-content").click();
  await delay(250);
  await frame.locator(".editor-content").pressSequentially("你好");
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if ((await frame.locator(".editor-content").textContent()) === "你好") {
      break;
    }
    await delay(100);
  }
  assert(
    (await frame.locator(".editor-content").textContent()) === "你好",
    "typing reaches the webview contenteditable",
  );
  let tokens = [];
  for (let attempt = 0; attempt < 40; attempt += 1) {
    tokens = await frame.evaluate(() =>
      [...document.querySelectorAll(".editor-content .tok")].map(
        (element) => element.textContent,
      ),
    );
    if (tokens.join("") === "你好") {
      break;
    }
    await delay(100);
  }
  assert(
    tokens.join("") === "你好",
    `webview renders the new-kernel token (got ${JSON.stringify(tokens)})`,
  );
  const underline = await frame.evaluate(() => {
    const host = document.querySelector(".v12-editor-host")?.getBoundingClientRect();
    const token = document.querySelector(".editor-content .tok");
    const style = token ? getComputedStyle(token) : null;
    const rect = token?.getBoundingClientRect();
    return {
      borderWidth: style?.borderBottomWidth,
      borderStyle: style?.borderBottomStyle,
      pseudoDisplay: token ? getComputedStyle(token, "::after").display : null,
      tokenBottom: rect?.bottom ?? 0,
      hostBottom: host?.bottom ?? 0,
    };
  });
  assert(
    underline.borderWidth === "2px" &&
      (underline.borderStyle === "solid" || underline.borderStyle === "dashed") &&
      underline.pseudoDisplay === "none" &&
      underline.tokenBottom <= underline.hostBottom,
    `V12 token underline is visible inside the editor band (got ${JSON.stringify(underline)})`,
  );
  assert(
    (await frame.locator(".app").getAttribute("class")) === "app novice",
    "V12 novice shell is mounted by default in the VS Code webview",
  );
  const embeddedShell = await frame.evaluate(() => {
    const root = document.querySelector(".v12-root");
    const app = document.querySelector(".app");
    const rootStyle = root ? getComputedStyle(root) : null;
    const appStyle = app ? getComputedStyle(app) : null;
    return {
      embedded: root?.classList.contains("v12-embedded") ?? false,
      rootPadding: rootStyle?.paddingTop,
      rootBackground: rootStyle?.backgroundColor,
      appBorder: appStyle?.borderTopWidth,
      appRadius: appStyle?.borderRadius,
    };
  });
  assert(
    embeddedShell.embedded &&
      embeddedShell.rootPadding === "0px" &&
      (embeddedShell.rootBackground === "rgba(0, 0, 0, 0)" || embeddedShell.rootBackground === "transparent") &&
      embeddedShell.appBorder === "0px" &&
      embeddedShell.appRadius === "0px",
    `V12 embedded mode should remove the outer dark page ring and card border (got ${JSON.stringify(embeddedShell)})`,
  );
  assert(
    (await frame.locator(".default-pronoun-btn").innerText()).trim() === "他",
    "V12 pronoun button starts at 他",
  );

  // A clean normal tail commits in one Enter through the host transaction.
  await page.keyboard.press("Enter");

  let normalizedTarget = "";
  for (let attempt = 0; attempt < 80; attempt += 1) {
    normalizedTarget = fs.readFileSync(targetPath, "utf8").replace(/\r\n?/g, "\n");
    if (normalizedTarget === "你好\n") {
      break;
    }
    await delay(150);
  }
  assert(
    normalizedTarget === "你好\n",
    `target editor receives the committed frame (got ${JSON.stringify(normalizedTarget)})`,
  );

  const stateCardPath = path.join(workspaceDir, ".vscode", "text-input-stack-state.jsonl");
  let stateCards = [];
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (fs.existsSync(stateCardPath)) {
      stateCards = fs
        .readFileSync(stateCardPath, "utf8")
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      if (stateCards.some((card) => card.command === "press-enter" && card.text === "")) {
        break;
      }
    }
    await delay(100);
  }
  assert(stateCards.length > 0, "state-card JSONL is written for VS Code commands");
  assert(
    stateCards.some(
      (card) =>
        card.command === "adopt-text" &&
        card.mode === "T" &&
        card.errorMode === "normal" &&
        card.editMode === "character" &&
        card.text === "你好",
    ),
    "state card records mode, settings, text and command for an input",
  );
  assert(
    stateCards.some(
      (card) => card.command === "press-enter" && card.text === "" && card.lastCommit?.insertedText === "你好\n",
    ),
    "state card records the committed text and cleared frame",
  );

  let cleared = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    cleared = await frame.locator(".editor-content").textContent();
    if (cleared === "") {
      break;
    }
    await delay(100);
  }
  assert(cleared === "", "webview clears after the host commit finishes");

  // Workspace UI config: create the file after the view is open. The watcher
  // must apply settings to the host runtime and reload the shell in advanced
  // layout without losing the host-side frame/undo state.
  const uiConfigDir = path.join(workspaceDir, ".vscode");
  fs.mkdirSync(uiConfigDir, { recursive: true });
  fs.writeFileSync(
    path.join(uiConfigDir, "text-creation-input-stack.json"),
    JSON.stringify(
      {
        profile: "advanced",
        editMode: "token",
        errorMode: "normal",
        backspaceSuite: "token-boundary",
        entryReplaceEnabled: false,
        y1Enabled: false,
      },
      null,
      2,
    ),
    "utf8",
  );
  let advancedFrame = null;
  for (let attempt = 0; attempt < 60 && !advancedFrame; attempt += 1) {
    for (const candidate of page.frames()) {
      if (!candidate.url().startsWith("vscode-webview://")) {
        continue;
      }
      try {
        if ((await candidate.locator(".app.adv").count()) > 0) {
          advancedFrame = candidate;
          break;
        }
      } catch {
        // Reloading webview frame may be temporarily unavailable.
      }
    }
    if (!advancedFrame) {
      await delay(250);
    }
  }
  assert(
    advancedFrame,
    "workspace UI config watcher reloads the VS Code webview into advanced layout",
  );
  assert(
    (await advancedFrame.locator(".rl-column .default-pronoun-btn").count()) > 0,
    "advanced layout exposes the bottom-row pronoun button next to Enter",
  );
  let appliedConfigCards = [];
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (fs.existsSync(stateCardPath)) {
      appliedConfigCards = fs
        .readFileSync(stateCardPath, "utf8")
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      if (
        appliedConfigCards.some(
          (card) =>
            card.command === "external" &&
            card.editMode === "token" &&
            card.backspaceSuite === "token-boundary",
        )
      ) {
        break;
      }
    }
    await delay(100);
  }
  assert(
    appliedConfigCards.some(
      (card) =>
        card.command === "external" &&
        card.editMode === "token" &&
        card.backspaceSuite === "token-boundary",
    ),
    "workspace UI config settings are applied to the host runtime",
  );

  // Switching layout from the advanced UI itself must work and write the
  // workspace profile back, so the user is not trapped in advanced mode.
  await advancedFrame.locator(".rl-top .v12-layout-btn").click();
  let noviceFrame = null;
  for (let attempt = 0; attempt < 60 && !noviceFrame; attempt += 1) {
    for (const candidate of page.frames()) {
      if (!candidate.url().startsWith("vscode-webview://")) {
        continue;
      }
      try {
        if ((await candidate.locator(".app.novice").count()) > 0) {
          noviceFrame = candidate;
          break;
        }
      } catch {
        // Reloading webview frame may be temporarily unavailable.
      }
    }
    if (!noviceFrame) {
      await delay(250);
    }
  }
  assert(
    noviceFrame,
    "advanced layout has a working back-to-novice toggle in the real VS Code webview",
  );
  let persistedProfile = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const parsed = JSON.parse(
        fs.readFileSync(path.join(uiConfigDir, "text-creation-input-stack.json"), "utf8"),
      );
      persistedProfile = parsed.profile;
      if (persistedProfile === "novice") {
        break;
      }
    } catch {
      // File may be in the middle of a watcher-triggered rewrite.
    }
    await delay(100);
  }
  assert(
    persistedProfile === "novice",
    "layout toggle from advanced writes profile=novice to the workspace config",
  );

  // Left activity-bar settings view: click its activity-bar icon, change
  // fields, save, and verify the same workspace config file is updated.
  const activityLabels = await page
    .locator(".activitybar [aria-label]")
    .evaluateAll((elements) => elements.map((el) => el.getAttribute("aria-label")));
  const settingsActivity = page.locator('.activitybar [aria-label*="文本创作输入栈设置"]');
  if ((await settingsActivity.count()) === 0) {
    throw new Error(`settings activity-bar item not found; labels=${JSON.stringify(activityLabels)}`);
  }
  await settingsActivity.first().click();
  await delay(1500);
  let settingsFrame = null;
  for (let attempt = 0; attempt < 40 && !settingsFrame; attempt += 1) {
    for (const candidate of page.frames()) {
      if (!candidate.url().startsWith("vscode-webview://")) {
        continue;
      }
      try {
        if ((await candidate.locator("#form").count()) > 0) {
          settingsFrame = candidate;
          break;
        }
      } catch {
        // Settings webview may still be loading.
      }
    }
    if (!settingsFrame) {
      await delay(250);
    }
  }
  assert(settingsFrame, "left activity-bar settings webview opens from the command palette");
  await settingsFrame.locator("#editMode").selectOption("character");
  await settingsFrame.locator("#backspaceInverted").check();
  await settingsFrame.locator('button[type="submit"]').click();
  let savedBySidebar = null;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const parsed = JSON.parse(
        fs.readFileSync(path.join(uiConfigDir, "text-creation-input-stack.json"), "utf8"),
      );
      savedBySidebar = parsed;
      if (parsed.editMode === "character" && parsed.backspaceInverted === true) {
        break;
      }
    } catch {
      // File may be in the middle of a rewrite.
    }
    await delay(100);
  }
  assert(
    savedBySidebar?.editMode === "character" && savedBySidebar?.backspaceInverted === true,
    `sidebar save should update workspace config (got ${JSON.stringify(savedBySidebar)})`,
  );
} catch (error) {
  failure = error;
}

clearTimeout(timer);
if (browser) {
  await browser.close().catch(() => {});
}
child.kill();
await delay(800);
try {
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
} catch {
  // Temp directory cleanup is best-effort.
}

if (failure) {
  console.error(`VS Code Webview smoke failed: ${failure.message ?? failure}`);
  process.exitCode = 1;
} else if (timedOut) {
  console.error("VS Code Webview smoke timed out");
  process.exitCode = 1;
} else {
  console.log("VS Code Webview smoke passed");
}
