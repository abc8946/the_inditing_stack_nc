import { chromium } from "playwright-core";

/**
 * V12 business scenarios driven through the real formal webview UI and the
 * StateRuntime state card. Run `pnpm dev`, then `pnpm scenario:v12`.
 * Set V12_UI_URL to test another dev URL.
 */
const base = process.env.V12_UI_URL ?? "http://127.0.0.1:5173";
const browser = await chromium.launch({ channel: "msedge", headless: true });
const errors = [];
let current = "";

function assert(condition, message) {
  if (!condition) {
    throw new Error(`${current}: ${message}`);
  }
}

async function open(query = "?ui=v12", width = 1680) {
  const page = await browser.newPage({ viewport: { width, height: 360 } });
  page.on("pageerror", (error) => errors.push(`${current} pageerror: ${error.message}`));
  await page.goto(`${base}/formal.html${query}`, { waitUntil: "networkidle" });
  await page.locator(".editor-content").click();
  return page;
}

const card = (page) => page.evaluate(() => window.__stateFormalDev.getStateCard());
const wait = (ms = 250) => new Promise((resolve) => setTimeout(resolve, ms));

async function typeText(page, text) {
  await page.keyboard.type(text, { delay: 20 });
  await wait(350);
}

try {
  current = "grapheme-default";
  {
    const page = await open();
    let c = await card(page);
    assert(c.editMode === "character", "default edit mode should be character");
    assert(c.errorMode === "normal", "default error mode should be normal");
    assert(c.backspaceSuite === "character", "default Backspace should be character");
    // A combining mark is part of the same grapheme cluster as its base char.
    await page.keyboard.insertText("e\u0301");
    await wait(350);
    c = await card(page);
    assert(c.text === "e\u0301", `insertText failed: ${JSON.stringify(c.text)}`);
    assert(c.cursor === 2, `cursor should be after combining cluster, got ${c.cursor}`);
    await page.keyboard.press("ArrowLeft");
    await wait(250);
    c = await card(page);
    assert(c.cursor === 0, `ArrowLeft should cross the whole grapheme, got ${c.cursor}`);
    await page.keyboard.press("ArrowRight");
    await wait(200);
    c = await card(page);
    assert(c.cursor === 2, `ArrowRight should cross the whole grapheme, got ${c.cursor}`);
    await page.close();
  }

  current = "character-token-symbol-and-shift";
  {
    const page = await open();
    await typeText(page, "你好，，世界");
    let c = await card(page);
    assert(c.text === "你好，，世界" && c.cursor === 6, "setup failed");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await wait(250);
    c = await card(page);
    assert(c.cursor === 4, `plain char left x2 expected cursor 4, got ${c.cursor}`);
    await page.keyboard.press("Control+ArrowLeft");
    await wait(250);
    c = await card(page);
    assert(c.cursor === 2, `Ctrl+Left should jump over the whole symbol token, got ${c.cursor}`);
    await page.keyboard.press("Control+ArrowRight");
    await wait(250);
    c = await card(page);
    assert(c.cursor === 4, `Ctrl+Right should cross the whole symbol token, got ${c.cursor}`);
    await page.keyboard.press("F2");
    await wait(250);
    c = await card(page);
    assert(c.editMode === "token", "F2 should switch to Token mode");
    await page.keyboard.press("ArrowRight");
    await wait(250);
    c = await card(page);
    // The four tail Han chars are protected single-character tokens in the
    // default normal-mode rule, so the next token starts at offset 5.
    assert(c.cursor === 5, `Token mode plain Right should move to the next protected token, got ${c.cursor}`);
    await page.keyboard.press("Shift+ArrowLeft");
    await wait(250);
    c = await card(page);
    assert(
      c.selectionRange[0] === 4 && c.selectionRange[1] === 5,
      `Shift in Token mode must select exactly one character, got ${JSON.stringify(c.selectionRange)}`,
    );
    await page.close();
  }

  current = "grab-move-and-undo";
  {
    const page = await open();
    await typeText(page, "你好，，世界");
    await page.keyboard.press("Control+ArrowLeft");
    await wait(200);
    await page.keyboard.press("Shift+ArrowLeft");
    await wait(200);
    await page.keyboard.press("Control+Shift+ArrowLeft");
    await wait(350);
    let c = await card(page);
    assert(c.text === "你好世，，界", `grab move expected 你好世，，界, got ${c.text}`);
    assert(c.selectionRange[0] === 2 && c.selectionRange[1] === 3, "selection should follow moved block");
    await page.keyboard.press("Control+z");
    await wait(350);
    c = await card(page);
    assert(c.text === "你好，，世界", "Ctrl+Z should undo grab move");
    await page.close();
  }

  current = "candidate-and-pronoun-undo";
  {
    const page = await open();
    await typeText(page, "张三他");
    let c = await card(page);
    assert(c.matches.length === 2, "expected matches 张三 and 他");
    assert(c.aliasDefault === "他", "initial pronoun should be 他");
    await page.locator(".default-pronoun-btn").click();
    await wait(300);
    c = await card(page);
    assert(c.aliasDefault === "她", "pronoun click should change default to 她");
    assert(c.text === "张三他", "pronoun change must not edit text");
    const anchorBox = await page.locator(".editor-content .tok").first().boundingBox();
    assert(anchorBox, "anchor token has no box");
    await page.mouse.click(anchorBox.x + anchorBox.width / 2, anchorBox.y + anchorBox.height / 2, { button: "right" });
    await wait(200);
    assert((await page.locator(".v12-context-item").innerText()).includes("张叁"), "anchor right-click menu should offer 张叁");
    await page.locator(".v12-context-item", { hasText: "张叁" }).click();
    await wait(350);
    c = await card(page);
    assert(c.text === "张叁他", `anchor right-click expected 张叁他, got ${c.text}`);
    await page.keyboard.press("Control+z");
    await wait(350);
    c = await card(page);
    assert(c.text === "张三他", "undo should restore text after candidate click");
    await page.close();
  }

  current = "high-miss-window-overwrite";
  {
    const page = await open();
    await page.keyboard.press("F3");
    await wait(250);
    await typeText(page, "abcd");
    let c = await card(page);
    assert(c.errorMode === "high" && c.activeFence?.lifecycle === "open", "F3 + typing should open fence");
    await page.keyboard.press("Space");
    await wait(300);
    c = await card(page);
    assert(c.activeFence?.lifecycle === "window", "Space should enter window");
    await page.keyboard.press("ArrowLeft");
    await wait(250);
    c = await card(page);
    assert(c.cursor === 3, `legacy window arrow should move cursor 4→3, got ${c.cursor}`);
    await page.keyboard.press("Control+Backspace");
    await wait(300);
    c = await card(page);
    assert(c.window?.overwriteStarted === true, "Ctrl+Backspace should mark old draft");
    assert(JSON.stringify(c.window?.oldDraftRanges) === JSON.stringify([{ start: 0, end: 3 }]), "old draft should be [0,3]");
    assert(c.text === "abcd" && c.cursor === 0, "old-draft mark must not delete text and should move cursor to start");
    await page.close();
  }

  current = "enter-commit";
  {
    const page = await open();
    await typeText(page, "你好");
    await page.keyboard.press("Enter");
    await wait(500);
    let c = await card(page);
    assert(c.lastCommit?.insertedText === "你好\n", `lastCommit expected 你好\\n, got ${JSON.stringify(c.lastCommit)}`);
    assert(c.commitPending === true, "local preview should hold the commit until the host transaction finishes");
    // The browser harness has no target editor; finishCommit simulates the
    // real StateSessionHost transaction completion (verified separately in
    // pnpm smoke:vscode-webview).
    const finished = await page.evaluate(() => window.__stateFormalDev.client.finishCommit());
    assert(finished === true, "finishCommit should finish the pending local transaction");
    await wait(300);
    c = await card(page);
    assert(c.text === "", "finished commit should clear the frame");
    await page.close();
  }

  current = "backspace-chip-cycle";
  {
    const page = await open();
    let c = await card(page);
    assert(c.backspaceSuite === "character", "initial Backspace chip should be character");
    await page.locator('[data-action="cycle-backspace"]').click();
    await wait(300);
    c = await card(page);
    assert(c.backspaceSuite === "token-boundary", "chip should cycle to Token boundary");
    await page.locator('[data-action="cycle-backspace"]').click();
    await wait(300);
    c = await card(page);
    assert(c.backspaceSuite === "character", "chip should cycle back to character");
    await page.close();
  }

  current = "advanced-layout-with-matches";
  {
    const page = await open("?ui=v12&layout=advanced");
    await typeText(page, "张三他");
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
        pronoun: Boolean(document.querySelector(".rl-column .default-pronoun-btn")),
        rows: document.querySelectorAll(".cand-table tbody tr").length,
      };
    });
    assert(metrics.cls === "app adv", "advanced app class missing");
    assert(metrics.app === 154 && metrics.editor === 56 && metrics.bottom === 96, `bad advanced sizes ${JSON.stringify(metrics)}`);
    assert(metrics.rlTop && metrics.pronoun && metrics.rows === 1, `advanced reverse-L/alias candidate missing ${JSON.stringify(metrics)}`);
    await page.close();
  }

  current = "hover-preview-does-not-steal-focus";
  {
    const page = await open();
    await typeText(page, "张三他她");
    await wait(300);
    const hintText = async () =>
      (await page.locator(".v12-inline-hint-float").innerText()).replace(/\s+/g, " ").trim();
    const initialHint = await hintText();
    const before = await card(page);
    assert(before.matches.length >= 3, `expected anchor + two aliases, got ${JSON.stringify(before.matches)}`);
    assert(initialHint === "↗ 他", `focused alias 她 should hint first visible 他, got ${initialHint}`);
    const anchorRect = await page.locator(".editor-content .tok").first().boundingBox();
    assert(anchorRect, "first token has no bounding box");
    await page.mouse.move(anchorRect.x + anchorRect.width / 2, anchorRect.y + anchorRect.height / 2);
    await wait(350);
    assert((await hintText()) === initialHint, `ordinary anchor hover must not show a candidate hint, got ${await hintText()}`);
    // Hover the older alias 他: it previews 她, unlike the focused 她 whose hint is 他.
    const olderAliasRect = await page.locator(".editor-content .tok", { hasText: "他" }).first().boundingBox();
    assert(olderAliasRect, "older alias token has no bounding box");
    await page.mouse.move(olderAliasRect.x + olderAliasRect.width / 2, olderAliasRect.y + olderAliasRect.height / 2);
    await wait(350);
    assert((await hintText()) === "↗ 她", `hovering alias 他 should preview 她, got ${await hintText()}`);
    const during = await card(page);
    assert(during.focusMatchId === before.focusMatchId && during.candidateTargetIndex === before.candidateTargetIndex, "hover must not change focused match or selected candidate");
    await page.mouse.move(6, 6);
    await wait(350);
    assert((await hintText()) === initialHint, "leaving the match should restore the focused hint");
    await page.close();
  }

  current = "candidate-overflow-scrolls-inside-fixed-three-column-row";
  {
    const page = await open();
    const beforeHeight = await page.locator(".cand-pane").evaluate((el) => el.getBoundingClientRect().height);
    await page.evaluate(() => {
      window.__stateFormalDev.client.send({
        type: "set-config",
        config: {
          "zhang,san": { kind: "alias", targets: ["张三", "张叁", "張三", "张参", "张伞"] },
        },
      });
    });
    await wait(300);
    await typeText(page, "张三");
    await wait(350);
    const metrics = await page.evaluate(() => {
      const strip = document.querySelector(".cand-strip");
      const pane = document.querySelector(".cand-pane");
      return {
        count: strip?.querySelectorAll(".cand").length ?? 0,
        scrollWidth: strip?.scrollWidth ?? 0,
        clientWidth: strip?.clientWidth ?? 0,
        scrollLeft: strip?.scrollLeft ?? 0,
        paneHeight: pane?.getBoundingClientRect().height ?? 0,
        rowCount: document.querySelectorAll(".cand-table tbody tr").length,
      };
    });
    assert(metrics.count === 4 && metrics.rowCount === 1, `expected 4 non-self candidates in one row, got ${JSON.stringify(metrics)}`);
    assert(metrics.scrollWidth > metrics.clientWidth, `4th+ candidates should overflow horizontally: ${JSON.stringify(metrics)}`);
    assert(metrics.paneHeight === beforeHeight, "candidate overflow must not change pane height");
    await page.evaluate(() => {
      const strip = document.querySelector(".cand-strip");
      if (strip) strip.scrollLeft = strip.scrollWidth;
    });
    await wait(150);
    const afterScroll = await page.locator(".cand-strip").evaluate((el) => ({ scrollLeft: el.scrollLeft, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    assert(afterScroll.scrollLeft > 0, "candidate strip should scroll horizontally to reveal 4th+ candidates");
    // The 4th candidate is reachable and still directly replaces the match.
    await page.locator(".cand", { hasText: "张参" }).click();
    await wait(350);
    const c = await card(page);
    assert(c.text === "张参", `4th candidate click expected 张参, got ${c.text}`);
    await page.close();
  }

  current = "responsive-panel-widths-on-1920-desktop";
  {
    // On the actual 1920x1080 display with the left file view expanded, the
    // webview is narrower than the screen. The default case is roughly
    // 1920 - activity bar (~48) - default sidebar (~300) = ~1572px; allow the
    // sidebar to be enlarged substantially while still supporting >=960px.
    for (const layout of ["novice", "advanced"]) {
      for (const width of [1572, 1400, 1240, 960]) {
        const page = await open(`?ui=v12&layout=${layout}`, width);
        await typeText(page, "张三他");
        const m = await page.evaluate(() => {
          const app = document.querySelector(".app");
          const btn = document.querySelector(".default-pronoun-btn");
          const pane = document.querySelector(".cand-pane");
          const bottom = document.querySelector(".bottom-row");
          const invert = document.querySelector(".v12-invert-btn");
          return {
            innerWidth,
            docScrollWidth: document.documentElement.scrollWidth,
            appHeight: app?.getBoundingClientRect().height ?? 0,
            appRight: app?.getBoundingClientRect().right ?? 0,
            buttonRight: btn?.getBoundingClientRect().right ?? 0,
            paneWidth: pane?.getBoundingClientRect().width ?? 0,
            bottomHeight: bottom?.getBoundingClientRect().height ?? 0,
            invertRight: invert?.getBoundingClientRect().right ?? 0,
          };
        });
        const expectedHeight = layout === "novice" ? 200 : 154;
        assert(m.docScrollWidth <= width, `${layout}@${width}: document horizontally overflows (${m.docScrollWidth})`);
        assert(m.appHeight === expectedHeight, `${layout}@${width}: app height expected ${expectedHeight}, got ${m.appHeight}`);
        assert(m.appRight <= width && m.buttonRight <= width && m.invertRight > 0 && m.invertRight <= width, `${layout}@${width}: controls clip outside the webview (${JSON.stringify(m)})`);
        assert(m.paneWidth >= Math.floor((width - 36) * 0.36), `${layout}@${width}: candidate pane collapsed`);
        assert(m.bottomHeight === (layout === "novice" ? 112 : 96), `${layout}@${width}: bottom row height changed to ${m.bottomHeight}`);
        await page.close();
      }
    }
  }

  current = "token-underlines-visible-inside-56px-editor-band";
  {
    const page = await open();
    await page.keyboard.press("F2");
    await wait(220);
    await typeText(page, "你好你好，再见");
    const m = await page.evaluate(() => {
      const host = document.querySelector(".v12-editor-host")?.getBoundingClientRect();
      const tok = document.querySelector(".editor-content .tok");
      const prot = document.querySelector(".editor-content .tok.protected");
      const gap = document.querySelector(".editor-content .gap");
      const hint = document.querySelector(".v12-inline-hint-float");
      const style = (el) => (el ? getComputedStyle(el) : null);
      const rect = (el) => (el ? el.getBoundingClientRect() : null);
      return {
        hostBottom: host?.bottom ?? 0,
        tokBottom: rect(tok)?.bottom ?? 0,
        gapBottom: rect(gap)?.bottom ?? 0,
        protBottom: rect(prot)?.bottom ?? 0,
        tokBorderWidth: style(tok)?.borderBottomWidth,
        tokBorderStyle: style(tok)?.borderBottomStyle,
        protBorderStyle: style(prot)?.borderBottomStyle,
        gapBorderWidth: style(gap)?.borderBottomWidth,
        tokAfterDisplay: tok ? getComputedStyle(tok, "::after").display : null,
        hintDisplay: style(hint)?.display,
      };
    });
    assert(m.tokBorderWidth === "2px" && m.tokBorderStyle === "solid", `word underline CSS missing: ${JSON.stringify(m)}`);
    assert(m.tokAfterDisplay === "none", `legacy tok::after underline must be disabled, got ${m.tokAfterDisplay}`);
    assert(m.protBorderStyle === "dashed", `protected underline should be dashed: ${JSON.stringify(m)}`);
    assert(m.gapBorderWidth === "2px", `symbol underline CSS missing: ${JSON.stringify(m)}`);
    assert(m.tokBottom <= m.hostBottom && m.gapBottom <= m.hostBottom && m.protBottom <= m.hostBottom, `underlines clip outside 56px editor band: ${JSON.stringify(m)}`);
    assert(m.hintDisplay === "none", `hidden inline hint should not render an empty bubble: ${JSON.stringify(m)}`);
    await page.close();
  }

  current = "high-miss-open-vs-window-state-display";
  {
    const page = await open();
    await page.keyboard.press("F3");
    await wait(250);
    await typeText(page, "abcd");
    let m = await page.evaluate(() => {
      const openUnderlay = document.querySelector(".underlay-box.fence.open");
      const editor = document.querySelector(".editor-content");
      return {
        topBadge: document.querySelector(".v12-state-badge.open")?.textContent ?? null,
        paneBadge: document.querySelector(".v12-fence-badge.open")?.textContent ?? null,
        openUnderlay: Boolean(openUnderlay),
        openImage: openUnderlay ? getComputedStyle(openUnderlay).backgroundImage : null,
        caret: editor ? getComputedStyle(editor).caretColor : null,
      };
    });
    assert(m.topBadge?.includes("开放期") && m.paneBadge?.includes("开放期"), `open-fence badge missing: ${JSON.stringify(m)}`);
    assert(m.openUnderlay, "open fence underlay missing");
    assert(m.openImage === "none", `open fence should be a flat tint, got backgroundImage=${m.openImage}`);
    assert(m.caret === "rgb(185, 60, 55)", `fence caret should be red, got ${m.caret}`);

    await page.keyboard.press("Space");
    await wait(300);
    m = await page.evaluate(() => {
      const windowUnderlay = document.querySelector(".underlay-box.fence.window");
      const openUnderlay = document.querySelector(".underlay-box.fence.open");
      return {
        topBadge: document.querySelector(".v12-state-badge.window")?.textContent ?? null,
        paneBadge: document.querySelector(".v12-fence-badge.window")?.textContent ?? null,
        openUnderlay: Boolean(openUnderlay),
        windowUnderlay: Boolean(windowUnderlay),
        windowImage: windowUnderlay ? getComputedStyle(windowUnderlay).backgroundImage : null,
      };
    });
    assert(m.topBadge?.includes("窗口期") && m.paneBadge?.includes("窗口期"), `window badge missing: ${JSON.stringify(m)}`);
    assert(m.windowUnderlay && !m.openUnderlay, `window underlay should replace open underlay: ${JSON.stringify(m)}`);
    assert(m.windowImage?.includes("repeating-linear-gradient"), `window fence should show diagonal hatch, got ${m.windowImage}`);
    await page.close();
  }

  current = "backspace-inversion-button-swaps-ctrl-backspace-in-window";
  {
    // Inverted plain Backspace takes over the window old-draft trigger.
    const page = await open();
    await page.keyboard.press("F3");
    await wait(220);
    await typeText(page, "abcd");
    await page.keyboard.press("Space");
    await wait(300);
    await page.locator(".v12-invert-btn").click();
    await wait(300);
    let c = await card(page);
    assert(c.backspaceInverted === true, `inversion setting should update: ${JSON.stringify(c)}`);
    await page.keyboard.press("Backspace");
    await wait(300);
    c = await card(page);
    assert(c.text === "abcd", "inverted Backspace must mark old draft without deleting");
    assert(c.window?.overwriteStarted === true, `inverted Backspace should start old-draft overwrite: ${JSON.stringify(c.window)}`);
    assert(JSON.stringify(c.window?.oldDraftRanges) === JSON.stringify([{ start: 0, end: 4 }]), `inverted Backspace old draft range: ${JSON.stringify(c.window?.oldDraftRanges)}`);
    await page.close();

    // Inverted Ctrl+Backspace acts as ordinary character Backspace.
    const second = await open();
    await second.keyboard.press("F3");
    await wait(220);
    await typeText(second, "abcd");
    await second.keyboard.press("Space");
    await wait(300);
    await second.locator(".v12-invert-btn").click();
    await wait(300);
    await second.keyboard.press("Control+Backspace");
    await wait(300);
    c = await card(second);
    assert(c.text === "abc", `inverted Ctrl+Backspace should delete one character, got ${JSON.stringify(c.text)}`);
    assert(c.window?.overwriteStarted === false, "inverted Ctrl+Backspace must not start old-draft overwrite");
    await second.close();
  }

  current = "red-cue-for-high-miss-and-inversion-and-layout-toggle";
  {
    const page = await open();
    const colors = await page.evaluate(() => {
      const invert = document.querySelector(".v12-invert-btn");
      const high = [...document.querySelectorAll(".seg-item")].find((el) => el.textContent === "高谬");
      const s = invert ? getComputedStyle(invert) : null;
      return { invertBorder: s?.borderTopColor ?? "", invertColor: s?.color ?? "", highColor: high ? getComputedStyle(high).color : "" };
    });
    assert(colors.invertBorder.includes("223, 102, 97"), `inversion button should have the red cue: ${JSON.stringify(colors)}`);
    assert(colors.highColor.includes("223") || colors.highColor.includes("255"), `high-miss label should be red-tinted: ${JSON.stringify(colors)}`);
    await page.locator(".seg-item.high-red").click();
    await wait(300);
    const highActive = await page.evaluate(() => {
      const high = document.querySelector(".seg-item.high-red");
      const invert = document.querySelector(".v12-invert-btn");
      return { highShadow: high ? getComputedStyle(high).boxShadow : "", highColor: high ? getComputedStyle(high).color : "", invertBg: invert ? getComputedStyle(invert).backgroundColor : "" };
    });
    assert(highActive.highShadow.includes("223, 102, 97"), `active high-miss should be red: ${JSON.stringify(highActive)}`);
    await page.locator(".v12-invert-btn").click();
    await wait(300);
    const invertActive = await page.locator(".v12-invert-btn").evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, border: s.borderTopColor, text: el.textContent };
    });
    assert(invertActive.bg.includes("223, 102, 97") && invertActive.text.includes("开"), `active inversion button should be red and read 开: ${JSON.stringify(invertActive)}`);

    // Mode toggle is available in advanced and switches back to novice.
    const layoutToggle = page.locator(".v12-layout-btn:visible");
    assert((await layoutToggle.innerText()).includes("进阶模式"), "novice should expose an advanced-mode button");
    await layoutToggle.click();
    await wait(350);
    assert((await page.locator(".app").getAttribute("class")) === "app adv", "layout toggle should enter advanced mode");
    assert((await layoutToggle.innerText()).includes("新手模式"), "advanced should expose a back-to-novice button");
    await layoutToggle.click();
    await wait(350);
    assert((await page.locator(".app").getAttribute("class")) === "app novice", "layout toggle should return to novice mode");
    assert((await layoutToggle.innerText()).includes("进阶模式"), "novice should again expose an advanced-mode button");
    await page.close();
  }

  current = "tab-replacement-focus-model-and-self-exclusion";
  {
    const page = await open();
    await typeText(page, "张三他");
    const candTexts = (await page.locator(".cand .word").allInnerTexts()).map((text) => text.trim());
    assert(!candTexts.includes("他") && !candTexts.includes("张三"), `queue must not show self: ${JSON.stringify(candTexts)}`);
    const activeInfo = () =>
      page.evaluate(() => {
        const el = document.activeElement;
        return el
          ? {
              tag: el.tagName,
              cls: el.className,
              action: el.getAttribute("data-action"),
              value: el.getAttribute("data-value"),
              match: el.getAttribute("data-match"),
              text: (el.textContent || "").trim(),
            }
          : null;
      });
    // From editor content: Tab 1 = edit mode radiogroup (one stop), Tab 2 =
    // error mode radiogroup (one stop), Tab 3 = fixed replace entry.
    await page.keyboard.press("Tab");
    let a = await activeInfo();
    assert(a?.action === "set-edit-mode" && a.cls.includes("seg-item"), `Tab1 should be edit-mode group: ${JSON.stringify(a)}`);
    await page.keyboard.press("Tab");
    a = await activeInfo();
    assert(a?.action === "set-error-mode" && a.cls.includes("seg-item"), `Tab2 should be error-mode group: ${JSON.stringify(a)}`);
    await page.keyboard.press("Tab");
    a = await activeInfo();
    assert(a?.action === "open-replace-panel", `Tab3 should be replace entry: ${JSON.stringify(a)}`);
    // Pressing Enter on the entry hands focus to the replacement panel.
    await page.keyboard.press("Enter");
    await wait(250);
    a = await activeInfo();
    assert(a?.action === "choose-candidate" && a.cls.includes("cand"), `Enter should hand focus to a candidate: ${JSON.stringify(a)}`);
    // Tab moves only inside the replacement panel.
    const firstMatch = a.match;
    await page.keyboard.press("Tab");
    await wait(150);
    a = await activeInfo();
    assert(a?.action === "choose-candidate" && a.cls.includes("cand"), `Tab in panel should stay on candidates: ${JSON.stringify(a)}`);
    // Backspace removes the focused candidate row, not text/config.
    await page.keyboard.press("Backspace");
    await wait(350);
    let c = await card(page);
    assert(c.text === "张三他", "Backspace in panel must not edit frame text");
    assert(c.matches.length === 1, `Backspace should remove one match entry, got ${c.matches.length}`);
    a = await activeInfo();
    assert(a?.cls.includes("cand-pane"), `empty replacement panel should keep focus: ${JSON.stringify(a)}`);
    assert(c.matches.every((match) => match.text === "张三"), "only the ordinary anchor should remain");
    // Esc exits the now-empty replacement panel.
    await page.keyboard.press("Escape");
    await wait(200);
    a = await activeInfo();
    assert(a?.tag === "DIV" && a.cls.includes("editor-content"), `Esc should exit empty replace panel: ${JSON.stringify(a)}`);
    assert((await page.locator(".cand-pane.replace-panel-active").count()) === 0, "replace panel active outline should clear on Esc");
    // Add a fresh alias occurrence; panel Enter on its candidate replaces it.
    await page.locator(".editor-content").click();
    await page.keyboard.type("他", { delay: 20 });
    await wait(350);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await wait(200);
    a = await activeInfo();
    assert(a?.action === "choose-candidate" && a.cls.includes("cand"), `panel should open with a fresh alias candidate: ${JSON.stringify(a)}`);
    const targetText = a?.text?.replace(/^[0-9]+/, "") ?? "";
    assert(targetText.length > 0, "no focused alias candidate to choose");
    await page.keyboard.press("Enter");
    await wait(350);
    c = await card(page);
    assert(c.text.endsWith(targetText) && c.text !== "张三他他", `Enter on alias candidate should replace the focused alias, got ${c.text}`);
    a = await activeInfo();
    assert(a?.tag === "DIV" && a.cls.includes("editor-content"), `focus should return to editor after replace: ${JSON.stringify(a)}`);
    // Esc exit path on the alias candidate panel.
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await wait(200);
    a = await activeInfo();
    assert(a?.action === "choose-candidate", `panel should open for Esc test: ${JSON.stringify(a)}`);
    await page.keyboard.press("Escape");
    await wait(250);
    a = await activeInfo();
    assert(a?.tag === "DIV" && a.cls.includes("editor-content"), `Esc should exit replace panel to editor: ${JSON.stringify(a)}`);
    assert((await page.locator(".cand-pane.replace-panel-active").count()) === 0, "replace panel active outline should clear on Esc");
    await page.close();
  }

  current = "alias-bubble-cycle-suppress-default-and-sortable-drag";
  {
    const page = await open();
    await page.evaluate(() => {
      const client = window.__stateFormalDev.client;
      client.send({
        type: "set-config",
        config: {
          jia: { kind: "alias", targets: ["甲", "乙", "丙"] },
          yi: { kind: "alias", targets: ["义", "一"] },
        },
      });
      client.send({ type: "set-pinned-aliases", aliases: ["jia", "yi"] });
    });
    await wait(300);
    await page.locator(".editor-content").click();
    await typeText(page, "甲");
    const bubbleTexts = () => page.locator(".v12-alias-bubble").allInnerTexts();
    const junk = () => page.evaluate(() => ({
      focusHits: document.querySelectorAll(".underlay-box.hit.focus").length,
      pinned: window.__stateFormalDev.getStateCard().pinnedAliases,
      defaults: window.__stateFormalDev.getStateCard().aliasItems.map((i) => [i.key, i.defaultTarget]),
    }));
    assert(JSON.stringify(await bubbleTexts()) === JSON.stringify(["甲", "义"]), `pinned bubble tray should show default words: ${JSON.stringify(await bubbleTexts())}`);
    let state = await junk();
    assert(state.focusHits === 0, `alias equal to its default must not be focus-highlighted: ${JSON.stringify(state)}`);
    for (const expected of ["乙", "丙", "甲"]) {
      await page.locator('.v12-alias-bubble[data-alias="jia"]').click();
      await wait(300);
      assert((await bubbleTexts())[0] === expected, `bubble click should cycle to ${expected}`);
      state = await junk();
      assert(state.defaults.some(([key, value]) => key === "jia" && value === expected), `defaults should update to ${expected}: ${JSON.stringify(state)}`);
    }
    assert((await junk()).focusHits === 0, "after cycling back to the current text, focus highlight should be suppressed again");
    await page.locator('.v12-alias-bubble[data-alias="jia"]').click();
    await wait(300);
    assert((await junk()).focusHits === 1, "alias different from default should be focus-highlighted");
    // SortableJS drag: move jia below yi; pinned order should follow.
    const first = await page.locator('.v12-alias-bubble[data-alias="jia"]').boundingBox();
    const second = await page.locator('.v12-alias-bubble[data-alias="yi"]').boundingBox();
    await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
    await page.mouse.down();
    await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2 + 6, { steps: 4 });
    await page.mouse.move(second.x + second.width / 2, second.y + second.height / 2 + 12, { steps: 10 });
    await page.mouse.up();
    await wait(450);
    assert(JSON.stringify(await bubbleTexts()) === JSON.stringify(["义", "乙"]), `drag should reorder bubbles: ${JSON.stringify(await bubbleTexts())}`);
    assert(JSON.stringify((await junk()).pinned) === JSON.stringify(["yi", "jia"]), `drag should persist order in runtime: ${JSON.stringify((await junk()).pinned)}`);
    await page.close();
  }

  current = "ordinary-anchors-highlight-homophones-and-right-click-replace";
  {
    const page = await open();
    await page.evaluate(() => {
      window.__stateFormalDev.client.send({
        type: "set-config",
        config: {
          replacements: ["_张三", "_李四", "_王五"],
          aliases: { _他: ["他", "她", "它"] },
        },
      });
    });
    await wait(300);
    await page.locator(".editor-content").click();
    await typeText(page, "张叁李肆他");
    await wait(350);
    let c = await card(page);
    assert(c.text === "张叁李肆他", `anchor setup failed: ${c.text}`);
    assert((await page.locator(".underlay-box.hit.anchor").count()) >= 2, "homophone anchor groups should be highlighted");
    const aliasCandTexts = (await page.locator(".cand .word").allInnerTexts()).map((text) => text.trim());
    assert(JSON.stringify(aliasCandTexts) === JSON.stringify(["她", "它"]), `candidate pane should only show alias candidates, got ${JSON.stringify(aliasCandTexts)}`);
    // Right-click the first homophone group 张叁 → replace with anchor 张三.
    let box = await page.locator(".editor-content .tok").first().boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
    await wait(200);
    assert((await page.locator(".v12-context-title").innerText()).includes("锚点替换"), "anchor context menu title missing");
    assert((await page.locator(".v12-context-menu").innerText()).includes("替换为「张三」"), "anchor menu should offer 张三");
    await page.locator(".v12-context-item", { hasText: "张三" }).click();
    await wait(350);
    c = await card(page);
    assert(c.text === "张三李肆他", `right-click anchor replace failed: ${c.text}`);
    // Right-click 李肆 → replace with anchor 李四.
    box = await page.locator(".editor-content .tok").nth(2).boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
    await wait(200);
    await page.locator(".v12-context-item", { hasText: "李四" }).click();
    await wait(350);
    c = await card(page);
    assert(c.text === "张三李四他", `second right-click anchor replace failed: ${c.text}`);
    await page.close();
  }

  assert(errors.length === 0, `page errors: ${errors.join(" | ")}`);
  console.log("V12 scenario E2E passed (18 scenario families)");
} finally {
  await browser.close();
}
