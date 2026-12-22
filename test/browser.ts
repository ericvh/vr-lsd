// Runs the built page in a real browser with an emulated headset, a pretend microphone and a stand-in for Claude.
// Run `npm run build` first. Usage: node test/browser.ts [screenshot folder] [screen | headset | looks | walking | key | signin | blender]
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { chromium } from "playwright-core";
import { askClaude } from "../shared/ask-claude.ts";
import { fakeChat } from "./fake-chat.ts";
import { createApp } from "../server/app.ts";
import { findBlender, openWorkshop } from "../server/workshop.ts";
import { fakeClaude } from "./fake-claude.ts";
import { CASTLE, FOREST, NIGHT, OAK } from "./replies.ts";
import { tinyModel } from "./tiny-model.ts";

const shots = process.argv[2];
async function host(thinkingMs = 0, lineMs = 0) {
  const claude = await fakeClaude((prompt) => {
    const said = prompt.slice(prompt.lastIndexOf("They just said:"));
    if (said.includes("fail")) return { text: FOREST.slice(0, 1200), stop: "refusal" };
    // Another tree, which is not one that the page already has.
    if (said.includes("second")) return { text: OAK.replace('"seed":7', '"seed":99') };
    return { text: said.includes("night") ? NIGHT : said.includes("castle") ? CASTLE : said.includes("oak") ? OAK : FOREST };
  }, thinkingMs, lineMs);
  const app = createApp(askClaude(claude.client), "secret");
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
  await status(page, "Thinking");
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
  await status(vr, "Thinking");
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

/** No server passcode: choose an AI, enter a key, build, reload, and remove the key. */
async function ownKey() {
  const { claude, url } = await host();
  const chat = await fakeChat(() => ({ text: FOREST }));
  const site = url.replace("#secret", "");
  const page = await open();
  await page.route("https://api.anthropic.com/**", async (route) => {
    const sent = route.request();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (sent.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (sent.headers().authorization !== "Bearer sk-good") return route.fulfill({ status: 401, headers, json: { type: "error", error: { type: "authentication_error", message: "no" } } });
    if (sent.url().includes("/v1/models")) return route.fulfill({ headers, json: { data: [{ id: "claude-opus-5-6" }] } });
    const reply = await fetch(claude.client.baseURL + "/v1/messages?beta=true", { method: "POST", body: sent.postData() });
    return route.fulfill({ headers: { ...headers, "content-type": "text/event-stream" }, body: await reply.text() });
  });
  const choose = (who: string) => page.click(`#ai-choices [value="${who}"]`);
  const closed = () => page.waitForSelector("#ai:not([open])", { state: "attached" });
  const title = (text: string) => page.waitForFunction((t) => document.getElementById("ai-title")!.textContent!.includes(t), text);
  // The steps open by themselves once, can be skipped, and come back when something is asked for.
  await page.goto(site);
  await page.waitForSelector("#ai[open]");
  await shoot(page, "14-pick");
  assert.equal(await page.locator('#ai-choices [value="server"]').count(), 0);
  assert.equal(await page.textContent("#ai-cancel"), "Just look around");
  await page.click("#ai-cancel");
  await closed();
  await page.reload();
  await page.waitForFunction(() => document.getElementById("log")!.textContent!.includes("no AI chosen"));
  assert.equal(await page.locator("#ai[open]").count(), 0);
  await page.fill("#said", "put a glowing forest over there");
  await page.click("#make");
  await page.waitForSelector("#ai[open]");
  await choose("claude");
  assert.match((await page.getAttribute("#ai-keys", "href"))!, /^https:\/\/platform\.claude\.com/);
  await page.fill("#ai-key", "sk-bad");
  await page.click("#ai-next");
  await page.waitForFunction(() => document.getElementById("ai-problem")!.textContent!.includes("did not accept"));
  errors.splice(0, errors.length, ...errors.filter((e) => !e.includes("401"))); // the browser reports the refused key itself
  await shoot(page, "15-key");
  await page.fill("#ai-key", "sk-good");
  await page.click("#ai-next");
  await title("Choose a model");
  assert.equal(await page.inputValue("#ai-model"), "claude-opus-5-6");
  await shoot(page, "16-model");
  await page.click("#ai-next");
  await closed();
  await status(page, "Ready.");
  assert.equal(await page.textContent("#ai-open"), "AI: Claude");
  await page.fill("#said", "put a glowing forest over there");
  await page.click("#make");
  await status(page, "glowing forest is growing");
  assert.match((await page.textContent("#spent"))!, /4,500 tokens, about \$0\.034/);
  // Their own server, chosen beside the Claude key.
  await page.click("#ai-open");
  await choose("own");
  await page.fill("#ai-url", chat.url.replace("/v1", "/")); // the /v1 is easy to leave out
  await shoot(page, "17-own-server");
  await page.click("#ai-next");
  await title("Choose a model");
  assert.equal(await page.inputValue("#ai-model"), "");
  await page.selectOption("#ai-model", "small");
  await page.click("#ai-next");
  await closed();
  await page.fill("#said", "another forest");
  await page.click("#make");
  await page.waitForFunction(() => document.querySelectorAll("#requests tr").length === 4);
  assert.equal(chat.requests[0]!.model, "small");
  assert.equal(chat.requests[0]!.authorization, undefined);
  assert.equal(claude.requests.length, 1);
  assert.doesNotMatch(chat.requests[0]!.messages[1].content, /sk-good/);
  assert.doesNotMatch((await page.textContent("#log"))!, /sk-good/);
  await page.reload();
  assert.equal(await page.textContent("#ai-open"), "AI: Your server");
  await page.click("#ai-open");
  await choose("claude"); // already connected, so it goes straight to the models
  await title("Choose a model");
  await page.click("#ai-back");
  assert.equal(await page.inputValue("#ai-key"), "sk-good");
  await page.click("#ai-forget");
  assert.equal(await page.inputValue("#ai-key"), "");
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })), /sk-good/);
  chat.close();
}

