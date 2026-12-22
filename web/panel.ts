// The floating caption in VR: what to do, what was heard, what went wrong.
import * as THREE from "three";

export class Panel {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  #canvas = document.createElement("canvas");
  #texture: THREE.CanvasTexture;
  #text = "";
  #target = new THREE.Vector3();
  #placed = false;

  constructor() {
    this.#canvas.width = 1024;
    this.#canvas.height = 256;
    this.#texture = new THREE.CanvasTexture(this.#canvas);
    this.#texture.colorSpace = THREE.SRGBColorSpace;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(0.96, 0.24),
      new THREE.MeshBasicMaterial({ map: this.#texture, transparent: true, depthTest: false, fog: false }),
    );
    this.mesh.renderOrder = 20;
    this.mesh.visible = false;
  }

  set visible(on: boolean) {
    this.mesh.visible = on;
    this.#placed = false;
  }

  say(text: string) {
    if (text === this.#text) return;
    this.#text = text;
    const g = this.#canvas.getContext("2d")!;
    g.clearRect(0, 0, 1024, 256);
    g.font = "500 44px system-ui, sans-serif";
    let lines: string[] = [""];
    for (const word of text.split(" ")) {
      const longer = `${lines.at(-1)} ${word}`.trim();
      if (g.measureText(longer).width > 900) lines.push(word);
      else lines[lines.length - 1] = longer;
    }
    if (lines.length > 3) lines = ["… " + lines.at(-3), ...lines.slice(-2)]; // the newest words matter most
    const width = Math.max(...lines.map((l) => g.measureText(l).width)) + 88;
    const height = lines.length * 58 + 44;
    g.fillStyle = "rgba(18, 16, 34, 0.78)";
    g.beginPath();
    g.roundRect(512 - width / 2, 128 - height / 2, width, height, 34);
    g.fill();
    g.fillStyle = "#fff";
    g.textAlign = "center";
    g.textBaseline = "middle";
    lines.forEach((line, i) => g.fillText(line, 512, 128 + (i - (lines.length - 1) / 2) * 58));
    this.#texture.needsUpdate = true;
  }

  /** Drift along in front of the person instead of being stuck to their face. */
  follow(eye: THREE.Vector3, forward: THREE.Vector3) {
    this.#target.copy(forward).setY(0).normalize().multiplyScalar(1.7).add(eye);
    this.#target.y = eye.y - 0.42;
    this.mesh.position.lerp(this.#target, this.#placed ? 0.05 : 1);
    this.#placed = true;
    this.mesh.lookAt(eye);
  }
}
