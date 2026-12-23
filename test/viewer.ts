// Makes a shared copy in the real page, then opens it the way someone it was sent to would.
// Run `npm run build` first. Usage: node test/viewer.ts [screenshot folder] [copy | walking | headset | hostile]
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { chromium, type Page } from "playwright-core";
import { askClaude } from "../shared/ask-claude.ts";
import { createApp } from "../server/app.ts";
import { emptyWorld, WorldSchema, type World } from "../shared/world.ts";
import { fillViewer } from "../web/share.ts";
import { fakeClaude } from "./fake-claude.ts";
import { FOREST } from "./replies.ts";

const shots = process.argv[2];
const shoot = async (page: Page, name: string) => {
  const picture = await page.screenshot(shots ? { path: path.join(shots, `${name}.png`) } : {});
  return picture.toString("base64");
};
/** Takes pictures until two in a row match. */
async function settle(page: Page, name: string) {
  let last = "";
  for (let i = 0; i < 30; i++) {
    const next = await shoot(page, name);
    if (next === last) return next;
    last = next;
    await page.waitForTimeout(250);
  }
  throw new Error(`${name} never stopped moving`);
}
const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? "/usr/bin/google-chrome",
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"],
});
const errors: string[] = [];
const watch = (page: Page) => {
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !m.location().url.includes("favicon") && errors.push(m.text()));
  return page;
};

