// Detailed models that a Blender server can make. The AI picks a builder and its settings, and never sends code.
// blender/build.py holds the builders themselves.
import { z } from "zod";
import { clamped, color } from "./checks.ts";

const share = (standard: number) => clamped(0, 1).default(standard);
const seed = clamped(0, 99999).transform(Math.round).default(1);

export const ModelSchema = z.discriminatedUnion("make", [
  z.object({
    make: z.literal("tree"),
    seed,
    height: clamped(0.5, 60).default(6),
    age: share(0.5),
    gnarl: share(0.4),
    spread: share(0.6),
    leaves: share(0.9),
    bark: color.default("#5a4433"),
    leaf: color.default("#5f7f35"),
  }),
  z.object({
    make: z.literal("rock"),
    seed,
    width: clamped(0.2, 60).default(2),
    height: clamped(0.2, 60).default(1.4),
    rough: share(0.5),
    moss: share(0.2),
    color: color.default("#8a8580"),
  }),
  z.object({
    make: z.literal("mountain"),
    seed,
    width: clamped(10, 400).default(120),
    height: clamped(3, 200).default(45),
    rugged: share(0.7),
    snow: share(0.4),
    color: color.default("#6f6a68"),
    foot: color.default("#5b6b3a"),
  }),
]);
export type Model = z.infer<typeof ModelSchema>;

/** The same settings always give the same model, so they also name it. */
export const modelKey = (model: Model): string => JSON.stringify(ModelSchema.parse(model));

/** Told to the AI only while a Blender server is connected. */
export const MODEL_GUIDE = `A modeling tool is connected. For at most 3 standout things in a request, it can make a far more detailed model that replaces your parts a few seconds later. After the add line, and instead of detail lines, write:
{"op":"model","id":"old-oak","model":{"make":"tree","seed":7,"height":6,"age":0.9,"gnarl":0.6,"spread":0.8,"leaves":0.9,"bark":"#5a4433","leaf":"#5f7f35"}}
- tree: height in meters. The rest run 0 to 1: age (thick, mossy trunk), gnarl (twisted), spread (wide crown), leaves (0 is bare). bark and leaf are colors.
- rock: {"make":"rock","seed":3,"width":2,"height":1.4,"rough":0.5,"moss":0.2,"color":"#8a8580"}
- mountain: {"make":"mountain","seed":5,"width":120,"height":45,"rugged":0.7,"snow":0.4,"color":"#6f6a68","foot":"#5b6b3a"}. foot colors its lower slopes. It is solid, so place its center farther away than its width.
- Each seed gives a different shape. These three are all it makes: build everything else from parts.
- Still write the sketch and add lines, at the same size, because they show until the model is ready. Not for scatters of more than 4.
- To change the shape or colors of a thing that has a model, send a new model line. Moving, turning, scaling and motion are ordinary changes.`;
