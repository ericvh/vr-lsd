import * as THREE from "three";
import { applyOp, emptyWorld, finishDrafts, StyleSchema, WorldSchema, type Vec3, type World } from "../shared/world.ts";
import { directBuilder, previewBuilder, serverBuilder, type Builder } from "./claude.ts";
import { setUpConnections } from "./connect.ts";
import { browserVoice, previewVoice, type Voice } from "./voice.ts";
import { WorldScene } from "./scene.ts";
import { Models, setUpBlender } from "./models.ts";
import { Panel } from "./panel.ts";
import { keyboard, Mover } from "./move.ts";
import { shareCopy } from "./share.ts";
import { addUsage, describeUsage, dollars, type Usage } from "../shared/usage.ts";

const PREVIEW = import.meta.env.MODE === "artifact";
const HELP_VR = "Look at a spot. Pinch or pull the trigger, and hold while you say what should be there.";
const IDEAS = ["Put a glowing forest over there", "Make it a starry night", "A crystal castle on the horizon"];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const statusLine = $("status");
const saidInput = $<HTMLInputElement>("said");
const talkButton = $<HTMLButtonElement>("talk");
const enterButton = $<HTMLButtonElement>("enter");

// ---- Notes the person can copy back after trying it on a headset

const opened = performance.now();
const notes: string[] = [`${new Date().toISOString()} ${navigator.userAgent}`];
function log(line: string) {
  notes.push(`${((performance.now() - opened) / 1000).toFixed(1)}s ${line}`);
  $("log").textContent = notes.join("\n");
}
$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(notes.join("\n"));
    $("copy").textContent = "Copied";
  } catch {
    getSelection()?.selectAllChildren($("log"));
    $("copy").textContent = "Selected. Copy it from here";
  }
};
addEventListener("error", (e) => log(`error: ${e.message}`));
addEventListener("unhandledrejection", (e) => log(`error: ${e.reason}`));

// ---- The world and its view

let world: World = emptyWorld();
const renderer = new THREE.WebGLRenderer({ canvas: $<HTMLCanvasElement>("view"), antialias: true });
renderer.xr.enabled = true;
const view = new WorldScene(renderer);
const panel = new Panel();
view.scene.add(panel.mesh);
renderer.xr.setReferenceSpaceType("local-floor");
renderer.debug.onShaderError = (gl, program, vertex, fragment) =>
  log(`drawing problem: ${[gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment)].filter(Boolean).join(" ").slice(0, 600)}`);
renderer.domElement.addEventListener("webglcontextlost", () => log("drawing problem: the graphics context was lost"));
const camera = new THREE.PerspectiveCamera(62, 1, 0.05, 2000);
camera.position.set(0, 1.6, 0);
camera.rotation.order = "YXZ";
const mover = new Mover(keyboard());
mover.rig.add(camera);
view.scene.add(mover.rig);

const seconds = () => performance.now() / 1000;
const models = new Models({
  model(key, model) {
    view.addModel(key, model);
    view.show(world, seconds());
  },
  change: () => {
    $("blender-open").textContent = models.connected ? "Blender: on" : "Blender";
    models.fetchFor(world);
  },
  log,
});
function show(next: World) {
  world = next;
  models.fetchFor(world);
  $<HTMLSelectElement>("look").value = world.style;
  view.show(world, seconds());
}
show(world);

