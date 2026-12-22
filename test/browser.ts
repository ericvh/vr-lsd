// Runs the built page in a real browser with an emulated headset, a pretend microphone and a stand-in for Claude.
// Run `npm run build` first. Usage: node test/browser.ts [screenshot folder] [screen | headset | looks | walking]
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { chromium } from "playwright-core";
import { createApp } from "../server/app.ts";
import { fakeClaude } from "./fake-claude.ts";
import { CASTLE, FOREST, NIGHT } from "./replies.ts";

const shots = process.argv[2];
async function host(thinkingMs = 0, lineMs = 0) {
  const claude = await fakeClaude((prompt) => {
    const said = prompt.slice(prompt.lastIndexOf("They just said:"));
    if (said.includes("fail")) return { text: FOREST.slice(0, 1200), stop: "refusal" };
    return { text: said.includes("night") ? NIGHT : said.includes("castle") ? CASTLE : FOREST };
  }, thinkingMs, lineMs);
  const app = createApp(claude.client, "secret");
  await new Promise<void>((ok) => app.listen(0, "127.0.0.1", ok));
  app.unref();
  return { claude, url: `http://127.0.0.1:${(app.address() as AddressInfo).port}/#secret` };
}
const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? "/usr/bin/google-chrome",
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"],
});
const errors: string[] = [];
const open = async () => {
  const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !m.location().url.includes("favicon") && errors.push(m.text()));
  return page;
};
const shoot = async (page: Awaited<ReturnType<typeof open>>, name: string) => {
  if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`), timeout: 10_000 });
};
const status = (page: Awaited<ReturnType<typeof open>>, text: string) =>
  page
    .waitForFunction((t) => document.getElementById("status")!.textContent!.includes(t), text, { timeout: 10_000 })
    .catch(async () => {
      const seen = await page.evaluate(() => `${document.getElementById("status")!.textContent}\n${document.getElementById("log")!.textContent}`);
      throw new Error(`Waited for "${text}" but saw: ${seen}\n${errors.join("\n")}`);
    });

/** On a screen: click a spot, type, change the sky, then make a request that fails halfway. */
async function onScreen() {
  const { claude, url } = await host(1500, 1200);
  const page = await open();
  await page.goto(url);
  await page.waitForFunction(() => document.getElementById("log")!.textContent!.includes("picture "));
  assert.doesNotMatch((await page.textContent("#log"))!, /(ground|sky) 0,0,0/);
  await shoot(page, "1-empty");
  await page.mouse.click(40, 215);
  await page.fill("#said", "put a glowing forest over there");
  await page.click("#make");
  await status(page, "Claude is thinking");
  assert.ok(await page.isVisible("#bar"));
  await page.waitForTimeout(500);
  await shoot(page, "6-working");
  await status(page, "Sketching");
  await page.waitForTimeout(700);
  await shoot(page, "8-sketch");
  await status(page, "glowing forest is growing");
  assert.ok(await page.isHidden("#bar"));
  assert.equal(await page.textContent("#elapsed"), "");
  assert.match(claude.requests[0]!.messages[0].content, /They are pointing at \[/);
  await page.waitForTimeout(2500);
  await shoot(page, "2-forest");
  await page.fill("#said", "make it night");
  await page.click("#make");
  await status(page, "Night has fallen");
  await page.waitForTimeout(500);
  await shoot(page, "3-night");
  await page.fill("#said", "fail please");
  await page.click("#make");
  await status(page, "Nothing was changed");
  await page.fill("#said", "put a glowing forest over there again");
  await page.click("#make");
  await status(page, "glowing forest is growing");
  const world = JSON.parse(claude.requests[3]!.messages[0].content.split("\n")[1]);
  // 3,000 read and 1,500 written each time, at $0.0344. The declined one counts too.
  assert.equal(await page.textContent("#spent"), "Last: 4,500 tokens, about $0.034. Total: 18,000 tokens, about $0.138");
  assert.equal(await page.locator("#requests tr").count(), 6);
  await page.click("#spent");
  await page.waitForTimeout(300);
  await shoot(page, "12-usage");
  assert.equal(world.things.length, 2, "the failed request must leave nothing behind");
}

/** In an emulated headset: enter, hold the trigger, speak, let go. */
async function inHeadset() {
  const { claude, url } = await host(2000);
  const vr = await open();
  await vr.addInitScript({ path: "node_modules/iwer/build/iwer.min.js" });
  await vr.addInitScript(() => {
    const w = window as any;
    w.headset = new w.IWER.XRDevice(w.IWER.metaQuest3);
    w.headset.installRuntime({ forceInstall: true });
    w.SpeechRecognition = class {
      start() {
        w.mic = this;
        setTimeout(() => (this as any).onstart?.());
      }
      stop() {
        setTimeout(() => (this as any).onend?.());
      }
    };
    w.hear = (...results: [string, boolean][]) =>
      w.mic.onresult({ results: results.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })) });
  });
  await vr.goto(url);
  await vr.click("#enter");
  await status(vr, "Look at a spot");
  await shoot(vr, "5-headset-empty");
  const before = claude.requests.length;
  await vr.evaluate(() => {
    const w = window as any;
    w.hear(["chatting to someone else", true]);
    w.headset.controllers.right.position.set(0.2, 1.3, -0.3);
    w.headset.controllers.right.quaternion.set(-0.06, 0, 0, 0.998);
    w.headset.controllers.right.updateButtonValue("trigger", 1);
  });
  await status(vr, "Listening");
  await vr.evaluate(() => (window as any).hear(["chatting to someone else", true], ["put a glowing", false]));
  await status(vr, "put a glowing");
  await vr.evaluate(() => {
    const w = window as any;
    w.headset.controllers.right.updateButtonValue("trigger", 0);
    setTimeout(() => w.hear(["chatting to someone else", true], ["put a glowing forest over there", true]), 200);
  });
  await status(vr, "Claude is thinking");
  await vr.waitForTimeout(400);
  await shoot(vr, "7-headset-working");
  await status(vr, "glowing forest is growing");
  assert.equal(claude.requests.length, before + 1);
  const prompt: string = claude.requests.at(-1)!.messages[0].content;
  assert.match(prompt, /"put a glowing forest over there"/);
  assert.doesNotMatch(prompt, /chatting/);
  assert.match(prompt, /pointing at \[/);
  await vr.waitForTimeout(2500);
  await shoot(vr, "4-headset");
  console.log(await vr.textContent("#log"));
  await vr.evaluate(() => (window as any).headset.activeSession?.end());
  await vr.waitForFunction(() => !(document.getElementById("enter") as HTMLButtonElement).disabled);
}

/** Walk with the keys, check that typing does not walk, and that "there" follows where the person is. */
async function walking() {
  const { claude, url } = await host();
  const page = await open();
  await page.goto(url);
  const hold = async (key: string, ms: number) => {
    await page.keyboard.down(key);
    await page.waitForTimeout(ms);
    await page.keyboard.up(key);
    await page.waitForTimeout(500);
  };
  const ask = async (said: string) => {
    const n = claude.requests.length;
    await page.keyboard.press("Enter");
    await page.keyboard.type(said);
    await page.keyboard.press("Enter");
    await status(page, "Night has fallen");
    await page.waitForFunction(() => document.getElementById("elapsed")!.textContent === "");
    assert.equal(claude.requests.length, n + 1);
    const prompt: string = claude.requests[n]!.messages[0].content;
    assert.ok(prompt.endsWith(JSON.stringify(said)), "the whole request must reach the box");
    return { at: JSON.parse(prompt.match(/stand at (\[.*?\])/)![1]!) as number[], facing: JSON.parse(prompt.match(/direction (\[.*?\])/)![1]!) as number[], prompt };
  };
  await page.mouse.click(40, 215);
  const start = await ask("dawdle was sad at night");
  assert.deepEqual(start.at, [0, 0, 0]);
  assert.match(start.prompt, /pointing at/);
  const still = await ask("still night");
  assert.deepEqual(still.at, [0, 0, 0], "typing must not walk");
  await hold("w", 1000);
  const ahead = await ask("night again");
  assert.ok(ahead.at[2]! < -1.5 && Math.abs(ahead.at[0]!) < 0.2, `walked to ${ahead.at}`);
  await hold("d", 800);
  const right = await ask("night right");
  assert.ok(right.at[0]! > 1, `stepped to ${right.at}`);
  await hold("ArrowRight", 1850);
  const turned = await ask("night behind");
  assert.ok(turned.facing[2]! > 0.5, `faces ${turned.facing}`);
  assert.match(turned.prompt, /not pointing at anything/);
  await page.mouse.click(40, 215);
  const spot = JSON.parse((await ask("night there")).prompt.match(/pointing at (\[.*?\])/)![1]!) as number[];
  assert.ok(spot[2]! > turned.at[2]!, "a new spot must be ahead of where they now face");
  await shoot(page, "10-walked");
  await page.keyboard.down("Shift");
  await hold("w", 9000);
  await page.keyboard.up("Shift");
  await shoot(page, "11-far");
  assert.ok((await ask("night far away")).at[2]! > 20, "running must cover ground");
}

/** The same castle in each look, chosen from the menu without asking Claude again. */
async function looks() {
  const { claude, url } = await host();
  const page = await open();
  await page.goto(url);
  await page.fill("#said", "a castle");
  await page.click("#make");
  await status(page, "A castle stands ahead");
  for (const look of ["cartoon", "wireframe", "realistic"]) {
    await page.selectOption("#look", look);
    await page.waitForTimeout(2500);
    await shoot(page, `9-${look}`);
  }
  assert.equal(claude.requests.length, 1);
  assert.doesNotMatch((await page.textContent("#log"))!, /drawing problem/);
}

try {
  const only = process.argv[3];
  // One at a time: software drawing is slow, and sharing it makes the timing unreliable.
  for (const [name, check] of Object.entries({ screen: onScreen, headset: inHeadset, looks, walking })) {
    if (!only || only === name) await check();
  }
  assert.deepEqual(errors, []);
  console.log("Browser checks passed.");
} finally {
  await browser.close();
}
process.exit(0);
