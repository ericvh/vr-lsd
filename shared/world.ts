// The saved world format and the only changes anyone, Claude included, can make to it.
// Nothing here knows about browsers or three.js, so a future app can reuse it as is.
import { z } from "zod";
import { clamped, color, vec3 } from "./checks.ts";
import { ModelSchema } from "./models.ts";

export const LIMITS = { objects: 200, parts: 24, copies: 150, instances: 6000, opsPerRequest: 60 };

const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);

const vec2 = (min: number, max: number) => z.tuple([clamped(min, max), clamped(-200, 200)]);
const around = z.array(vec2(-200, 200)).min(3).max(40);

/** Basic shapes are stretched to a size. The last three are drawn from points, in meters. */
export const SHAPES = ["box", "sphere", "cylinder", "cone", "torus", "crystal", "disc", "turned", "tube", "cutout"] as const;
const PartFields = z.object({
  shape: z.enum(SHAPES),
  size: vec3(0.01, 200).optional(),
  at: vec3(-200, 200).default([0, 0, 0]),
  rotate: vec3(-360, 360).default([0, 0, 0]),
  color,
  glow: clamped(0, 1).default(0),
  opacity: clamped(0.05, 1).default(1),
  /** 0 is dull, 1 is polished metal. Only the realistic look shows it. */
  metal: clamped(0, 1).optional(),
  /** Repeats the part this many times in a ring around the thing's upright middle line. */
  ring: clamped(1, 48).transform(Math.round).optional(),
  /** turned: [distance from the middle, height] points, spun into a solid. cutout: [x, y] points around a flat shape. */
  outline: z.array(vec2(-200, 200)).min(2).max(40).optional(),
  /** cutout: the shapes cut out of it. */
  holes: z.array(around).max(12).optional(),
  /** cutout: how thick it is, front to back. */
  depth: clamped(0.005, 200).optional(),
  /** Curve through the outline's points instead of joining them with straight lines. */
  smooth: z.boolean().optional(),
  /** tube: the points it bends through. */
  path: z.array(vec3(-200, 200)).min(2).max(24).optional(),
  /** tube: how thick it is at the start, and at the end if that differs. */
  width: clamped(0.004, 50).optional(),
  widthEnd: clamped(0.004, 50).optional(),
});

/** Refuses parts that miss what their shape needs, so the drawing code never has to guess. */
function complete(part: z.infer<typeof PartFields>, ctx: z.RefinementCtx) {
  const need = (ok: boolean, path: string, message: string) => {
    if (!ok) ctx.addIssue({ code: "custom", path: [path], message });
  };
  const { shape, size, outline, path } = part;
  if (shape === "turned") {
    need(!!outline?.some(([r]) => Math.abs(r) > 0.001), "outline", "a turned part needs an outline");
  } else if (shape === "cutout") {
    need(!!outline && Math.abs(area(outline)) > 1e-6, "outline", "a cutout needs an outline that encloses something");
  } else if (shape === "tube") {
    need(!!path?.some((p) => Math.hypot(...p.map((v, i) => v - path[0]![i]!)) > 0.005), "path", "a tube needs a path");
  } else need(!!size, "size", "this shape needs a size");
}
const area = (points: [number, number][]) =>
  points.reduce((sum, [x, y], i) => {
    const [nx, ny] = points[(i + 1) % points.length]!;
    return sum + (x * ny - nx * y) / 2;
  }, 0);

export const PartSchema = PartFields.superRefine(complete);

/** How the finished world is drawn. Changing it needs no new building. */
export const StyleSchema = z.enum(["wireframe", "cartoon", "realistic"]);

export const ScatterSchema = z.object({
  count: clamped(1, LIMITS.copies).transform(Math.round),
  radius: clamped(0.5, 200),
  sizeVariation: clamped(0, 0.9).default(0.3),
});

export const MotionSchema = z.enum(["none", "spin", "bob", "sway", "pulse", "drift"]);

export const ThingSchema = z.object({
  id,
  name: z.string().min(1).max(80),
  at: vec3(-500, 500),
  turn: clamped(-360, 360).default(0),
  scale: clamped(0.02, 50).default(1),
  parts: z.array(PartSchema).min(1).max(LIMITS.parts),
  scatter: ScatterSchema.nullable().default(null),
  motion: MotionSchema.default("none"),
  /** A rough outline that the finished thing will replace. */
  draft: z.boolean().default(false),
  /** A detailed model to show in place of the parts, once a Blender server has made it. */
  model: ModelSchema.optional(),
});

const SketchSchema = ThingSchema.extend({
  parts: z.array(PartFields.extend({ color: color.default("#9fd8ff") }).superRefine(complete)).min(1).max(LIMITS.parts),
});

export const SkySchema = z.object({
  top: color,
  horizon: color,
  ground: color,
  light: color,
  brightness: clamped(0.05, 2),
  sunHeight: clamped(-20, 90),
  fog: clamped(0, 1),
  stars: clamped(0, 1),
});

export const WorldSchema = z.object({
  version: z.literal(1),
  name: z.string().max(80),
  style: StyleSchema.default("cartoon"),
  sky: SkySchema,
  things: z.array(ThingSchema).max(LIMITS.objects),
});

