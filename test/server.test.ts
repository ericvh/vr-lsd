import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { askChat, type AskEvent, type ChatService } from "../shared/ask.ts";
import { askClaude } from "../shared/ask-claude.ts";
import { fakeChat } from "./fake-chat.ts";
import { createApp } from "../server/app.ts";
import { emptyWorld } from "../shared/world.ts";
import { fakeClaude } from "./fake-claude.ts";
import { ReplyReader } from "../shared/reply.ts";
import { countUsage, describeUsage, estimateUsage } from "../shared/usage.ts";
import { FOREST } from "./replies.ts";

const request = (said: string) => ({
  said, world: emptyWorld(), standing: [0, 0, 0], facing: [0, 0, -1], pointing: [2, 0, -17], pointingAt: null, earlier: [],
});

async function setUp(t: test.TestContext) {
  const claude = await fakeClaude((prompt) =>
    prompt.includes("declined") ? { text: "", stop: "refusal" }
    : prompt.includes("broken") ? { text: "", status: 529 }
    : prompt.includes("long") ? { text: FOREST.slice(0, 900), stop: "max_tokens" }
    : prompt.includes("handed over") ? { text: FOREST, usage: { iterations: [
        { type: "message", model: "claude-opus-5-6", input_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 },
        { type: "fallback_message", model: "claude-opus-4-8", input_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 100 },
      ] } }
    : { text: FOREST });
  const app = createApp(askClaude(claude.client), "secret");
  await new Promise<void>((ok) => app.listen(0, "127.0.0.1", ok));
  t.after(() => (app.close(), claude.close()));
  const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const speak = async (body: unknown, passcode = "secret") => {
    const res = await fetch(`${url}/api/speak`, { method: "POST", headers: { "x-passcode": passcode }, body: JSON.stringify(body) });
    return { status: res.status, events: (await res.text()).trim().split("\n").map((l) => JSON.parse(l)) };
  };
  return { url, speak, claude };
}

test("a request reaches Claude and comes back as changes", async (t) => {
  const { speak, claude } = await setUp(t);
  const { status, events } = await speak(request("put a glowing forest over there"));
  assert.equal(status, 200);
  assert.deepEqual(events.map((e) => e.type), ["op", "op", "op", "op", "say", "usage", "done"]);
  const sent = claude.requests[0]!;
  assert.equal(sent.model, "claude-opus-5-6");
  assert.equal(sent.output_config.effort, "low");
  assert.match(sent.messages[0].content, /pointing at \[2,0,-17\]/);
  assert.match(sent.beta, /server-side-fallback/);
});

test("refusals, failures and cut-off replies are reported", async (t) => {
  const { speak } = await setUp(t);
  assert.match((await speak(request("declined"))).events.at(-1).message, /declined/);
  assert.match((await speak(request("broken"))).events.at(-1).message, /529/);
  assert.deepEqual((await speak(request("long"))).events.at(-1), { type: "done", cutShort: true });
});

test("each request reports what it used and about what it cost", async (t) => {
  const { speak } = await setUp(t);
  const usage = async (said: string) => (await speak(request(said))).events.find((e) => e.type === "usage")?.usage;
  const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
  const plain = await usage("a forest");
  assert.deepEqual({ ...plain, cost: 0 }, { read: 3000, cached: 2000, wrote: 1500, cost: 0, estimated: false });
  close(plain.cost, (1000 * 4 + 2000 * 0.2 + 1500 * 20) / 1e6);
  // When a second model takes over, each part is counted at its own price.
  const two = await usage("handed over");
  assert.equal(two.read, 2000);
  close(two.cost, (1000 * 4 + 1000 * 5 + 100 * 25) / 1e6);
  assert.equal((await usage("declined")).wrote, 1500);
  assert.equal(await usage("broken"), undefined);
});

