import type { FormalView } from "../../../projection/formalView";
import type { KernelCommand } from "../bridge/kernelClient";
import { MenuController, type MenuItem } from "./menus";

export interface ControlsCallbacks {
  dispatch: (command: KernelCommand) => void;
  focusEditor: () => void;
  copyStateCard?: () => Promise<boolean> | boolean;
  ownerDocument: Document;
  menu?: MenuController;
}

function buttonWithKey(key: string, label: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn";
  const glyph = document.createElement("span");
  glyph.className = "key-glyph";
  glyph.textContent = key;
  button.append(glyph, document.createTextNode(label));
  return button;
}

function plainButton(label: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn";
  button.textContent = label;
  return button;
}

function group(...children: HTMLElement[]): HTMLDivElement {
  const element = document.createElement("div");
  element.className = "btn-group";
  element.append(...children);
  return element;
}

function row(...children: HTMLElement[]): HTMLDivElement {
  const element = document.createElement("div");
  element.className = "btn-row";
  element.append(...children);
  return element;
}

export class ControlsView {
  private view: FormalView | null = null;
  private readonly menu: MenuController;
  private readonly highGroup: HTMLDivElement;
  private readonly highMain: HTMLButtonElement;
  private readonly highArrow: HTMLButtonElement;
  private readonly selectButton: HTMLButtonElement;
  private readonly confirmButton: HTMLButtonElement;
  private readonly persistButton: HTMLButtonElement;
  private readonly enterButton: HTMLButtonElement;
  private readonly moreButton: HTMLButtonElement;
  private readonly dStatus: HTMLSpanElement;
  private readonly dValue: HTMLElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly callbacks: ControlsCallbacks,
  ) {
    this.menu = callbacks.menu ?? new MenuController(callbacks.ownerDocument);

    this.highMain = document.createElement("button");
    this.highMain.type = "button";
    this.highMain.className = "split-main";
    this.highMain.textContent = "高谬模式";

    this.highArrow = document.createElement("button");
    this.highArrow.type = "button";
    this.highArrow.className = "split-arrow";
    this.highArrow.setAttribute("aria-label", "高谬模式选项");
    this.highArrow.setAttribute("aria-haspopup", "menu");
    this.highArrow.setAttribute("aria-expanded", "false");
    this.highArrow.textContent = "▾";

    this.highGroup = document.createElement("div");
    this.highGroup.className = "split-btn";
    this.highGroup.setAttribute("role", "group");
    this.highGroup.setAttribute("aria-label", "高谬模式");
    this.highGroup.append(this.highMain, this.highArrow);

    this.selectButton = buttonWithKey("↑", "选候选");
    this.confirmButton = buttonWithKey("↓", "替换");
    this.persistButton = plainButton("设为全局别名默认");
    this.enterButton = buttonWithKey("Enter", "提交");
    this.moreButton = plainButton("更多 ▾");
    this.moreButton.setAttribute("aria-haspopup", "menu");
    this.moreButton.setAttribute("aria-expanded", "false");

    this.dStatus = document.createElement("span");
    this.dStatus.className = "d-status";
    const dLabel = document.createElement("span");
    dLabel.textContent = "D =";
    this.dValue = document.createElement("strong");
    this.dValue.textContent = "未设置";
    this.dStatus.append(dLabel, this.dValue);

    this.selectButton.addEventListener("click", () => {
      this.run({ type: "select-next-candidate" });
    });
    this.confirmButton.addEventListener("click", () => {
      this.run({ type: "confirm-replacement" });
    });
    this.persistButton.addEventListener("click", () => {
      this.run({ type: "persist-alias-default" });
    });
    this.enterButton.addEventListener("click", () => {
      this.run({ type: "press-enter" });
    });

    this.highMain.addEventListener("click", () => {
      const current = this.view?.state.errorMode ?? "normal";
      this.run({
        type: "set-error-mode",
        mode: current === "high" ? "normal" : "high",
      });
    });
    this.highArrow.addEventListener("click", () => {
      this.toggleMenu(this.highArrow, this.highMenuItems());
    });
    this.moreButton.addEventListener("click", () => {
      this.toggleMenu(this.moreButton, this.moreMenuItems());
    });

    const top = document.createElement("div");
    top.className = "control-top";
    top.append(this.highGroup);

    const leftGroup = group(this.selectButton, this.confirmButton);
    const rightGroup = group(this.persistButton, this.dStatus);
    const bottomLeft = group(this.enterButton);
    const bottomRight = group(this.moreButton);

    root.replaceChildren(
      top,
      row(leftGroup, rightGroup),
      row(bottomLeft, bottomRight),
    );

    root.addEventListener("mousedown", (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest("button")) {
        event.preventDefault();
      }
    });
  }

  render(view: FormalView): void {
    this.view = view;
    const high = view.state.errorMode === "high";
    this.highGroup.classList.toggle("is-filled", high);
    this.highMain.setAttribute("aria-pressed", String(high));
    this.highGroup.setAttribute(
      "aria-label",
      high ? "高谬模式已激活" : "高谬模式未激活",
    );

    const hasFocus = view.queue.length > 0;
    const focus = view.queue[0];
    this.selectButton.disabled = !hasFocus;
    this.confirmButton.disabled = !hasFocus;
    this.persistButton.disabled =
      !focus || focus.match.item.kind !== "alias";
    this.enterButton.disabled = false;

    this.dValue.textContent = view.state.aliasDefault ?? "未设置";
    this.dStatus.title = view.state.aliasDefault
      ? `全局别名默认：${view.state.aliasDefault}`
      : "尚未设置全局别名默认";
  }

  dispose(): void {
    this.menu.dispose();
  }

  private run(command: KernelCommand): void {
    this.menu.close();
    this.callbacks.dispatch(command);
    this.callbacks.focusEditor();
  }

  private toggleMenu(anchor: HTMLElement, items: MenuItem[]): void {
    if (this.menu.isOpen && this.menu.anchor === anchor) {
      this.menu.close();
      return;
    }
    this.menu.open({
      anchor,
      label:
        anchor === this.moreButton ? "更多" : "高谬模式与 Backspace 套件",
      items,
      onClose: () => {
        this.callbacks.focusEditor();
      },
    });
  }

  private highMenuItems(): MenuItem[] {
    const mode = this.view?.state.errorMode ?? "normal";
    const suite = this.view?.state.backspaceSuite ?? "token-boundary";
    return [
      {
        kind: "item",
        label: "低误模式",
        role: "menuitemradio",
        checked: mode === "normal",
        onSelect: () => this.run({ type: "set-error-mode", mode: "normal" }),
      },
      {
        kind: "item",
        label: "高谬模式",
        role: "menuitemradio",
        checked: mode === "high",
        onSelect: () => this.run({ type: "set-error-mode", mode: "high" }),
      },
      { kind: "separator" },
      {
        kind: "item",
        label: "Backspace：Token 边界",
        role: "menuitemradio",
        checked: suite === "token-boundary",
        onSelect: () =>
          this.run({ type: "set-backspace-suite", suite: "token-boundary" }),
      },
      {
        kind: "item",
        label: "Backspace：字符",
        role: "menuitemradio",
        checked: suite === "character",
        onSelect: () =>
          this.run({ type: "set-backspace-suite", suite: "character" }),
      },
      {
        kind: "item",
        label: "Backspace：范围覆写",
        role: "menuitemradio",
        checked: suite === "range-overwrite",
        onSelect: () =>
          this.run({ type: "set-backspace-suite", suite: "range-overwrite" }),
      },
    ];
  }

  private moreMenuItems(): MenuItem[] {
    const state = this.view?.state;
    if (!state) {
      return [];
    }
    return [
      {
        kind: "item",
        label: "按 Token 编辑",
        role: "menuitemradio",
        checked: state.editMode === "token",
        onSelect: () => this.run({ type: "set-edit-mode", mode: "token" }),
      },
      {
        kind: "item",
        label: "按字符编辑",
        role: "menuitemradio",
        checked: state.editMode === "character",
        onSelect: () => this.run({ type: "set-edit-mode", mode: "character" }),
      },
      { kind: "separator" },
      {
        kind: "item",
        label: "提交追加尾随换行",
        role: "menuitemcheckbox",
        checked: state.appendTrailingNewline,
        onSelect: () =>
          this.run({
            type: "set-append-trailing-newline",
            enabled: !state.appendTrailingNewline,
          }),
      },
      { kind: "separator" },
      {
        kind: "item",
        label: "复制状态卡片（调试）",
        onSelect: () => {
          this.copyStateCard();
        },
      },
      {
        kind: "item",
        label: "清空输入帧",
        danger: true,
        onSelect: () => this.run({ type: "clear-frame" }),
      },
    ];
  }

  private copyStateCard(): void {
    this.menu.close();
    const result = this.callbacks.copyStateCard?.();
    if (result === undefined) {
      return;
    }
    void Promise.resolve(result)
      .catch(() => false)
      .then((copied) => {
        this.moreButton.textContent = copied ? "已复制状态 ✓" : "复制失败";
        window.setTimeout(() => {
          this.moreButton.textContent = "更多 ▾";
        }, 1500);
      });
  }
}
