import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const codeExe =
  process.env.VSCODE_EXE ??
  "C:\\Users\\Administrator\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe";

if (!fs.existsSync(codeExe)) {
  throw new Error(`VS Code executable not found: ${codeExe}`);
}

const kernels = (process.env.VSCODE_SMOKE_KERNELS ?? "next,legacy")
  .split(",")
  .map((entry) => entry.trim())
  .filter(Boolean);

for (const kernel of kernels) {
  if (kernel !== "next" && kernel !== "legacy") {
    throw new Error(`Unsupported kernel for smoke: ${kernel}`);
  }
}

async function runKernel(kernel) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `input-stack-vscode-${kernel}-`));
  const userDataDir = path.join(base, "user-data");
  const extensionsDir = path.join(base, "extensions");
  const workspaceDir = path.join(base, "workspace");
  const settingsDir = path.join(userDataDir, "User");
  fs.mkdirSync(settingsDir, { recursive: true });
  fs.mkdirSync(extensionsDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.writeFileSync(
    path.join(settingsDir, "settings.json"),
    JSON.stringify(
      {
        "textCreationInputStack.kernel": kernel,
        "textCreationInputStack.configPath": "",
        "workbench.startupEditor": "none",
        "security.workspace.trust.enabled": false,
        "files.autoSave": "off",
        "update.mode": "none",
        "telemetry.telemetryLevel": "off",
        "extensions.autoUpdate": false,
      },
      null,
      2,
    ),
  );

  const args = [
    `--user-data-dir=${userDataDir}`,
    `--extensions-dir=${extensionsDir}`,
    `--extensionDevelopmentPath=${repoRoot}`,
    `--extensionTestsPath=${path.join(repoRoot, "scripts", "vscode-smoke-runner.cjs")}`,
    "--disable-extensions",
    "--disable-workspace-trust",
    "--disable-updates",
    "--disable-gpu",
    "--skip-welcome",
    "--skip-release-notes",
    "--new-window",
    workspaceDir,
  ];

  console.log(`Launching VS Code extension-host smoke (${kernel})...`);
  const childEnv = { ...process.env };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  delete childEnv.VSCODE_DEV;
  childEnv.INPUT_STACK_SMOKE_KERNEL = kernel;

  const child = spawn(codeExe, args, {
    stdio: "inherit",
    windowsHide: true,
    env: childEnv,
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, 90000);

  const exitCode = await new Promise((resolve) => {
    child.on("error", (error) => {
      console.error(error);
      resolve(1);
    });
    child.on("close", (code) => resolve(code ?? 1));
  });
  clearTimeout(timer);

  try {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // VS Code may still hold a lock briefly; the temp directory is disposable.
  }

  if (timedOut) {
    console.error(`VS Code extension-host smoke timed out (${kernel})`);
    return 1;
  }
  if (exitCode !== 0) {
    console.error(`VS Code extension-host smoke failed (${kernel}, exit ${exitCode})`);
    return 1;
  }
  console.log(`VS Code extension-host smoke passed (${kernel})`);
  return 0;
}

let failed = false;
for (const kernel of kernels) {
  const code = await runKernel(kernel);
  if (code !== 0) {
    failed = true;
    break;
  }
}

process.exitCode = failed ? 1 : 0;
