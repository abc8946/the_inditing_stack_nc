import { build } from "esbuild";

await build({
  entryPoints: ["src/extension/extension.ts"],
  outfile: "dist/extension.cjs",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  external: ["vscode"],
  // jsonc-parser's UMD main uses optional AMD-style require calls that the
  // extension host can trip over; prefer its ESM build for bundling.
  mainFields: ["module", "main"],
  sourcemap: true,
  logLevel: "info",
});