function resize() {
  if (renderer.xr.isPresenting) return;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener("resize", resize);
resize();

$("look").onchange = () => {
  const style = StyleSchema.parse($<HTMLSelectElement>("look").value);
  log(`look: ${style}`);
  show({ ...world, style });
  $("look").blur(); // so the arrow keys walk again instead of changing the look
};

$("share").onclick = async () => {
  if (!$("bar").hidden) return tell("Wait until it is finished building, then share.");
  if (!world.things.length) return tell("Make something first, then share it.");
  tell(await shareCopy(world, models.files));
};

const eye = new THREE.Vector3();
const forward = new THREE.Vector3();
function readHead() {
  const head = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
  head.getWorldPosition(eye);
  head.getWorldDirection(forward);
}
/** Notes whether anything is really reaching the screen, which is hard to tell from a description. */
function checkPicture() {
  const gl = renderer.getContext();
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const { width, height } = renderer.domElement;
  const dot = new Uint8Array(4);
  const seen = [0.2, 0.8].map((up) => {
    gl.readPixels(Math.floor(width / 2), Math.floor(height * up), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, dot);
    return [...dot.slice(0, 3)].join(",");
  });
  log(`picture ${width}x${height}, ground ${seen[0]}, sky ${seen[1]}, ${info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "unknown graphics"}`);
}
let frames = 0;
let lastFrame = seconds();
renderer.setAnimationLoop(() => {
  const now = seconds();
  readHead();
  const turn = mover.step(now - lastFrame, forward);
  if (!renderer.xr.isPresenting) camera.rotation.y += turn;
  mover.rig.updateMatrixWorld();
  lastFrame = now;
  readHead();
  view.tick(seconds(), eye);
  if (renderer.xr.isPresenting) {
    panel.follow(eye, forward);
    panel.tick(seconds());
  }
  renderer.render(view.scene, camera);
  frames++;
  if (frames === 30 && !renderer.xr.isPresenting) checkPicture();
});

function tell(text: string) {
  statusLine.textContent = text;
  panel.say(text);
}

/** While Claude works: what it is doing, a moving bar, and the time so far. */
function showWorking(at: Vec3) {
  const started = performance.now();
  let doing = "";
  const update = () => {
    const time = `${Math.floor((performance.now() - started) / 1000)}s`;
    $("elapsed").textContent = time;
    if (talking) return; // the caption is showing what they are saying now
    if (statusLine.textContent !== doing) statusLine.textContent = doing;
    panel.say(`${doing} ${time}`);
  };
  const busy = (on: boolean) => {
    $("bar").hidden = !on;
    panel.working = on;
  };
  busy(true);
  view.form(at, eye);
  const timer = setInterval(update, 250);
  return {
    say(text: string) {
      doing = text;
      update();
    },
    stop() {
      clearInterval(timer);
      $("elapsed").textContent = "";
      busy(false);
      view.form(null, eye);
    },
  };
}

// ---- What each request used

const spent: { said: string; usage: Usage }[] = [];
function account(said: string, usage: Usage) {
  spent.push({ said, usage });
  log(`used: ${usage.read} read (${usage.cached} from cache), ${usage.wrote} written${usage.cost === null ? "" : `, about ${dollars(usage.cost)}`}${usage.estimated ? ", estimated" : ""}`);
  const total = addUsage(spent.map((s) => s.usage));
  $("spent").textContent = `Last: ${describeUsage(usage)}. Total: ${describeUsage(total)}`;
  const priced = spent.some((s) => s.usage.cost !== null);
  const row = (kind: "td" | "th", ...cells: string[]) => {
    const tr = document.createElement("tr");
    for (const text of cells) tr.append(Object.assign(document.createElement(kind), { textContent: text }));
    return tr;
  };
  const cells = (u: Usage) => [u.read.toLocaleString("en-US"), u.wrote.toLocaleString("en-US"), ...(priced ? [u.cost === null ? "unknown" : dollars(u.cost)] : [])];
  $("requests").replaceChildren(
    row("th", "Request", "Read", "Written", ...(priced ? ["Cost"] : [])),
    ...spent.map((s) => row("td", s.said, ...cells(s.usage))).reverse(),
    row("th", "Total", ...cells(total)),
  );
  $("fine-print").textContent = PREVIEW
    ? "These are estimates from the length of the text. claude.ai does not tell this page the real counts, and Claude's thinking is left out. It counts toward your Claude plan's limits."
    : total.estimated
      ? "Some of these are estimates from the length of the text, because the AI service did not report its counts."
      : "Token counts come from the AI service. Costs use list prices, or what the service reported, so your bill may differ slightly. Read includes the whole world, so it grows as you build.";
  $("usage").hidden = false;
}

// ---- Asking Claude

let pointing: { at: Vec3; thingId: string | null } | null = null;
function pointAlong(ray: THREE.Ray) {
  pointing = view.point(ray);
  view.mark(pointing.at);
}

let builder: Builder | null = null;
let chooseAI = () => {};
const ASIDE = "world-aside"; // holds the world while the person is away signing in
if (PREVIEW) builder = previewBuilder();
else {
  let passcode = decodeURIComponent(location.hash.slice(1));
  try {
    if (passcode) sessionStorage.setItem("passcode", passcode);
    else passcode = sessionStorage.getItem("passcode") ?? "";
  } catch {
    // Private browsing can refuse storage. The link still works until it is reloaded.
  }
  const use: Parameters<typeof setUpConnections>[1]["use"] = (choice, label) => {
    builder = choice === null ? null : choice === "server" ? serverBuilder(passcode) : directBuilder(choice);
    $("ai-open").textContent = choice === null ? "Choose an AI" : `AI: ${label}`;
    log(choice === null ? "no AI chosen" : `AI: ${label}${choice === "server" ? "" : `, ${choice.model}`}`);
  };
  chooseAI = setUpConnections(passcode !== "", {
    use,
    ready: () => $("bar").hidden && tell(world.things.length ? "Ready. Say or type what should change." : "Ready. Click a spot, then say or type what should be there."),
    leaving() {
      try {
        sessionStorage.setItem(ASIDE, JSON.stringify({ world: finishDrafts(world), typed: saidInput.value }));
      } catch {
        // Signing in needs this storage too, and says so.
      }
    },
  });
  $("ai-open").hidden = false;
  setUpBlender(models);
  void models.start(passcode);
}

const STAGE: Record<string, string> = { sketch: "Sketching", detail: "Adding detail" };
const earlier: string[] = [];
let line: Promise<void> = Promise.resolve();

/** Requests run one after another, so each sees the world the last one left. */
function ask(said: string) {
  const text = said.trim().slice(0, 1000);
  if (!text) return;
  if (!builder) {
    if (renderer.xr.isPresenting) return tell("Leave VR and press Choose an AI first, so something can build your world.");
    tell("First choose which AI builds your world.");
    return chooseAI();
  }
  const using = builder;
  readHead();
  const flat = forward.clone().setY(0);
  if (flat.lengthSq() < 1e-6) flat.set(0, 0, -1);
  // "There" stops meaning the marked spot once they have walked past it or far away.
  if (pointing) {
    const toSpot = new THREE.Vector3(...pointing.at).sub(eye).setY(0);
    if (toSpot.length() > 160 || (toSpot.length() > 2 && toSpot.dot(flat) < 0)) {
      pointing = null;
      view.mark(null);
    }
  }
  const where = { standing: [eye.x, 0, eye.z] as Vec3, facing: flat.normalize().toArray() as Vec3, spot: pointing };
  line = line.then(() => run(using, text, where));
}

async function run(using: Builder, said: string, where: { standing: Vec3; facing: Vec3; spot: typeof pointing }) {
  const before = world;
  const started = performance.now();
  const since = () => `${((performance.now() - started) / 1000).toFixed(1)}s`;
  let changes = 0;
  let answer = "";
  let problem = "";
  let unusable = false;
  let usage: Usage | null = null;
  log(`asked: "${said}"`);
  const ahead = where.standing.map((v, i) => v + where.facing[i]! * 7) as Vec3;
  const working = showWorking(where.spot?.at ?? ahead);
  const heard = `“${said.length > 70 ? `${said.slice(0, 70)}…` : said}”`;
  working.say(`${heard} Thinking…`);
  let outcome: string;
  try {
    const cutShort = await using.speak(
      {
        said,
        world,
        standing: where.standing,
        facing: where.facing,
        pointing: where.spot?.at ?? null,
        pointingAt: where.spot?.thingId ?? null,
        earlier: earlier.slice(-6),
        models: models.connected,
      },
      (event) => {
        if (event.type === "say") answer = event.text;
        else if (event.type === "usage") account(said, (usage = event.usage));
        else if (event.type === "skipped") {
          unusable = true;
          log(`skipped: ${event.reason}`);
        } else {
          const result = applyOp(world, event.op);
          if ("error" in result) {
            problem = result.error;
            log(`skipped: ${result.error}`);
            return;
          }
          if (changes++ === 0) {
            log(`first change after ${since()}`);
            $("ideas").hidden = true;
            view.form(null, eye);
          }
          working.say(`${heard} ${STAGE[event.op.op] ?? "Building"}…`);
          show(result.world);
        }
      },
    );
    show(finishDrafts(world));
    log(`finished after ${since()}, ${changes} changes`);
    if (changes) earlier.push(said);
    if (cutShort) outcome = "That was a lot, so I stopped partway.";
    else if (changes === 0 && !problem && unusable) outcome = "The AI answered, but not with changes I could use. Try again, or pick a stronger model.";
    else outcome = (changes === 0 && problem) || answer || (changes ? "Done." : "I couldn't make that. Try saying it another way.");
  } catch (error) {
    show({ ...before, style: world.style });
    const message = error instanceof Error ? error.message : "Something went wrong.";
    log(`failed after ${since()}: ${message}`);
    outcome = `${message} Nothing was changed.`;
  }
  working.stop();
  if (talking) return;
  tell(outcome);
  if (usage) panel.say(`${outcome} (${describeUsage(usage)})`); // in VR the page is out of sight
}

// ---- Talking

let voice: Voice | null = null;
let talking = false;

function useVoice(v: Voice | null) {
  voice = v;
  talkButton.hidden = !v;
  log(v ? "voice available" : "voice not available in this browser");
  if (!v) return;
  v.onText = (text) => talking && tell(text);
  v.onProblem = (problem) => {
    log(`voice problem: ${problem}`);
    tell(`Sorry, ${problem}. ${renderer.xr.isPresenting ? "Leave VR and check that this page may use it." : "You can type instead."}`);
  };
}
if (PREVIEW) void window.claude?.use("dictation").then((d) => useVoice(d ? previewVoice(d) : null));
else useVoice(browserVoice(log));

function beginTalking() {
  if (!voice || talking) return;
  talking = true;
  talkButton.setAttribute("aria-pressed", "true");
  tell("Listening…");
  voice.begin();
}
async function endTalking() {
  if (!voice || !talking) return;
  talkButton.setAttribute("aria-pressed", "false");
  if (!statusLine.textContent || statusLine.textContent === "Listening…") tell("Got it…");
  const text = await voice.end();
  talking = false;
  if (text) ask(text);
  else {
    log("heard nothing");
    tell("I didn't hear anything. Hold while you speak.");
  }
}

talkButton.addEventListener("pointerdown", (e) => {
  talkButton.setPointerCapture(e.pointerId);
  beginTalking();
});
talkButton.addEventListener("pointerup", endTalking);
talkButton.addEventListener("pointercancel", endTalking);
talkButton.addEventListener("keydown", (e) => {
  if ((e.key === " " || e.key === "Enter") && !e.repeat) beginTalking();
});
talkButton.addEventListener("keyup", (e) => {
  if (e.key === " " || e.key === "Enter") void endTalking();
});

// ---- Typing, and looking around on a screen

$("ask").addEventListener("submit", (e) => {
  e.preventDefault();
  ask(saidInput.value);
  saidInput.value = "";
  saidInput.blur(); // back to walking
});
addEventListener("keydown", (e) => {
  if (e.key === "Escape") saidInput.blur();
  const free = !(e.target instanceof HTMLElement) || e.target === document.body;
  if (e.key === "Enter" && free) {
    e.preventDefault();
    saidInput.focus();
  }
});
for (const idea of IDEAS) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = idea;
  b.onclick = () => ask(idea);
  $("ideas").append(b);
}

