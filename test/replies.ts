// Hand-written stand-ins for Claude's replies, so the tests cost nothing. They are not samples of real output.
const lines = (...xs: unknown[]) => xs.map((x) => JSON.stringify(x)).join("\n");

const part = (shape: string, size: number[], at: number[], color: string, glow = 0, opacity = 1) => ({
  shape, size, at, rotate: [0, 0, 0], color, glow, opacity,
});

export const FOREST = lines(
  {
    op: "sketch",
    thing: {
      id: "glow-forest", name: "glowing forest", at: [2, 0, -17], scatter: { count: 34, radius: 11, sizeVariation: 0.45 },
      parts: [{ shape: "cone", size: [2.2, 5, 2.2], at: [0, 2.5, 0] }],
    },
  },
  {
    op: "add",
    thing: {
      id: "glow-forest", name: "glowing forest", at: [2, 0, -17], turn: 0, scale: 1, motion: "sway",
      scatter: { count: 34, radius: 11, sizeVariation: 0.45 },
      parts: [
        part("cylinder", [0.3, 2.4, 0.3], [0, 1.2, 0], "#4b3a5e"),
        part("cone", [2.4, 2.4, 2.4], [0, 2.8, 0], "#2f8f83", 0.35),
        part("cone", [1.7, 2, 1.7], [0, 4, 0], "#46c7a4", 0.55),
      ],
    },
  },
  { op: "detail", id: "glow-forest", parts: [part("sphere", [0.28, 0.28, 0.28], [0, 5.1, 0], "#fff0a8", 1)] },
  {
    op: "add",
    thing: {
      id: "fireflies", name: "fireflies", at: [2, 1.2, -12], turn: 0, scale: 1, motion: "drift",
      scatter: { count: 40, radius: 8, sizeVariation: 0.6 },
      parts: [part("sphere", [0.06, 0.06, 0.06], [0, 0.5, 0], "#ffe88a", 1)],
    },
  },
  { say: "A glowing forest is growing where you pointed." },
);

export const NIGHT = lines(
  { op: "sky", top: "#070a24", horizon: "#2b2a5e", ground: "#2a2745", light: "#b9c6ff", brightness: 0.6, sunHeight: 35, fog: 0.2, stars: 1 },
  { say: "Night has fallen, full of stars." },
);

export const BAD_LINES = [
  "Sure! Here it is:",
  '{"op":"explode","id":"x"}',
  '{"op":"add","thing":{"id":"orb","name":"or} \\"b","at":[0,0,-900],"parts":[{"shape":"sphere","size":[1,1,1],"color":"#ffffff"}]}}',
  '{"say":"Here is an orb."}',
].join("\n");

const tower = (x: number, z: number, h: number, wall: string, roof: string) => [
  part("cylinder", [2, h, 2], [x, h / 2, z], wall),
  part("cone", [2.7, 2.4, 2.7], [x, h + 1.2, z], roof),
];
/** Everything finished in one go, for comparing the looks. */
export const CASTLE = lines(
  {
    op: "add",
    thing: {
      id: "castle", name: "castle", at: [-1, 0, -17], turn: 20,
      parts: [
        part("box", [7, 4, 7], [0, 2, 0], "#a79c8c"),
        ...tower(-3.5, 3.5, 6, "#b3a897", "#7a3f38"),
        ...tower(3.5, 3.5, 6, "#ada18f", "#7a3f38"),
        ...tower(3.5, -3.5, 7, "#b3a897", "#713a34"),
        ...tower(0, 0, 9, "#b9ae9d", "#7a3f38"),
        part("box", [1.6, 2.4, 0.4], [0, 1.2, 3.5], "#4a3626"),
        part("sphere", [0.35, 0.35, 0.35], [1.4, 2.2, 3.7], "#ffcf7a", 1),
      ],
    },
  },
  {
    op: "add",
    thing: {
      id: "stones", name: "stones", at: [4, 0, -9], scatter: { count: 14, radius: 4, sizeVariation: 0.6 },
      parts: [part("sphere", [0.9, 0.6, 0.7], [0, 0.2, 0], "#7d7a74")],
    },
  },
  { say: "A castle stands ahead." },
);

/** A thing that also asks Blender for a detailed model. */
export const OAK = [
  { op: "sketch", thing: { id: "old-oak", name: "old oak", at: [0, 0, -9], parts: [{ shape: "cone", size: [5, 6, 5], at: [0, 3, 0] }] } },
  { op: "add", thing: { id: "old-oak", name: "old oak", at: [0, 0, -9], parts: [part("cylinder", [0.8, 3, 0.8], [0, 1.5, 0], "#5a4433"), part("sphere", [5, 3, 5], [0, 4.4, 0], "#5f7f35")] } },
  { op: "model", id: "old-oak", model: { make: "tree", seed: 7, height: 6, age: 0.9, gnarl: 0.6, spread: 0.8, leaves: 0.9 } },
  { say: "An old oak spreads its branches." },
].map((x) => JSON.stringify(x)).join("\n");
