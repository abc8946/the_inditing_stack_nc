const assert = require("node:assert/strict");
const vscode = require("vscode");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, label, timeout = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await predicate()) {
      return;
    }
    await delay(40);
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function run() {
  const expectedKernel = process.env.INPUT_STACK_SMOKE_KERNEL ?? "next";
  const extension = vscode.extensions.getExtension("local.text-creation-input-stack");
  assert.ok(extension, "development extension is discoverable");

  const api = await extension.activate();
  assert.equal(
    api.kernel,
    expectedKernel,
    "kernel selection follows textCreationInputStack.kernel",
  );
  assert.ok(api.host, "host bridge is exported");
  if (expectedKernel === "next") {
    assert.ok(api.runtime, "StateRuntime is exported");
    assert.equal(api.session, undefined, "legacy session is not created for next kernel");
    assert.equal(api.runtime.settings.editMode, "character");
    assert.equal(api.runtime.settings.errorMode, "normal");
    assert.equal(api.runtime.settings.backspaceSuite, "character");
  } else {
    assert.ok(api.session, "InputStackSession is exported");
    assert.equal(api.runtime, undefined, "StateRuntime is not created for legacy kernel");
  }

  const commands = await vscode.commands.getCommands(true);
  assert.ok(commands.includes("textCreationInputStack.open"), "open command is registered");
  assert.ok(
    commands.includes("textCreationInputStack.openEnglish"),
    "openEnglish command is registered",
  );
  assert.ok(
    commands.includes("textCreationInputStack.openSettings"),
    "openSettings command is registered",
  );

  // A real target editor in the VS Code host.
  const document = await vscode.workspace.openTextDocument({
    content: "",
    language: "plaintext",
  });
  const editor = await vscode.window.showTextDocument(document);
  editor.selection = new vscode.Selection(
    new vscode.Position(0, 0),
    new vscode.Position(0, 0),
  );
  await delay(120);
  assert.ok(api.targetTracker.resolve(), "VS Code host resolves the real target editor");

  const normalizeEol = () => document.getText().replace(/\r\n?/g, "\n");
  api.host.receiveMessage({ type: "ready" });
  api.host.receiveMessage({
    type: "command",
    command: { type: "adopt-text", text: "你好", start: 2, end: 2 },
  });

  if (expectedKernel === "next") {
    const runtime = api.runtime;
    await waitFor(() => runtime.text === "你好", "native adopt reaches StateRuntime");

    // A clean normal tail commits in one Enter through the host transaction.
    api.host.receiveMessage({ type: "command", command: { type: "press-enter" } });
    await waitFor(
      () => normalizeEol() === "你好\n",
      "target editor receives the committed frame from one Enter",
    );
    await waitFor(() => runtime.text === "", "frame clears after commit");
    assert.equal(runtime.commitPending, false);
    assert.equal(runtime.lastCommit?.insertedText, "你好\n");
    const afterFirst = api.targetTracker.resolve();
    assert.equal(
      afterFirst?.selection.start.line,
      1,
      "cursor follows the inserted newline to line 1 (even when the document uses CRLF)",
    );
    assert.equal(afterFirst?.selection.start.character, 0);

    // Plain/Shift Up/Down pass-through to the target editor (V12 host
    // forwarding). The input frame is untouched; only the target selection
    // moves via native cursor commands.
    api.host.receiveMessage({
      type: "move-target-cursor",
      direction: -1,
      select: false,
    });
    await waitFor(
      () => api.targetTracker.resolve()?.selection.active.line === 0,
      "Up pass-through moves target cursor to previous line",
    );
    api.host.receiveMessage({
      type: "move-target-cursor",
      direction: 1,
      select: true,
    });
    await waitFor(
      () => {
        const selection = api.targetTracker.resolve()?.selection;
        return Boolean(selection && selection.start.line === 0 && selection.end.line === 1);
      },
      "Shift+Down pass-through extends target selection",
    );
    // Restore the remembered target selection for the next commit case.
    const targetEditor = api.targetTracker.resolve()?.editor;
    assert.ok(targetEditor, "target editor resolves after cursor pass-through");
    targetEditor.selection = new vscode.Selection(
      new vscode.Position(1, 0),
      new vscode.Position(1, 0),
    );
    await delay(120);

    // Second out-of-stack: the target cursor must follow the inserted newline
    // so the next commit appends on the next line instead of piling blank lines.
    api.host.receiveMessage({ type: "ready" });
    api.host.receiveMessage({
      type: "command",
      command: { type: "adopt-text", text: "世界", start: 2, end: 2 },
    });
    await waitFor(() => runtime.text === "世界", "second native adopt reaches StateRuntime");
    api.host.receiveMessage({ type: "command", command: { type: "press-enter" } });
    await waitFor(
      () => normalizeEol() === "你好\n世界\n",
      "second one-Enter commit appends on the next line",
    );
    await waitFor(() => runtime.text === "", "second frame clears after commit");
    const afterSecond = api.targetTracker.resolve();
    assert.equal(
      afterSecond?.selection.start.line,
      2,
      "cursor follows the second inserted newline to line 2",
    );
    assert.equal(afterSecond?.selection.start.character, 0);

    // Empty frame Enter commits a pure newline through the host transaction.
    api.host.receiveMessage({ type: "command", command: { type: "press-enter" } });
    await waitFor(
      () => normalizeEol() === "你好\n世界\n\n",
      "empty frame Enter writes a newline to the target editor",
    );
    await waitFor(() => runtime.commitPending === false, "empty newline transaction finishes");
    assert.equal(runtime.lastCommit?.text, "");
    assert.equal(runtime.lastCommit?.insertedText, "\n");
    const afterEmpty = api.targetTracker.resolve();
    assert.equal(afterEmpty?.selection.start.line, 3, "cursor follows the empty newline to line 3");
    assert.equal(afterEmpty?.selection.start.character, 0);

    // The debug copy action must use the real VS Code clipboard, not the
    // Webview iframe clipboard that fails inside VS Code.
    api.host.receiveMessage({ type: "copy-state-card" });
    let copiedCard = null;
    await waitFor(async () => {
      const clipboardText = await vscode.env.clipboard.readText();
      if (!clipboardText.trimStart().startsWith("{")) {
        return false;
      }
      try {
        const parsed = JSON.parse(clipboardText);
        if (parsed.kernel !== "next" || parsed.mode !== "T") {
          return false;
        }
        copiedCard = parsed;
        return true;
      } catch {
        return false;
      }
    }, "host clipboard receives the debug state card");
    assert.equal(copiedCard.text, "");
    assert.equal(copiedCard.canCommitOnEnter, true);
    assert.ok(Array.isArray(copiedCard.display?.tokens), "copied card includes display projection");
    assert.ok(Array.isArray(copiedCard.containers), "copied card includes containers");
  } else {
    const session = api.session;
    await waitFor(
      () => session.getState().text === "你好",
      "native adopt reaches InputStackSession",
    );

    // The legacy kernel commits directly on frame-end Enter.
    api.host.receiveMessage({ type: "command", command: { type: "press-enter" } });
    await waitFor(
      () => normalizeEol() === "你好\n",
      "legacy target editor receives the committed frame",
    );
    await waitFor(() => session.getState().text === "", "legacy frame clears after commit");
  }

  console.log(`VS Code extension-host smoke passed (${expectedKernel})`);
}

module.exports = { run };
