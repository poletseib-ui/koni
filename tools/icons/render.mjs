// KONI · Genera els PNG de la icona amb Chrome sense finestra.
// Ús: node tools/icons/render.mjs
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const chrome = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const full = readFileSync(join(root, "tools/icons/koni-icon.svg"), "utf8");
const rounded = readFileSync(join(root, "web/icons/favicon.svg"), "utf8");
const work = mkdtempSync(join(tmpdir(), "koni-icons-"));

const outputs = [
  ["icon-192.png", 192, rounded],
  ["icon-512.png", 512, rounded],
  ["icon-maskable-512.png", 512, full],
  ["apple-touch-icon.png", 180, full],
];

for (const [name, size, svg] of outputs) {
  const html = join(work, `${name}.html`);
  writeFileSync(html, `<!doctype html><html><body style="margin:0;background:transparent">${svg.replace("<svg ", `<svg width="${size}" height="${size}" `)}</body></html>`);
  execFileSync(chrome, [
    "--headless=new", "--disable-gpu", "--hide-scrollbars", `--user-data-dir=${join(work, "profile")}`,
    "--default-background-color=00000000", `--window-size=${size},${size}`,
    `--screenshot=${join(root, "web/icons", name)}`, pathToFileURL(html).href,
  ], { stdio: "ignore" });
  console.log(`web/icons/${name}`);
}
