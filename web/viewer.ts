// The page inside a shared copy: look and walk around one saved world.
// It must stay unable to edit: import nothing here that asks Claude, listens or changes a world.
import * as THREE from "three";
import { WorldSchema } from "../shared/world.ts";
import { fromText, readModel } from "./models.ts";
import { keyboard, Mover } from "./move.ts";
import { Panel } from "./panel.ts";
import { WorldScene } from "./scene.ts";

const HELP_VR = "Pinch or pull the trigger, and hold to walk the way you are looking.";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const enterButton = $<HTMLButtonElement>("enter");
function tell(text: string) {
  $("status").textContent = text;
  $("caption").hidden = !text;
}

const renderer = new THREE.WebGLRenderer({ canvas: $<HTMLCanvasElement>("view"), antialias: true });
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType("local-floor");
const view = new WorldScene(renderer);
const panel = new Panel();
panel.say(HELP_VR);
const camera = new THREE.PerspectiveCamera(62, 1, 0.05, 2000);
camera.position.set(0, 1.6, 0);
camera.rotation.order = "YXZ";

/** Hands and controllers that are pinching now. A headset without thumbsticks can walk this way too. */
const pinching = new Set<XRInputSource>();
const mover = new Mover(keyboard(), () => ({ ahead: pinching.size ? 1 : 0, right: 0, turn: 0, fast: false }));
mover.rig.add(camera);
view.scene.add(mover.rig, panel.mesh);

const seconds = () => performance.now() / 1000;
try {
  const world = WorldSchema.parse(JSON.parse($("world").textContent!));
  if (world.name !== "Untitled world") document.title = $("name").textContent = world.name;
  const models = JSON.parse($("models").textContent!) as Record<string, string>;
  // One that can't be read is left out, and its thing shows its simpler shapes.
  await Promise.all(Object.entries(models).map(async ([key, file]) => view.addModel(key, await readModel(fromText(file)))).map((m) => m.catch(() => {})));
  view.show(world, seconds());
} catch {
  tell("This copy has no world in it, or it was damaged. Ask for a new one.");
}

function resize() {
  if (renderer.xr.isPresenting) return;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
addEventListener("resize", resize);
resize();

const eye = new THREE.Vector3();
const forward = new THREE.Vector3();
function readHead() {
  const head = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
  head.getWorldPosition(eye);
  head.getWorldDirection(forward);
}
let lastFrame = seconds();
renderer.setAnimationLoop(() => {
  const now = seconds();
  readHead();
  const turn = mover.step(now - lastFrame, forward);
  if (!renderer.xr.isPresenting) camera.rotation.y += turn;
  mover.rig.updateMatrixWorld();
  lastFrame = now;
  readHead();
  view.tick(now, eye);
  if (renderer.xr.isPresenting) panel.follow(eye, forward);
  renderer.render(view.scene, camera);
});

const canvas = renderer.domElement;
let drag: { x: number; y: number } | null = null;
canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId);
  drag = { x: e.clientX, y: e.clientY };
});
canvas.addEventListener("pointermove", (e) => {
  if (!drag) return;
  camera.rotation.y += (e.clientX - drag.x) * 0.003;
  camera.rotation.x = THREE.MathUtils.clamp(camera.rotation.x + (e.clientY - drag.y) * 0.003, -1.4, 1.4);
  drag = { x: e.clientX, y: e.clientY };
});
canvas.addEventListener("pointerup", () => (drag = null));
canvas.addEventListener("pointercancel", () => (drag = null));

async function enterVR() {
  let session: XRSession;
  try {
    session = await navigator.xr!.requestSession("immersive-vr", { requiredFeatures: ["local-floor"] });
  } catch {
    return tell("This browser could not open the VR view.");
  }
  tell("");
  session.addEventListener("selectstart", (e) => {
    pinching.add(e.inputSource);
    panel.visible = false; // they have found out how to walk
  });
  session.addEventListener("selectend", (e) => pinching.delete(e.inputSource));
  // Hands that go out of sight may never report letting go.
  session.addEventListener("inputsourceschange", (e) => e.removed.forEach((source) => pinching.delete(source)));
  session.addEventListener("end", () => {
    pinching.clear();
    panel.visible = false;
    camera.position.set(0, 1.6, 0);
    camera.rotation.set(0, 0, 0);
    enterButton.disabled = false;
    setTimeout(resize);
  });
  enterButton.disabled = true;
  await renderer.xr.setSession(session);
  panel.visible = true;
}
enterButton.hidden = !(await navigator.xr?.isSessionSupported("immersive-vr").catch(() => false));
enterButton.onclick = () => void enterVR();
