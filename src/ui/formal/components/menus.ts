export interface MenuActionItem {
  kind: "item";
  label: string;
  role?: "menuitem" | "menuitemcheckbox" | "menuitemradio";
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  onSelect: () => void;
}

export interface MenuSeparator {
  kind: "separator";
}

export type MenuItem = MenuActionItem | MenuSeparator;

export interface OpenMenuOptions {
  anchor: HTMLElement;
  label: string;
  items: readonly MenuItem[];
  /** Called after the menu closes. */
  onClose?: () => void;
}

/**
 * Small anchored menu used by the "more" and high-miss split buttons. It is
 * rendered in the document body so the bottom panel cannot clip it.
 */
export class MenuController {
  private element: HTMLElement | null = null;
  private currentAnchor: HTMLElement | null = null;
  private onClose: (() => void) | undefined;
  private readonly ownerDocument: Document;

  constructor(ownerDocument: Document) {
    this.ownerDocument = ownerDocument;
    this.ownerDocument.addEventListener("pointerdown", this.handlePointerDown, true);
  }

  get isOpen(): boolean {
    return this.element !== null;
  }

  get anchor(): HTMLElement | null {
    return this.currentAnchor;
  }

  open(options: OpenMenuOptions): void {
    this.close();

    const menu = this.ownerDocument.createElement("div");
    menu.className = "formal-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", options.label);

    for (const item of options.items) {
      if (item.kind === "separator") {
        const separator = this.ownerDocument.createElement("div");
        separator.className = "menu-separator";
        separator.setAttribute("role", "separator");
        menu.append(separator);
        continue;
      }

      const button = this.ownerDocument.createElement("button");
      button.type = "button";
      button.className = "menu-item";
      if (item.danger) {
        button.classList.add("danger");
      }
      const role = item.role ?? "menuitem";
      button.setAttribute("role", role);
      if (role === "menuitemcheckbox" || role === "menuitemradio") {
        button.setAttribute("aria-checked", String(Boolean(item.checked)));
      }
      if (item.disabled) {
        button.disabled = true;
      }

      const check = this.ownerDocument.createElement("span");
      check.className = "menu-check";
      check.setAttribute("aria-hidden", "true");
      check.textContent = item.checked ? "✓" : "";
      const text = this.ownerDocument.createElement("span");
      text.className = "menu-label";
      text.textContent = item.label;
      button.append(check, text);

      button.addEventListener("click", () => {
        this.close();
        if (!item.disabled) {
          item.onSelect();
        }
      });
      menu.append(button);
    }

    menu.addEventListener("keydown", this.handleKeyDown);
    this.ownerDocument.body.append(menu);
    this.element = menu;
    this.currentAnchor = options.anchor;
    this.onClose = options.onClose;
    options.anchor.setAttribute("aria-expanded", "true");

    this.position(options.anchor, menu);
    const first = menu.querySelector<HTMLButtonElement>(
      ".menu-item:not(:disabled)",
    );
    first?.focus({ preventScroll: true });
  }

  close(): void {
    if (!this.element) {
      return;
    }
    const oldElement = this.element;
    this.element = null;
    this.currentAnchor?.setAttribute("aria-expanded", "false");
    this.currentAnchor = null;
    oldElement.remove();
    const onClose = this.onClose;
    this.onClose = undefined;
    onClose?.();
  }

  dispose(): void {
    this.close();
    this.ownerDocument.removeEventListener(
      "pointerdown",
      this.handlePointerDown,
      true,
    );
  }

  private position(anchor: HTMLElement, menu: HTMLElement): void {
    const anchorRect = anchor.getBoundingClientRect();
    const view = this.ownerDocument.defaultView;
    const viewportWidth = view?.innerWidth ?? 0;
    const viewportHeight = view?.innerHeight ?? 0;
    const menuRect = menu.getBoundingClientRect();

    let left = anchorRect.left;
    if (left + menuRect.width > viewportWidth - 4) {
      left = viewportWidth - menuRect.width - 4;
    }
    left = Math.max(4, left);

    let top = anchorRect.top - menuRect.height - 4;
    if (top < 4) {
      top = Math.min(anchorRect.bottom + 4, viewportHeight - menuRect.height - 4);
      top = Math.max(4, top);
    }
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (!this.element) {
      return;
    }
    const target = event.target;
    if (target instanceof Node) {
      if (this.element.contains(target)) {
        return;
      }
      const anchor = this.currentAnchor;
      if (anchor && (anchor === target || anchor.contains(target))) {
        return;
      }
    }
    this.close();
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.element) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      this.close();
      return;
    }
    if (event.key === "Tab") {
      this.close();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
      return;
    }
    event.preventDefault();
    const items = Array.from(
      this.element.querySelectorAll<HTMLButtonElement>(".menu-item:not(:disabled)"),
    );
    if (items.length === 0) {
      return;
    }
    const currentIndex = items.indexOf(this.ownerDocument.activeElement as HTMLButtonElement);
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex =
      currentIndex === -1
        ? 0
        : (currentIndex + delta + items.length) % items.length;
    items[nextIndex]?.focus({ preventScroll: true });
  };
}
