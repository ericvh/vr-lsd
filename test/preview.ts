// Runs the claude.ai preview page with a stand-in for the page's Claude and dictation features.
// Run `npm run build:preview` first.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { FOREST } from "./replies.ts";

const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? "/usr/bin/google-chrome",
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"],
});
try {
  const page = await browser.newPage({ viewport: { width: 720, height: 600 } });
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // Serve three.js from the installed copy, by the exact file name the page asks for.
  await page.route("https://cdn.jsdelivr.net/npm/three@0.187.0/**", async (r) => {
    const file = new URL(r.request().url()).pathname.replace("/npm/three@0.187.0/", "node_modules/three/");
    await r.fulfill({ contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: await readFile(file) });
  });
  const html = await readFile("dist-preview/index.html");
  await page.route("https://preview.test/", (r) => r.fulfill({ contentType: "text/html", body: html }));
  const viewer = await readFile("dist-preview/viewer.html");
  await page.route("https://preview.test/viewer.html", (r) => r.fulfill({ contentType: "text/html", body: viewer }));
  await page.addInitScript((reply) => {
    const w = window as any;
    let final: any;
    w.claude = {
      use: async (name: string) =>
        name === "downloads"
          ? { save: async ({ filename, data }: any) => (w.saved = { filename, html: await data.text() }) }
          : name === "sample"
          ? async (input: string, { onText }: any) => {
              w.sent = input;
              onText({ text: "Thinking..." });
              for (let i = 200; i < reply.length; i += 200) onText({ text: reply.slice(0, i) });
              return { text: reply, truncated: false };
            }
          : { start: async () => {}, onPartial() {}, onFinal: (f: any) => (final = f), stop: async () => final({ text: "a glowing forest" }) },
    };
  }, FOREST);
  await page.goto("https://preview.test/");
  await page.locator("#talk").waitFor();
  await page.locator("#talk").click();
  await page.waitForFunction(() => document.getElementById("status")!.textContent!.includes("is growing"));
  assert.match(await page.evaluate(() => (window as any).sent), /They just said:\n"a glowing forest"$/);
  assert.match((await page.textContent("#log"))!, /4 changes/);
  assert.match((await page.textContent("#spent"))!, /^Last: roughly [\d,]+ tokens\. Total: roughly [\d,]+ tokens$/);
  assert.match((await page.textContent("#fine-print"))!, /estimates/);
  assert.doesNotMatch((await page.textContent("#usage"))!, /\$/);
  await page.click("#share");
  await page.waitForFunction(() => document.getElementById("status")!.textContent!.includes("Saved a view-only copy"));
  const saved = await page.evaluate(() => (window as any).saved);
  assert.match(saved.filename, /\.html$/);
  assert.match(saved.html, /id="world">\{"version":1/);
  await page.click("#spent");
  await page.waitForTimeout(300);
  if (process.argv[2]) await page.screenshot({ path: `${process.argv[2]}/13-preview-usage.png` });
  assert.deepEqual(errors, []);
  console.log("Preview checks passed.");
} finally {
  await browser.close();
}