/** A plain file host with nothing else on it, like the one a shared copy would live on. */
async function host(html: string) {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  server.unref();
  return { asked, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` };
}
const worldIn = (html: string) => JSON.parse(html.match(/<script type="application\/json" id="world">(.*?)<\/script>/)![1]!);

/** Nothing moves by itself here, so any difference between two pictures is the person moving. */
const still: World = WorldSchema.parse({
  ...emptyWorld(),
  sky: { ...emptyWorld().sky, stars: 0 },
  things: [
    { id: "tower", name: "tower", at: [0, 0, -9], parts: [{ shape: "box", size: [2, 5, 2], at: [0, 2.5, 0], color: "#cc5544" }] },
    {
      id: "lamp", name: "lamp", at: [-3, 0, -8], parts: [
        { shape: "turned", outline: [[0, 0], [0.6, 0], [0.2, 0.3], [0.2, 1], [0, 1]], smooth: true, metal: 1, color: "#b5803a" },
        { shape: "tube", path: [[0.2, 1, 0], [0.7, 1.6, 0], [0, 2.4, 0]], width: 0.1, ring: 4, color: "#b5803a" },
        { shape: "cutout", outline: [[-0.4, 0], [0.4, 0], [0, 0.8]], holes: [[[-0.1, 0.2], [0.1, 0.2], [0, 0.4]]], at: [0, 2.4, 0], color: "#ffcc66" },
      ],
    },
  ],
});
/** Things grow into place when a world opens. */
const grown = 4000;

async function makeACopy(): Promise<string> {
  const claude = await fakeClaude(() => ({ text: FOREST }), 1500);
  const app = createApp(askClaude(claude.client), "secret");
  await new Promise<void>((ok) => app.listen(0, "127.0.0.1", ok));
  app.unref();
  const page = watch(await browser.newPage({ viewport: { width: 640, height: 400 } }));
  await page.goto(`http://127.0.0.1:${(app.address() as AddressInfo).port}/#secret`);
  const says = (text: string) => page.waitForFunction((t) => document.getElementById("status")!.textContent!.includes(t), text);
  await page.click("#share");
  await says("Make something first");
  await page.fill("#said", "put a glowing forest over there");
  await page.click("#make");
  await says("Thinking");
  await page.click("#share");
  await says("glowing forest is growing");
  const saving = page.waitForEvent("download");
  await page.click("#share");
  const file = await saving;
  await says("Saved a view-only copy");
  await shoot(page, "14-share");
  assert.match(file.suggestedFilename(), /^world-[\d-]+\.html$/);
  const html = await readFile(await file.path(), "utf8");
  if (shots) await file.saveAs(path.join(shots, "shared-world.html"));
  await page.close();
  return html;
}

async function lookAround(html: string) {
  for (const secret of ["secret", "put a glowing forest", "/api/speak", "anthropic", "SpeechRecognition"]) {
    assert.ok(!html.includes(secret), `the copy must not contain "${secret}"`);
  }
  assert.ok(worldIn(html).things.length > 0);
  const { asked, url } = await host(html);
  const page = watch(await browser.newPage({ viewport: { width: 1000, height: 640 } }));
  await page.goto(url);
  await page.waitForTimeout(grown);
  await shoot(page, "15-shared");
  assert.equal(await page.locator("input, select, form").count(), 0, "there must be nothing to edit with");
  assert.ok(await page.isHidden("#caption"));
  assert.deepEqual(asked, ["GET /"], "the copy must ask its host for nothing more");
  assert.deepEqual(errors, []);
  // Even code run inside the page cannot reach Claude or its own host.
  for (const to of ["https://api.anthropic.com/v1/messages", `${url}api/speak`]) {
    assert.equal(await page.evaluate((u) => fetch(u, { method: "POST" }).then(() => "sent", () => "refused"), to), "refused");
  }
  assert.ok(errors.length && errors.every((e) => /Content Security Policy|Refused|violates/.test(e)), errors.join("\n"));
  errors.length = 0;
  assert.deepEqual(asked, ["GET /"]);
  await page.close();
}

async function walkAndLook(template: string) {
  const { url } = await host(fillViewer(template, still));
  const page = watch(await browser.newPage({ viewport: { width: 640, height: 400 } }));
  await page.goto(url);
  await page.waitForTimeout(grown);
  const start = await settle(page, "16-tower");
  await page.mouse.click(320, 200);
  await page.waitForTimeout(500);
  assert.ok((await shoot(page, "16-tower")) === start, "a click must not change anything");
  await page.keyboard.down("w");
  await page.waitForTimeout(1200);
  await page.keyboard.up("w");
  const walked = await settle(page, "17-walked");
  assert.ok(walked !== start, "W must walk");
  await page.mouse.move(320, 200);
  await page.mouse.down();
  await page.mouse.move(420, 220);
  await page.mouse.up();
  assert.ok((await settle(page, "18-looked")) !== walked, "dragging must look around");
  await page.close();
}

async function inHeadset(template: string) {
  const { url } = await host(fillViewer(template, still));
  const page = watch(await browser.newPage({ viewport: { width: 640, height: 400 } }));
  await page.addInitScript({ path: "node_modules/iwer/build/iwer.min.js" });
  await page.addInitScript(() => {
    const w = window as any;
    w.headset = new w.IWER.XRDevice(w.IWER.metaQuest3);
    w.headset.installRuntime({ forceInstall: true });
  });
  await page.goto(url);
  await page.click("#enter");
  await page.waitForTimeout(grown);
  const pinch = async (ms: number) => {
    await page.evaluate(() => (window as any).headset.controllers.right.updateButtonValue("trigger", 1));
    await page.waitForTimeout(ms);
    await page.evaluate(() => (window as any).headset.controllers.right.updateButtonValue("trigger", 0));
  };
  await shoot(page, "19-headset-hint");
  await pinch(200);
  const start = await settle(page, "20-headset"); // settling also shows that letting go stops the walk
  await pinch(1500);
  assert.ok((await settle(page, "21-headset-walked")) !== start, "holding must walk");
  await page.evaluate(() => (window as any).headset.activeSession?.end());
  await page.waitForFunction(() => !(document.getElementById("enter") as HTMLButtonElement).disabled);
  await page.close();
}

/** A world is only ever data, whatever its text says. */
async function hostile(template: string) {
  const name = `</script><script>window.bad=1</script><img src=x onerror="window.bad=1">$&`;
  const { url } = await host(fillViewer(template, { ...still, name, key: "sk-ant-oops" } as World));
  const page = watch(await browser.newPage({ viewport: { width: 640, height: 400 } }));
  const response = await page.goto(url);
  assert.doesNotMatch(await response!.text(), /sk-ant-oops/);
  assert.equal(await page.textContent("#name"), name);
  assert.equal(await page.evaluate(() => (window as any).bad), undefined);
  await page.close();
}

try {
  const template = await readFile("dist/viewer.html", "utf8");
  const parts = { copy: async () => lookAround(await makeACopy()), walking: () => walkAndLook(template), headset: () => inHeadset(template), hostile: () => hostile(template) };
  for (const [name, check] of Object.entries(parts)) if (!process.argv[3] || process.argv[3] === name) await check();
  assert.deepEqual(errors, []);
  console.log("Shared copy checks passed.");
} finally {
  await browser.close();
}
process.exit(0);
