import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

export const FORMAL_VIEW_ID = "textCreationInputStack.formalView";

export interface FormalViewHost {
  attachView(view: vscode.WebviewView): void;
}

/**
 * Serves the built browser UI as a bottom-panel WebviewView. The bundle is the
 * same formal.html used by the browser development harness; only the bridge
 * selected inside the webview differs.
 */
export class FormalWebviewViewProvider
  implements vscode.WebviewViewProvider, vscode.Disposable
{
  private resolvedView: vscode.WebviewView | null = null;
  private resolvedDistUri: vscode.Uri | null = null;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly host: FormalViewHost,
    private readonly getLayout: () => "novice" | "advanced" = () => "novice",
    private readonly useLegacyUi = false,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    const distUri = vscode.Uri.joinPath(this.extensionUri, "dist");
    this.resolvedView = view;
    this.resolvedDistUri = distUri;
    view.onDidDispose(() => {
      if (this.resolvedView === view) {
        this.resolvedView = null;
        this.resolvedDistUri = null;
      }
    });
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [distUri],
    };
    view.webview.html = this.buildHtml(view.webview, distUri);
    this.host.attachView(view);
  }

  /**
   * Re-read the workspace profile and reload the webview HTML. The host keeps
   * runtime state (text, undo, candidates), so a profile config change only
   * re-renders the V12 shell in its new layout.
   */
  refreshHtml(): void {
    if (this.resolvedView && this.resolvedDistUri) {
      this.resolvedView.webview.html = this.buildHtml(
        this.resolvedView.webview,
        this.resolvedDistUri,
      );
    }
  }

  dispose(): void {
    this.resolvedView = null;
    this.resolvedDistUri = null;
  }

  private buildHtml(webview: vscode.Webview, distUri: vscode.Uri): string {
    const htmlPath = path.join(distUri.fsPath, "formal.html");
    let html: string;
    try {
      html = fs.readFileSync(htmlPath, "utf8");
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return this.errorHtml(`无法读取正式界面资源：${detail}`);
    }

    const assetBase = `${webview.asWebviewUri(
      vscode.Uri.joinPath(distUri, "assets"),
    ).toString()}/`;
    html = html.replaceAll("./assets/", assetBase);
    const layout = this.getLayout() === "advanced" ? "advanced" : "novice";
    html = html.replace(
      '<div id="app"></div>',
      `<div id="app" data-v12-layout="${layout}" data-ui="${this.useLegacyUi ? "legacy" : "v12"}"></div>`,
    );

    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src ${webview.cspSource}`,
      `font-src ${webview.cspSource}`,
    ].join("; ");
    return html.replace(
      "<head>",
      `<head>\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`,
    );
  }

  private errorHtml(message: string): string {
    const escaped = message
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <style>
      body { margin: 0; padding: 16px; background: #1e1e1e; color: #d8d8d8; font: 13px "Microsoft YaHei", sans-serif; }
    </style>
  </head>
  <body>${escaped}</body>
</html>`;
  }
}
