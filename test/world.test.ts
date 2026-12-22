import test from "node:test";
import assert from "node:assert/strict";
import { applyOp, emptyWorld, finishDrafts, OpSchema, WorldSchema, type World } from "../shared/world.ts";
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

test("a sketch is replaced by the finished thing, then gains detail", () => {
  const steps = FOREST.split("\n").map((l) => JSON.parse(l)).filter((x) => (x.thing?.id ?? x.id) === "glow-forest");
  let world = emptyWorld();
  const seen: string[] = [];
  for (const step of steps) {
    const r = applyOp(world, op(step));
    assert.ok("world" in r);
    world = r.world;
    seen.push(`${world.things.length} ${world.things[0]!.draft} ${world.things[0]!.parts.length}`);
  }
  assert.deepEqual(seen, ["1 true 1", "1 false 3", "1 false 4"]);
});

test("a sketch that is never finished does not stay a sketch", () => {
  const r = applyOp(emptyWorld(), op(JSON.parse(FOREST.split("\n")[0]!)));
  assert.ok("world" in r && r.world.things[0]!.draft);
  assert.equal(finishDrafts(r.world).things[0]!.draft, false);
});

test("the look can change by itself, and worlds saved before looks existed still load", () => {
  const forest = play(FOREST);
  const r = applyOp(forest, op({ op: "style", style: "realistic" }));
  assert.ok("world" in r && r.world.style === "realistic" && r.world.things === forest.things);
  const { style: _, ...old } = forest;
  assert.equal(WorldSchema.parse(old).style, "cartoon");
});

const add = (...parts: object[]) => ({ op: "add", thing: { id: "x", name: "x", at: [0, 0, 0], parts: parts.map((p) => ({ color: "#ffffff", ...p })) } });

test("parts drawn from points survive saving, and incomplete ones are refused", () => {
  const lamp = op(add(
    { shape: "turned", outline: [[0, 0], [0.4, 0], [0.2, 0.8], [0, 0.8]], smooth: true, metal: 1 },
    { shape: "tube", path: [[0, 0, 0], [0.1, 0.6, 0]], width: 0.2, widthEnd: 0.04, ring: 6 },
    { shape: "cutout", outline: [[-1, 0], [1, 0], [1, 2], [-1, 2]], holes: [[[-0.3, 0.5], [0.3, 0.5], [0, 1.4]]], depth: 0.2 },
  ));
  const r = applyOp(emptyWorld(), lamp);
  assert.ok("world" in r);
  assert.deepEqual(WorldSchema.parse(JSON.parse(JSON.stringify(r.world))), r.world);
  for (const bad of [
    { shape: "turned" },
    { shape: "turned", outline: [[0, 0], [0, 1]] },
    { shape: "tube", path: [[1, 1, 1], [1, 1, 1]] },
    { shape: "cutout", outline: [[0, 0], [1, 1], [2, 2]] },
    { shape: "box" },
  ]) assert.equal(OpSchema.safeParse(add(bad)).success, false, JSON.stringify(bad));
});

test("parts repeated in a ring count toward the limit on detail", () => {
  const ringed = (ring: number) => {
    const { thing, ...rest } = add({ shape: "box", size: [1, 1, 1], ring });
    return applyOp(emptyWorld(), op({ ...rest, thing: { ...thing, scatter: { count: 150, radius: 5 } } }));
  };
  assert.ok("world" in ringed(40));
  assert.ok("error" in ringed(41));
});
