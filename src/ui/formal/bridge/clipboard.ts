/**
 * Best-effort clipboard copy for the browser development page. VS Code's
 * Webview uses the extension-host clipboard instead (see VscodeBridge).
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    const clipboard = navigator.clipboard?.writeText?.(text);
    if (clipboard) {
      const wrote = await Promise.race([
        clipboard.then(() => true).catch(() => false),
        new Promise<boolean>((resolve) => {
          window.setTimeout(() => resolve(false), 600);
        }),
      ]);
      if (wrote) {
        return true;
      }
    }
  } catch {
    // Fall through to the DOM-copy fallback below.
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "-1000px";
  area.style.opacity = "0";
  document.body.append(area);
  area.focus();
  area.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  } finally {
    area.remove();
  }
  return copied;
}
