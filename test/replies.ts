// Hand-written stand-ins for Claude's replies, so the tests cost nothing. They are not samples of real output.
const lines = (...xs: unknown[]) => xs.map((x) => JSON.stringify(x)).join("\n");

const part = (shape: string, size: number[], at: number[], color: string, glow = 0, opacity = 1) => ({
  shape, size, at, rotate: [0, 0, 0], color, glow, opacity,
});

export const FOREST = lines(
  {
    op: "add",
    thing: {
      id: "glow-forest", name: "glowing forest", at: [2, 0, -17], turn: 0, scale: 1, motion: "sway",
      scatter: { count: 34, radius: 11, sizeVariation: 0.45 },
      parts: [
        part("cylinder", [0.3, 2.4, 0.3], [0, 1.2, 0], "#4b3a5e"),
        part("cone", [2.4, 2.4, 2.4], [0, 2.8, 0], "#2f8f83", 0.35),
        part("cone", [1.7, 2, 1.7], [0, 4, 0], "#46c7a4", 0.55),
        part("sphere", [0.28, 0.28, 0.28], [0, 5.1, 0], "#fff0a8", 1),
      ],
    },
  },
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
