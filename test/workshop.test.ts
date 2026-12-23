import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createApp } from "../server/app.ts";
import { findBlender, openWorkshop } from "../server/workshop.ts";
import { modelKey, ModelSchema } from "../shared/models.ts";
import { applyOp, emptyWorld, OpSchema, WorldSchema } from "../shared/world.ts";
import { OAK } from "./replies.ts";

/** A stand-in for Blender that notes how it was called and copies the settings into the output. */
async function setUp(t: test.TestContext) {
  const folder = await mkdtemp(path.join(tmpdir(), "fake-blender-"));
  const blender = path.join(folder, "blender");
  const calls = path.join(folder, "calls");
  await writeFile(blender, `#!/bin/sh
for last; do before="$now"; now="$last"; done
echo "key=\${ANTHROPIC_API_KEY-none} $before" >> "${calls}"
case "$before" in *'"seed":13'*) echo "broken" >&2; exit 1;; esac
printf 'glTF%s' "$before" > "$now"
`);
  await chmod(blender, 0o755);
  const app = createApp(null, "secret", openWorkshop(blender));
  await new Promise<void>((ok) => app.listen(0, "127.0.0.1", ok));
  t.after(() => (app.close(), rm(folder, { recursive: true })));
  const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/api`;
  const make = (body: string, passcode = "secret") => fetch(`${url}/model`, { method: "POST", headers: { "x-passcode": passcode }, body });
  return { url, make, calls: async () => (await readFile(calls, "utf8")).trim().split("\n") };
}

test("Blender gets checked settings, no keys, and makes each model once", async (t) => {
  const { make, calls } = await setUp(t);
  process.env.ANTHROPIC_API_KEY = "sk-private";
  t.after(() => delete process.env.ANTHROPIC_API_KEY);
  const asked = JSON.stringify({ make: "rock", width: 9999, color: "#112233", extra: "$(touch /tmp/oops)" });
  const [first, second] = await Promise.all([make(asked), make(asked)]);
  const file = await first.text();
  assert.equal(await second.text(), file);
  const settings = file.replace("glTF", "");
  assert.equal(first.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(JSON.parse(settings), ModelSchema.parse({ make: "rock", width: 60, color: "#112233" }));
  assert.deepEqual(await calls(), [`key=none ${settings}`]);
});

test("strangers, unknown builders and failures are refused in words", async (t) => {
  const { url, make } = await setUp(t);
  assert.equal((await make("{}", "wrong")).status, 401);
  assert.equal((await fetch(`${url}/model`)).status, 401);
  assert.equal((await make('{"make":"python","code":"import os"}')).status, 400);
  assert.equal((await make("nonsense")).status, 400);
  const broken = await make('{"make":"tree","seed":13}');
  assert.equal(broken.status, 500);
  assert.equal(await broken.text(), "Blender could not make that one.");
  assert.equal((await make('{"make":"tree","seed":14}')).status, 200, "one failure must not block the next");
  assert.equal((await fetch(`${url}/speak`, { method: "POST", headers: { "x-passcode": "secret" }, body: "{}" })).status, 404);
});

test("a thing keeps its model until its parts or colors change", () => {
  let world = emptyWorld();
  const apply = (value: unknown) => {
    const r = applyOp(world, OpSchema.parse(value));
    assert.ok("world" in r);
    world = r.world;
  };
  OAK.split("\n").map((l) => JSON.parse(l)).filter((x) => x.op).forEach(apply);
  const { model } = world.things[0]!;
  assert.ok(model?.make === "tree" && model.bark === "#5a4433");
  assert.deepEqual(WorldSchema.parse(JSON.parse(JSON.stringify(world))), world);
  assert.equal(modelKey(JSON.parse(JSON.stringify(model))), modelKey(model));
  apply({ op: "change", id: "old-oak", turn: 90 });
  assert.ok(world.things[0]!.model);
  apply({ op: "change", id: "old-oak", color: "#ff0000" });
  assert.equal(world.things[0]!.model, undefined);
  assert.ok("error" in applyOp(world, OpSchema.parse({ op: "model", id: "nope", model: { make: "rock" } })));
});

const blender = await findBlender();
test("real Blender makes every kind of model", { skip: blender ? false : "Blender is not installed here" }, async () => {
  const workshop = openWorkshop(blender!);
  for (const make of ["tree", "rock", "mountain"]) {
    const file = await workshop.make(ModelSchema.parse({ make }), new AbortController().signal);
    assert.equal(file.toString("latin1", 0, 4), "glTF", make);
    assert.ok(file.length < 2_000_000, `${make} is ${file.length} bytes`);
  }
});