const canvas = renderer.domElement;
let drag: { x: number; y: number; moved: number } | null = null;
canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId);
  drag = { x: e.clientX, y: e.clientY, moved: 0 };
});
canvas.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  drag = { x: e.clientX, y: e.clientY, moved: drag.moved + Math.abs(dx) + Math.abs(dy) };
  camera.rotation.y += dx * 0.003;
  camera.rotation.x = THREE.MathUtils.clamp(camera.rotation.x + dy * 0.003, -1.4, 1.4);
});
canvas.addEventListener("pointerup", (e) => {
  if (drag && drag.moved < 6) {
    const r = canvas.getBoundingClientRect();
    const spot = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2);
    const caster = new THREE.Raycaster();
    caster.setFromCamera(spot, camera);
    pointAlong(caster.ray);
    saidInput.blur();
  }
  drag = null;
});
canvas.addEventListener("pointercancel", () => (drag = null));

// ---- VR. Pinches, hands and controllers all arrive as the same "select" events.

async function enterVR() {
  voice?.open(); // before anything is awaited, while this still counts as part of the click
  let session: XRSession;
  try {
    session = await navigator.xr!.requestSession("immersive-vr", { requiredFeatures: ["local-floor"] });
  } catch (error) {
    voice?.close();
    log(`could not enter VR: ${error}`);
    return tell("This browser could not open the VR view.");
  }
  let holding: XRInputSource | null = null;
  session.addEventListener("selectstart", (e) => {
    if (holding) return;
    holding = e.inputSource;
    log(`select: ${e.inputSource.targetRayMode} ${e.inputSource.hand ? "hand" : ""} [${e.inputSource.profiles.join(", ")}]`);
    const space = renderer.xr.getReferenceSpace();
    const pose = space && e.frame.getPose(e.inputSource.targetRaySpace, space);
    if (pose) {
      const m = new THREE.Matrix4().fromArray(pose.transform.matrix).premultiply(mover.rig.matrixWorld);
      pointAlong(new THREE.Ray(new THREE.Vector3().setFromMatrixPosition(m), new THREE.Vector3(0, 0, -1).transformDirection(m)));
    } else log("no pointing direction for that select");
    if (voice) beginTalking();
    else tell("This browser has no speech recognition, so voice does not work here yet.");
  });
  session.addEventListener("selectend", (e) => {
    if (e.inputSource !== holding) return;
    holding = null;
    void endTalking();
  });
  session.addEventListener("end", () => {
    log("left VR");
    if (holding) void endTalking();
    voice?.close();
    panel.visible = false;
    camera.position.set(0, 1.6, 0);
    camera.rotation.set(0, 0, 0);
    enterButton.disabled = false;
    setTimeout(resize);
  });
  enterButton.disabled = true;
  await renderer.xr.setSession(session);
  log(`entered VR, blend ${session.environmentBlendMode}`);
  const entered = frames;
  setTimeout(() => log(`VR drew ${frames - entered} frames in 3s, ${renderer.info.render.calls} parts, ${renderer.xr.getCamera().cameras.length} views`), 3000);
  panel.visible = true;
  tell(HELP_VR);
}

const vr = await navigator.xr?.isSessionSupported("immersive-vr").catch(() => false);
log(`immersive VR ${vr ? "supported" : "not supported"}`);
enterButton.hidden = !vr;
enterButton.onclick = () => void enterVR();

// Keep the world when a newer version of the preview page loads over this one.
const hot = PREVIEW ? window.claude?.hot : undefined;
hot?.snapshot(() => ({ world, typed: saidInput.value }));
const restore = (data: unknown) => {
  const saved = data as { world?: unknown; typed?: string } | null | undefined;
  const parsed = WorldSchema.safeParse(saved?.world);
  if (parsed.success) show(parsed.data);
  if (saved?.typed) saidInput.value = saved.typed;
};
if (hot?.ready) hot.ready(restore);
else restore(hot?.data);
try {
  // Signing in to an AI service leaves this page and comes back.
  restore(JSON.parse(sessionStorage.getItem(ASIDE) ?? "null"));
  sessionStorage.removeItem(ASIDE);
} catch {
  // Nothing was put aside.
}
