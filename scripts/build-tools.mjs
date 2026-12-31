import { build } from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";

await mkdir("www", { recursive: true });
await build({
  entryPoints: ["src/pdf-tools.js"],
  bundle: true,
  format: "iife",
  globalName: "PDFToolsBundle",
  target: ["es2022"],
  platform: "browser",
  outfile: "www/pdf-tools.js",
  minify: true,
  sourcemap: false
});
await copyFile(
  "node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs",
  "www/pdf.worker.min.mjs"
);
console.log("Offline PDF tools bundled successfully.");
