import test from "node:test";
import assert from "node:assert/strict";
import { applyOp, emptyWorld, OpSchema, WorldSchema, type World } from "../shared/world.ts";
import { ReplyReader } from "../shared/reply.ts";
import { BAD_LINES, FOREST, NIGHT } from "./replies.ts";

const play = (text: string, world = emptyWorld(), size = 7): World => {
  const reader = new ReplyReader();
  for (let i = 0; i < text.length; i += size)
    for (const e of reader.push(text.slice(i, i + size)))
      if (e.type === "op") {
        const r = applyOp(world, e.op);
        assert.ok("world" in r);
        world = r.world;
      }
  return world;
};
const op = (value: unknown) => OpSchema.parse(value);

test("a reply builds the same valid world however it is split up", () => {
  const whole = play(FOREST, emptyWorld(), 1e6);
  assert.deepEqual(play(FOREST, emptyWorld(), 1), whole);
  assert.deepEqual(whole.things.map((t) => t.id), ["glow-forest", "fireflies"]);
  assert.deepEqual(WorldSchema.parse(JSON.parse(JSON.stringify(whole))), whole);
});

test("a change is available before the rest of the reply arrives", () => {
  const reader = new ReplyReader();
  assert.equal(reader.push(FOREST.split("\n")[0]!).length, 1);
  assert.equal(reader.unfinished, false);
  reader.push('{"op":"add"');
  assert.equal(reader.unfinished, true);
});

test("chatter and bad changes are skipped, and numbers are kept in range", () => {
  const events = new ReplyReader().push(BAD_LINES);
  assert.deepEqual(events.map((e) => e.type), ["skipped", "op", "say"]);
  const orb = events[1]!;
  assert.ok(orb.type === "op" && orb.op.op === "add");
  assert.deepEqual(orb.op.thing.at, [0, 0, -500]);
  assert.equal(orb.op.thing.name, 'or} "b');
});

test("change, remove and sky edit only what they name", () => {
  const forest = play(FOREST);
  const taller = applyOp(forest, op({ op: "change", id: "glow-forest", scale: 2, color: "#ff0000" }));
  assert.ok("world" in taller);
  assert.equal(taller.world.things[0]!.scale, 2);
  assert.ok(taller.world.things[0]!.parts.every((p) => p.color === "#ff0000"));
  assert.equal(taller.world.things[1], forest.things[1]);
  assert.equal(forest.things[0]!.scale, 1);
  const gone = applyOp(forest, op({ op: "remove", id: "fireflies" }));
  assert.ok("world" in gone && gone.world.things.length === 1);
  assert.ok("error" in applyOp(forest, op({ op: "remove", id: "nope" })));
  assert.equal(play(NIGHT, forest).sky.stars, 1);
  assert.equal(play(NIGHT, forest).things, forest.things);
});

test("repeated ids are renamed and too much detail is refused", () => {
  let world = play(FOREST, play(FOREST));
  assert.deepEqual(world.things.map((t) => t.id), ["glow-forest", "fireflies", "glow-forest-2", "fireflies-2"]);
  const heavy = op({
    op: "add",
    thing: {
      id: "heavy", name: "heavy", at: [0, 0, 0], scatter: { count: 999, radius: 5 },
      parts: Array(24).fill({ shape: "box", size: [1, 1, 1], color: "#ffffff" }),
    },
  });
  let refused = false;
  for (let i = 0; i < 3 && !refused; i++) {
    const r = applyOp(world, heavy);
    if ("error" in r) refused = true;
    else world = r.world;
  }
  assert.ok(refused);
});