test("unknown prices and guesses are never shown as costs", () => {
  const attempt = { input_tokens: 10, cache_creation_input_tokens: null, cache_read_input_tokens: null, output_tokens: 5 };
  assert.equal(countUsage([attempt], "claude-something-new").cost, null);
  assert.equal(countUsage([attempt], "claude-opus-5-6-20261201").cost, countUsage([attempt], "claude-opus-5-6").cost);
  assert.equal(describeUsage(estimateUsage("x".repeat(9000), "y".repeat(3000))), "roughly 4,000 tokens");
});

const collect = async (service: Partial<ChatService> & { url: string }, said = "a forest") => {
  const ask = askChat({ name: "Other AI", key: "k", model: "gpt-6.2-sol", effort: "low", priced: true, ...service });
  const events: AskEvent[] = [];
  for await (const event of ask(request(said) as never, new AbortController().signal)) events.push(event);
  return events;
};

test("other AI services build the same way, with their own counts and prices", async (t) => {
  const chat = await fakeChat(() => ({ text: `<think>maybe {"op":"remove","id":"x"}</think>\n${FOREST}` }));
  t.after(chat.close);
  const events = await collect(chat);
  assert.deepEqual(events.map((e) => e.type), ["op", "op", "op", "op", "say", "usage", "done"]);
  const usage = events.find((e) => e.type === "usage")!.usage;
  // 1,000 read with 400 cached. Hidden thinking counts as written: 1,700 total less 1,000 read.
  assert.deepEqual({ ...usage, cost: 0 }, { read: 1000, cached: 400, wrote: 700, cost: 0, estimated: false });
  assert.ok(Math.abs(usage.cost! - (600 * 2 + 400 * 0.1 + 700 * 10) / 1e6) < 1e-9);
  assert.equal(chat.requests[0]!.authorization, "Bearer k");
  assert.equal(chat.requests[0]!.reasoning_effort, "low");
  assert.equal((await collect({ url: chat.url, priced: false })).find((e) => e.type === "usage")!.usage.cost, null);
});

test("weaker services and servers are handled gracefully", async (t) => {
  const chat = await fakeChat((said) =>
    said.includes("no key") ? { status: 401 }
    : said.includes("no counts") ? { text: FOREST, usage: null }
    : said.includes("forever") ? { text: '{"op":"remove","id":"x"}\n'.repeat(5000) }
    : said.includes("wrapped") ? { text: "```json\n" + JSON.stringify({ changes: FOREST.split("\n").filter((l) => l.includes('"op"')).map((l) => JSON.parse(l)), say: "Done." }, null, 2) + "\n```" }
    : { text: FOREST, refuseEffort: true });
  t.after(chat.close);
  assert.match(((await collect(chat, "no key")).at(-1) as { message: string }).message, /did not accept the key/);
  assert.equal((await collect(chat, "no counts")).find((e) => e.type === "usage")!.usage.estimated, true);
  assert.deepEqual((await collect(chat, "wrapped")).map((e) => e.type), ["op", "op", "op", "op", "say", "usage", "done"]);
  const long = await collect(chat, "forever");
  assert.ok(long.length < 70, "a reply that never ends must be stopped");
  assert.deepEqual(long.at(-1), { type: "done", cutShort: true });
  assert.equal((await collect(chat, "old model")).filter((e) => e.type === "op").length, 4);
  assert.match(((await collect({ url: "http://127.0.0.1:9" })).at(-1) as { message: string }).message, /could not be reached/);
});

test("a change broken off inside a string does not swallow the next one", () => {
  const events = new ReplyReader().push('{"op":"add","thing":{"id":"a\n{"op":"remove","id":"b"}\n');
  assert.deepEqual(events.map((e) => e.type), ["skipped", "op"]);
});

test("strangers and malformed requests never reach Claude", async (t) => {
  const { url, speak, claude } = await setUp(t);
  assert.equal((await speak(request("hi"), "wrong")).status, 401);
  assert.equal((await speak({ said: "hi" })).status, 400);
  assert.equal((await fetch(`${url}/..%2fpackage.json`)).status, 404);
  assert.equal(claude.requests.length, 0);
});