/** Signing in to OpenRouter leaves the page and comes back, with the world still there. */
async function signIn() {
  const { url } = await host();
  const site = url.replace("#secret", "");
  const page = await open();
  let challenge = "";
  let refuse = true;
  const sent: Record<string, any>[] = [];
  await page.route("https://openrouter.ai/**", async (route) => {
    const request = route.request();
    const to = new URL(request.url());
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (to.pathname === "/auth") {
      assert.equal(to.searchParams.get("code_challenge_method"), "S256");
      challenge = to.searchParams.get("code_challenge")!;
      const back = to.searchParams.get("callback_url")! + (refuse ? "" : "?code=once");
      return route.fulfill({ contentType: "text/html", body: `<a id="back" href="${back}">Back</a>` });
    }
    if (to.pathname === "/api/v1/auth/keys") {
      const body = request.postDataJSON();
      assert.equal(body.code, "once");
      assert.equal(createHash("sha256").update(body.code_verifier).digest("base64url"), challenge);
      return route.fulfill({ headers, json: { key: "sk-or-new" } });
    }
    assert.equal(request.headers().authorization, "Bearer sk-or-new");
    if (to.pathname === "/api/v1/key") return route.fulfill({ headers, json: { data: {} } });
    if (to.pathname === "/api/v1/models") return route.fulfill({ headers, json: { data: [{ id: "acme/image-1" }, { id: "acme/one" }, { id: "acme/one:batch" }, { id: "anthropic/claude-opus-5.6" }] } });
    sent.push(request.postDataJSON());
    const chunks = [{ choices: [{ delta: { content: CASTLE }, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500, cost: 0.0123 } }];
    return route.fulfill({ headers: { ...headers, "content-type": "text/event-stream" }, body: chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n" });
  });
  await page.goto(site);
  await page.click('#ai-choices [value="openrouter"]');
  await shoot(page, "18-sign-in");
  await page.click("#ai-signin");
  await page.click("#back"); // without agreeing
  await page.waitForFunction(() => document.getElementById("ai-problem")!.textContent!.includes("not finished"));
  refuse = false;
  await page.click("#ai-signin");
  await page.click("#back");
  await page.waitForFunction(() => document.getElementById("ai-title")!.textContent!.includes("Choose a model"));
  assert.equal(page.url(), site);
  assert.equal(await page.inputValue("#ai-model"), "anthropic/claude-opus-5.6");
  assert.equal(await page.locator("#ai-model option").count(), 3); // "Choose one" and the two that can answer here
  await page.click("#ai-next");
  await page.fill("#said", "a castle");
  await page.click("#make");
  await status(page, "A castle stands ahead");
  assert.equal(sent[0]!.model, "anthropic/claude-opus-5.6");
  assert.match((await page.textContent("#spent"))!, /\$0\.012/);
  // Signing in again must not lose the castle.
  await page.click("#ai-open");
  await page.click('#ai-choices [value="openrouter"]');
  await page.waitForFunction(() => document.getElementById("ai-title")!.textContent!.includes("Choose a model"));
  await page.click("#ai-back");
  await page.click("#ai-signin");
  await page.click("#back");
  await page.waitForFunction(() => document.getElementById("ai-title")!.textContent!.includes("Choose a model"));
  await page.click("#ai-next");
  await status(page, "Ready. Say or type what should change");
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(sessionStorage)), /verifier|world-aside/);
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

/** Blender runs on another computer than the page. Uses real Blender where there is one. */
async function withBlender() {
  const { claude, url } = await host();
  const real = await findBlender();
  const models = createApp(null, "tools", real ? openWorkshop(real) : { make: async () => tinyModel() });
  await new Promise<void>((ok) => models.listen(0, "127.0.0.1", ok));
  models.unref();
  const { port } = models.address() as AddressInfo;
  const address = `http://127.0.0.1:${port}/`;
  const page = await open();
  const logged = (text: string) => page.waitForFunction((t) => document.getElementById("log")!.textContent!.includes(t), text, { timeout: 60_000 });
  await page.goto(url);
  await page.click("#blender-open");
  await page.fill("#blender-address", address);
  await page.fill("#blender-key", "guess");
  await page.click("#blender-connect");
  await page.waitForFunction(() => document.getElementById("blender-problem")!.textContent!.includes("did not accept"));
  errors.splice(0, errors.length, ...errors.filter((e) => !/40[14]/.test(e))); // the browser reports refusals itself
  await shoot(page, "22-blender");
  await page.fill("#blender-address", `${address}#tools`); // the whole link, as the server prints it
  assert.deepEqual([await page.inputValue("#blender-address"), await page.inputValue("#blender-key")], [address, "tools"]);
  await page.click("#blender-connect");
  await logged("Blender: connected");
  assert.equal(await page.textContent("#blender-open"), "Blender: on");
  await page.selectOption("#look", "realistic");
  await page.fill("#said", "an old oak");
  await page.click("#make");
  await status(page, "old oak spreads");
  assert.match(claude.requests[0]!.messages[0].content, /modeling tool is connected/);
  await logged("Blender: a tree");
  await page.waitForTimeout(700);
  await shoot(page, "23-model-arriving");
  await page.waitForTimeout(3500);
  await shoot(page, "24-model");
  await page.selectOption("#look", "cartoon");
  await page.waitForTimeout(1500);
  await shoot(page, "25-model-cartoon");

  const saving = page.waitForEvent("download");
  await page.click("#share");
  const copy = await readFile(await (await saving).path());
  const site = createServer((_, res) => void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(copy));
  await new Promise<void>((ok) => site.listen(0, "127.0.0.1", ok));
  site.unref();
  const other = await open();
  await other.goto(`http://127.0.0.1:${(site.address() as AddressInfo).port}/`);
  assert.equal(await other.evaluate(() => Object.keys(JSON.parse(document.getElementById("models")!.textContent!)).length), 1);
  await other.waitForTimeout(4000);
  await shoot(other, "26-model-copy");
  assert.ok(await other.isHidden("#caption"));
  await other.close();

  // The server goes away while the page is open: everything carries on in simple shapes.
  models.closeAllConnections();
  await new Promise((ok) => models.close(ok));
  await page.fill("#said", "a second old oak");
  await page.click("#make");
  await logged("cannot be reached");
  assert.equal(await page.textContent("#blender-open"), "Blender");
  const back = () => page.waitForFunction(() => document.getElementById("blender-open")!.textContent === "Blender: on");
  await new Promise<void>((ok) => models.listen(port, "127.0.0.1", ok));
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await back();
  await page.waitForFunction(() => document.getElementById("log")!.textContent!.split("Blender: a tree").length === 3, undefined, { timeout: 60_000 });

  // It is remembered, and used again as soon as it is there.
  models.closeAllConnections();
  await new Promise((ok) => models.close(ok));
  await page.reload();
  await logged("cannot be reached");
  errors.splice(0, errors.length, ...errors.filter((e) => !e.includes("ERR_CONNECTION_REFUSED")));
  await page.fill("#said", "an old oak");
  await page.click("#make");
  await status(page, "old oak spreads");
  assert.doesNotMatch(claude.requests.at(-1)!.messages[0].content, /modeling tool is connected/);
  assert.equal(await page.textContent("#blender-open"), "Blender");
  await page.click("#blender-open");
  assert.match((await page.textContent("#blender-problem"))!, /Not reachable right now/);
  await shoot(page, "27-blender-away");
  await page.click("#blender-close");
  await new Promise<void>((ok) => models.listen(port, "127.0.0.1", ok));
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await back();
}

try {
  const only = process.argv[3];
  // One at a time: software drawing is slow, and sharing it makes the timing unreliable.
  for (const [name, check] of Object.entries({ screen: onScreen, headset: inHeadset, looks, walking, key: ownKey, signin: signIn, blender: withBlender })) {
    if (!only || only === name) await check();
  }
  assert.deepEqual(errors, []);
  console.log("Browser checks passed.");
} finally {
  await browser.close();
}
process.exit(0);
