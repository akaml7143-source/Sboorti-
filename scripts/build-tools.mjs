import { build } from "esbuild";
import { copyFile, mkdir, readdir } from "node:fs/promises";

await mkdir("www", { recursive: true });
await build({ entryPoints: ["src/pdf-tools.js"], bundle: true, format: "iife", globalName: "PDFToolsBundle", target: ["es2022"], platform: "browser", outfile: "www/pdf-tools.js", minify: true, sourcemap: false });
await copyFile("node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs", "www/pdf.worker.min.mjs");

const fontConfigs = [
  ["@fontsource/amiri", "naskh"],
  ["@fontsource/aref-ruqaa-ink", "ruqaa"],
  ["@fontsource/katibeh", "thuluth"],
  ["@fontsource-variable/lemonada", "diwani"],
  ["@fontsource/noto-nastaliq-urdu", "nastaliq"],
  ["@fontsource-variable/reem-kufi", "kufi"],
  ["@fontsource/alkalami", "maghribi"]
];
await mkdir("www/fonts", { recursive: true });
await mkdir("www/fonts/licenses", { recursive: true });
for (const [packageName, outputName] of fontConfigs) {
  const packageDirectory = new URL("../node_modules/" + packageName + "/", import.meta.url);
  const fontDirectory = new URL("files/", packageDirectory);
  const candidates = (await readdir(fontDirectory)).filter((name) => name.endsWith(".woff2") && /arabic/i.test(name));
  const selected = candidates.find((name) => /arabic-400-normal/i.test(name)) || candidates.find((name) => /arabic-wght-normal/i.test(name)) || candidates.find((name) => /arabic-400/i.test(name)) || candidates[0];
  if (!selected) throw new Error("No Arabic WOFF2 font found for " + packageName);
  await copyFile(new URL(selected, fontDirectory), "www/fonts/" + outputName + ".woff2");
  const packageEntries = await readdir(packageDirectory);
  const licenseName = packageEntries.find((name) => /^(OFL|LICENSE)/i.test(name) && !name.includes(".map"));
  if (!licenseName) throw new Error("Font license file missing for " + packageName);
  await copyFile(new URL(licenseName, packageDirectory), "www/fonts/licenses/" + outputName + "-" + licenseName);
  console.log("Bundled " + packageName + ": " + selected);
}
console.log("Offline PDF tools and seven Arabic fonts bundled successfully.");
