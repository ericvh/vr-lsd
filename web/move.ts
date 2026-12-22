// Moving through the world. Each way of moving (keyboard now, thumbsticks, hands or flying later) only has
// to say which way the person wants to go. Mover turns that into steps, for the screen and VR alike.
import * as THREE from "three";

export interface Intent {
  /** 1 is ahead, -1 is back. */
  ahead: number;
  /** 1 is right, -1 is left. */
  right: number;
  /** 1 turns right, -1 turns left. */
  turn: number;
  fast: boolean;
}
export type MoveSource = () => Intent;

const WALK = 3.2; // meters per second
const RUN = 9;
const TURN = 1.7; // radians per second
const EDGE = 300; // meters from the start, well inside the ground that is drawn

export class Mover {
  /** Carries the camera. In VR the headset moves within it, so walking works there too. */
  readonly rig = new THREE.Group();
  #sources: MoveSource[];
  #speed = new THREE.Vector3();
  #want = new THREE.Vector3();
  #side = new THREE.Vector3();

  constructor(...sources: MoveSource[]) {
    this.#sources = sources;
  }

  /** Moves along the way the person faces, and returns how far to turn, in radians. */
  step(elapsed: number, facing: THREE.Vector3): number {
    const dt = Math.min(elapsed, 0.1); // no leaps after a pause
    let ahead = 0;
    let right = 0;
    let turn = 0;
    let fast = false;
    for (const source of this.#sources) {
      const s = source();
      ahead += s.ahead;
      right += s.right;
      turn += s.turn;
      fast ||= s.fast;
    }
    this.#want.copy(facing).setY(0).normalize();
    this.#side.set(-this.#want.z, 0, this.#want.x);
    this.#want.multiplyScalar(ahead).addScaledVector(this.#side, right).clampLength(0, 1).multiplyScalar(fast ? RUN : WALK);
    this.#speed.lerp(this.#want, 1 - Math.exp(-12 * dt)); // eases in and out of each step
    if (this.#speed.lengthSq() < 1e-4) this.#speed.set(0, 0, 0);
    this.rig.position.addScaledVector(this.#speed, dt).clampLength(0, EDGE);
    return -THREE.MathUtils.clamp(turn, -1, 1) * TURN * dt;
  }
}

const KEYS: Record<string, Partial<Record<"ahead" | "right" | "turn", number>>> = {
  KeyW: { ahead: 1 },
  KeyS: { ahead: -1 },
  KeyA: { right: -1 },
  KeyD: { right: 1 },
  ArrowUp: { ahead: 1 },
  ArrowDown: { ahead: -1 },
  ArrowLeft: { turn: -1 },
  ArrowRight: { turn: 1 },
};

/** W A S D to walk, arrows to walk and turn, Shift to run. Keys typed into a field are left alone. */
export function keyboard(): MoveSource {
  const held = new Set<string>();
  let fast = false;
  const typing = (e: KeyboardEvent) => {
    const at = e.target;
    if (at instanceof HTMLSelectElement || at instanceof HTMLTextAreaElement) return true;
    // Arrows have nothing to do in an empty box, so they can still walk.
    return at instanceof HTMLInputElement && !(at.value === "" && e.code.startsWith("Arrow"));
  };
  addEventListener("keydown", (e) => {
    fast = e.shiftKey;
    if (!(e.code in KEYS) || e.ctrlKey || e.metaKey || e.altKey || typing(e)) return;
    e.preventDefault();
    held.add(e.code);
  });
  addEventListener("keyup", (e) => {
    fast = e.shiftKey;
    held.delete(e.code);
    if (e.key === "Meta") held.clear(); // macOS does not report other keys let go while Command is down
  });
  // A key let go while another window or a text box has the focus would otherwise stay stuck.
  addEventListener("blur", () => held.clear());
  addEventListener("focusin", (e) => e.target instanceof HTMLInputElement && held.clear());
  return () => {
    const sum = { ahead: 0, right: 0, turn: 0 };
    for (const code of held) for (const [way, n] of Object.entries(KEYS[code]!)) sum[way as keyof typeof sum] += n;
    return { ...sum, fast };
  };
}