export const OpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("sketch"), thing: SketchSchema }),
  z.object({ op: z.literal("add"), thing: ThingSchema }),
  z.object({ op: z.literal("detail"), id, parts: z.array(PartSchema).min(1).max(LIMITS.parts) }),
  z.object({ op: z.literal("model"), id, model: ModelSchema }),
  z.object({ op: z.literal("style"), style: StyleSchema }),
  z.object({
    op: z.literal("change"),
    id,
    name: z.string().min(1).max(80).optional(),
    at: vec3(-500, 500).optional(),
    turn: clamped(-360, 360).optional(),
    scale: clamped(0.02, 50).optional(),
    color: color.optional(),
    glow: clamped(0, 1).optional(),
    motion: MotionSchema.optional(),
    scatter: ScatterSchema.nullable().optional(),
    parts: z.array(PartSchema).min(1).max(LIMITS.parts).optional(),
  }),
  z.object({ op: z.literal("remove"), id }),
  z.object({
    op: z.literal("sky"),
    top: color.optional(),
    horizon: color.optional(),
    ground: color.optional(),
    light: color.optional(),
    brightness: clamped(0.05, 2).optional(),
    sunHeight: clamped(-20, 90).optional(),
    fog: clamped(0, 1).optional(),
    stars: clamped(0, 1).optional(),
  }),
]);

export type Part = z.infer<typeof PartSchema>;
export type Thing = z.infer<typeof ThingSchema>;
export type Style = z.infer<typeof StyleSchema>;
export type Sky = z.infer<typeof SkySchema>;
export type World = z.infer<typeof WorldSchema>;
export type Op = z.infer<typeof OpSchema>;
export type Vec3 = [number, number, number];

export function emptyWorld(): World {
  return {
    version: 1,
    name: "Untitled world",
    style: "cartoon",
    sky: {
      top: "#1b2a5c",
      horizon: "#e79a78",
      ground: "#5b5468",
      light: "#ffd9b8",
      brightness: 0.9,
      sunHeight: 14,
      fog: 0.25,
      stars: 0.25,
    },
    things: [],
  };
}

const instances = (things: Thing[]) =>
  things.reduce((n, t) => n + t.parts.reduce((m, p) => m + (p.ring ?? 1), 0) * (t.scatter?.count ?? 1), 0);

/** Returns a new world, or a reason the change could not be made. Never mutates its input. */
export function applyOp(world: World, op: Op): { world: World } | { error: string } {
  switch (op.op) {
    case "sketch":
    case "add": {
      const finished = { ...op.thing, draft: op.op === "sketch" };
      const draft = world.things.find((t) => t.draft && t.id.replace(/-\d+$/, "") === op.thing.id.replace(/-\d+$/, ""));
      if (draft) {
        const things = world.things.map((t) => (t === draft ? { ...finished, id: draft.id } : t));
        if (instances(things) > LIMITS.instances) return { error: "That is too much detail to draw." };
        return { world: { ...world, things } };
      }
      if (world.things.length >= LIMITS.objects) return { error: "This world is full." };
      let thing: Thing = finished;
      const taken = new Set(world.things.map((t) => t.id));
      if (taken.has(thing.id)) {
        let n = 2;
        while (taken.has(`${thing.id.slice(0, 35)}-${n}`)) n++;
        thing = { ...thing, id: `${thing.id.slice(0, 35)}-${n}` };
      }
      const things = [...world.things, thing];
      if (instances(things) > LIMITS.instances) return { error: "That is too much detail to draw." };
      return { world: { ...world, things } };
    }
    case "change": {
      const old = world.things.find((t) => t.id === op.id);
      if (!old) return { error: `There is nothing called "${op.id}" here.` };
      const { op: _op, id: _id, color: tint, glow, ...rest } = op;
      const set = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
      const next: Thing = { ...old, ...set };
      if (tint !== undefined || glow !== undefined) {
        next.parts = next.parts.map((p) => ({ ...p, color: tint ?? p.color, glow: glow ?? p.glow }));
      }
      // The model would hide these changes.
      if (tint !== undefined || glow !== undefined || op.parts) delete next.model;
      const things = world.things.map((t) => (t === old ? next : t));
      if (instances(things) > LIMITS.instances) return { error: "That is too much detail to draw." };
      return { world: { ...world, things } };
    }
    case "detail": {
      const old = world.things.find((t) => t.id === op.id);
      if (!old) return { error: `There is nothing called "${op.id}" here.` };
      const parts = [...old.parts, ...op.parts].slice(0, LIMITS.parts);
      const things = world.things.map((t) => (t === old ? { ...old, parts } : t));
      if (instances(things) > LIMITS.instances) return { error: "That is too much detail to draw." };
      return { world: { ...world, things } };
    }
    case "model": {
      const old = world.things.find((t) => t.id === op.id);
      if (!old) return { error: `There is nothing called "${op.id}" here.` };
      return { world: { ...world, things: world.things.map((t) => (t === old ? { ...old, model: op.model } : t)) } };
    }
    case "style":
      return { world: { ...world, style: op.style } };
    case "remove": {
      const things = world.things.filter((t) => t.id !== op.id);
      if (things.length === world.things.length)
        return { error: `There is nothing called "${op.id}" here.` };
      return { world: { ...world, things } };
    }
    case "sky": {
      const { op: _op, ...rest } = op;
      const set = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
      return { world: { ...world, sky: { ...world.sky, ...set } } };
    }
  }
}

/** Call when a reply ends: a sketch that was never finished becomes a plain finished thing. */
export function finishDrafts(world: World): World {
  if (!world.things.some((t) => t.draft)) return world;
  return { ...world, things: world.things.map((t) => (t.draft ? { ...t, draft: false } : t)) };
}
