// Draws a world. The only file that would be replaced by a native app's own renderer.
import * as THREE from "three";
import type { Part, Sky, Thing, Vec3, World } from "../shared/world.ts";

const RAD = Math.PI / 180;
const GROW_SECONDS = 0.9;
const SPARKS = 36;
const GRID_TILE = 10; // meters

// Every shape fits a 1 m cube, so "size" is simply its scale.
const SHAPES: Record<Part["shape"], THREE.BufferGeometry> = {
  box: new THREE.BoxGeometry(1, 1, 1),
  sphere: new THREE.SphereGeometry(0.5, 20, 14),
  cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, 18),
  cone: new THREE.ConeGeometry(0.5, 1, 16),
  torus: new THREE.TorusGeometry(0.4, 0.1, 10, 32).rotateX(Math.PI / 2).scale(1, 5, 1),
  crystal: new THREE.OctahedronGeometry(0.5),
  disc: new THREE.CylinderGeometry(0.5, 0.5, 1, 40),
};

interface Copy {
  x: number;
  z: number;
  turn: number;
  scale: number;
  phase: number;
}
interface Built {
  thing: Thing;
  group: THREE.Group;
  copies: Copy[];
  meshes: THREE.InstancedMesh[];
  offsets: THREE.Matrix4[];
  halos: { points: THREE.Points; at: THREE.Vector3 }[];
  born: number;
  settled: boolean;
}

/** Same id, same layout, on every device and every visit. */
function randomFrom(text: string) {
  let a = 2166136261;
  for (const c of text) a = Math.imul(a ^ c.charCodeAt(0), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function layOut(thing: Thing): Copy[] {
  const random = randomFrom(thing.id);
  if (!thing.scatter) return [{ x: 0, z: 0, turn: 0, scale: 1, phase: random() * 6.28 }];
  const { count, radius, sizeVariation } = thing.scatter;
  return Array.from({ length: count }, (_, i) => {
    // A sunflower spiral with some jitter: even cover without visible rows.
    const r = radius * Math.sqrt((i + 0.5) / count);
    const angle = i * 2.39996 + (random() - 0.5) * 0.9;
    const jitter = (radius / Math.sqrt(count)) * 0.6;
    return {
      x: Math.cos(angle) * r + (random() - 0.5) * jitter,
      z: Math.sin(angle) * r + (random() - 0.5) * jitter,
      turn: random() * 6.28,
      scale: 1 + (random() * 2 - 1) * sizeVariation,
      phase: random() * 6.28,
    };
  });
}

/** Fine near the person and coarse far away, with faint patches so there is a sense of distance underfoot. */
function groundShape(): THREE.BufferGeometry {
  const shape = new THREE.RingGeometry(0.0001, 1, 72, 48);
  const at = shape.getAttribute("position");
  const random = randomFrom("ground");
  const shades = new Float32Array(at.count * 3);
  const uv = shape.getAttribute("uv");
  for (let i = 0; i < at.count; i++) {
    const r = Math.hypot(at.getX(i), at.getY(i));
    const stretch = (800 * r ** 4 + 12 * r) / Math.max(r, 1e-6);
    at.setXY(i, at.getX(i) * stretch, at.getY(i) * stretch);
    uv.setXY(i, at.getX(i) / GRID_TILE, at.getY(i) / GRID_TILE);
    shades.fill(0.86 + random() * 0.28, i * 3, i * 3 + 3);
  }
  return shape.setAttribute("color", new THREE.BufferAttribute(shades, 3)).rotateX(-Math.PI / 2);
}

/** One 10 m tile of grid: a line every meter and a stronger one every 5. A texture stays smooth in the distance. */
function gridTile(): THREE.Texture {
  const size = 1024;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  g.fillStyle = "#000";
  g.fillRect(0, 0, size, size);
  for (const strong of [false, true]) {
    g.fillStyle = strong ? "#fff" : "#777";
    const width = strong ? 6 : 3;
    for (let m = 0; m <= GRID_TILE; m++) {
      if ((m % 5 === 0) !== strong) continue;
      const at = (m / GRID_TILE) * size - width / 2;
      g.fillRect(at, 0, width, size);
      g.fillRect(0, at, size, width);
    }
  }
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 8;
  return texture;
}

function softDot(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const fade = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  fade.addColorStop(0, "rgba(255,255,255,1)");
  fade.addColorStop(0.35, "rgba(255,255,255,0.28)");
  fade.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = fade;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

export class WorldScene {
  readonly scene = new THREE.Scene();
  #things = new Map<string, Built>();
  #fog = new THREE.FogExp2(0xffffff, 0.01);
  #sky: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  #sun = new THREE.DirectionalLight(0xffffff, 2);
  #ambient = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
  #ground: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  #stars: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  #marker: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  #dot = softDot();
  #forming = new THREE.Group();
  #ripples: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>[] = [];
  #sparks: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  #shownSky: Sky | null = null;

  constructor() {
    this.#sky = new THREE.Mesh(
      new THREE.SphereGeometry(900, 32, 24),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: {
          top: { value: new THREE.Color() },
          horizon: { value: new THREE.Color() },
          light: { value: new THREE.Color() },
          sun: { value: new THREE.Vector3(0, 1, 0) },
        },
        vertexShader: `varying vec3 dir; void main(){ dir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: `uniform vec3 top, horizon, light, sun; varying vec3 dir;
          void main(){
            vec3 d = normalize(dir);
            vec3 c = mix(horizon, top, pow(clamp(d.y, 0.0, 1.0), 0.55));
            float near = max(dot(d, sun), 0.0);
            c += light * (smoothstep(0.9993, 0.9997, near) + 0.22 * pow(near, 24.0)) * step(-0.12, sun.y);
            gl_FragColor = vec4(c, 1.0);
            #include <colorspace_fragment>
          }`,
      }),
    );
    this.#ground = new THREE.Mesh(groundShape(), new THREE.MeshStandardMaterial({ roughness: 1, vertexColors: true, emissiveMap: gridTile() }));
    const random = randomFrom("stars");
    const positions = new Float32Array(1400 * 3);
    for (let i = 0; i < 1400; i++) {
      const y = 0.03 + random() * 0.97;
      const a = random() * 6.2832;
      const r = Math.sqrt(1 - y * y);
      positions.set([Math.cos(a) * r * 850, y * 850, Math.sin(a) * r * 850], i * 3);
    }
    const starShape = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(positions, 3));
    this.#stars = new THREE.Points(
      starShape,
      new THREE.PointsMaterial({ size: 4, map: this.#dot, transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }),
    );
    this.#marker = new THREE.Mesh(
      new THREE.RingGeometry(0.22, 0.28, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false, fog: false }),
    );
    this.#marker.visible = false;
    this.#marker.renderOrder = 10;
    for (let i = 0; i < 3; i++) {
      const ripple = new THREE.Mesh(
        new THREE.RingGeometry(0.94, 1, 56).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: 0xffd9b0, transparent: true, depthWrite: false, fog: false }),
      );
      this.#ripples.push(ripple);
      this.#forming.add(ripple);
    }
    this.#sparks = new THREE.Points(
      new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(SPARKS * 3), 3)),
      new THREE.PointsMaterial({ color: 0xffd9b0, map: this.#dot, transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }),
    );
    this.#sparks.frustumCulled = false;
    this.#forming.add(this.#sparks);
    this.#forming.visible = false;
    this.scene.add(this.#forming);
    this.#sky.renderOrder = -2;
    this.#stars.renderOrder = -1;
    this.scene.fog = this.#fog;
    this.scene.background = new THREE.Color(); // behind the sky, so a gap is never black
    this.scene.add(this.#sky, this.#stars, this.#ground, this.#sun, this.#ambient, this.#marker);
  }

  /** Make the scene match the world. Untouched things keep their objects and their motion. */
  show(world: World, now: number) {
    if (world.sky !== this.#shownSky) this.#showSky(world.sky);
    this.#gridTarget = world.things.length ? 0.15 : 1;
    const keep = new Set<string>();
    for (const thing of world.things) {
      keep.add(thing.id);
      const old = this.#things.get(thing.id);
      if (old?.thing === thing) continue;
      if (old) this.#discard(old);
      this.#things.set(thing.id, this.#build(thing, old ? old.born : now));
    }
    for (const [id, built] of this.#things) {
      if (keep.has(id)) continue;
      this.#discard(built);
      this.#things.delete(id);
    }
  }

  /** Bright in an empty world, then a faint guide once there is something to look at. */
  #gridStrength = 1;
  #gridTarget = 1;

  #showSky(sky: Sky) {
    this.#shownSky = sky;
    const u = this.#sky.material.uniforms;
    (u.top!.value as THREE.Color).set(sky.top);
    (u.horizon!.value as THREE.Color).set(sky.horizon);
    (u.light!.value as THREE.Color).set(sky.light);
    const h = sky.sunHeight * RAD;
    const sun = new THREE.Vector3(-0.45 * Math.cos(h), Math.sin(h), -0.89 * Math.cos(h)).normalize();
    (u.sun!.value as THREE.Vector3).copy(sun);
    this.#fog.color.set(sky.horizon);
    (this.scene.background as THREE.Color).set(sky.horizon);
    this.#fog.density = 0.0015 + sky.fog * sky.fog * 0.06;
    this.#ground.material.color.set(sky.ground);
    // The lines light themselves, so they show however dark the world gets.
    this.#ground.material.emissive.set(sky.horizon).lerp(new THREE.Color("#bfe9ff"), 0.6);
    this.#sun.color.set(sky.light);
    this.#sun.intensity = 2.6 * sky.brightness * Math.min(1, Math.max(0.12, (sky.sunHeight + 8) / 20));
    this.#sun.position.copy(sun).setY(Math.max(sun.y, 0.15)).multiplyScalar(100);
    this.#ambient.color.set(sky.top).lerp(new THREE.Color(sky.light), 0.5);
    this.#ambient.groundColor.set(sky.ground);
    this.#ambient.intensity = 1.7 * sky.brightness;
    this.#stars.material.opacity = sky.stars;
    this.#stars.visible = sky.stars > 0;
  }

  #build(thing: Thing, born: number): Built {
    const group = new THREE.Group();
    group.position.set(...thing.at);
    group.rotation.y = thing.turn * RAD;
    group.scale.setScalar(thing.scale);
    const copies = layOut(thing);
    const built: Built = { thing, group, copies, meshes: [], offsets: [], halos: [], born, settled: false };
    for (const part of thing.parts) {
      const material = new THREE.MeshStandardMaterial({
        color: part.color,
        emissive: part.color,
        emissiveIntensity: part.glow * 1.1,
        roughness: 0.8,
        flatShading: part.shape === "crystal",
        transparent: part.opacity < 1,
        opacity: part.opacity,
        depthWrite: part.opacity > 0.6,
      });
      const mesh = new THREE.InstancedMesh(SHAPES[part.shape], material, copies.length);
      mesh.userData.thingId = thing.id;
      mesh.frustumCulled = false; // copies move, and stale bounds would make them vanish
      group.add(mesh);
      built.meshes.push(mesh);
      const [rx, ry, rz] = part.rotate;
      built.offsets.push(
        new THREE.Matrix4().compose(
          new THREE.Vector3(...part.at),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(rx * RAD, ry * RAD, rz * RAD)),
          new THREE.Vector3(...part.size),
        ),
      );
      if (part.glow > 0.3) {
        const shape = new THREE.BufferGeometry().setAttribute(
          "position",
          new THREE.BufferAttribute(new Float32Array(copies.length * 3), 3),
        );
        const points = new THREE.Points(
          shape,
          new THREE.PointsMaterial({
            size: Math.min(Math.max(...part.size) * 2.6 * thing.scale, 60),
            map: this.#dot,
            color: part.color,
            transparent: true,
            opacity: part.glow * 0.4,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          }),
        );
        points.frustumCulled = false;
        group.add(points);
        built.halos.push({ points, at: new THREE.Vector3(...part.at) });
      }
    }
    this.scene.add(group);
    this.#pose(built, performance.now() / 1000);
    return built;
  }

  #discard(built: Built) {
    this.scene.remove(built.group);
    for (const mesh of built.meshes) {
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    }
    for (const { points } of built.halos) {
      points.geometry.dispose();
      (points.material as THREE.Material).dispose();
    }
  }

  #copyMatrix = new THREE.Matrix4();
  #matrix = new THREE.Matrix4();
  #position = new THREE.Vector3();
  #rotation = new THREE.Quaternion();
  #euler = new THREE.Euler();
  #scale = new THREE.Vector3();

  #pose(b: Built, now: number) {
    const age = Math.max(0, now - b.born);
    b.copies.forEach((copy, i) => {
      const t = Math.min(1, Math.max(0, (age - (i / b.copies.length) * 0.8) / GROW_SECONDS));
      const grown = 1 - (1 - t) ** 3 * Math.cos(t * 5); // springs up slightly past full size, then rests
      let { x, z } = copy;
      let y = 0;
      let turn = copy.turn;
      let lean = 0;
      let size = copy.scale * Math.max(grown, 0.0001);
      const p = now + copy.phase;
      switch (b.thing.motion) {
        case "spin": turn += now * 0.6; break;
        case "bob": y = 0.15 * (1 + Math.sin(p * 1.3)); break;
        case "sway": lean = 0.045 * Math.sin(p * 1.1); break;
        case "pulse": size *= 1 + 0.06 * Math.sin(p * 2); break;
        case "drift":
          x += 0.8 * Math.sin(p * 0.31);
          z += 0.8 * Math.cos(p * 0.23);
          y = 0.2 * (1 + Math.sin(p * 0.5));
          break;
      }
      this.#copyMatrix.compose(
        this.#position.set(x, y, z),
        this.#rotation.setFromEuler(this.#euler.set(lean, turn, lean * 0.6)),
        this.#scale.setScalar(size),
      );
      b.meshes.forEach((mesh, j) => mesh.setMatrixAt(i, this.#matrix.multiplyMatrices(this.#copyMatrix, b.offsets[j]!)));
      for (const { points, at } of b.halos) {
        this.#position.copy(at).applyMatrix4(this.#copyMatrix);
        points.geometry.getAttribute("position").setXYZ(i, this.#position.x, this.#position.y, this.#position.z);
      }
    });
    for (const mesh of b.meshes) mesh.instanceMatrix.needsUpdate = true;
    for (const { points } of b.halos) points.geometry.getAttribute("position").needsUpdate = true;
    b.settled = b.thing.motion === "none" && age > GROW_SECONDS + 0.8;
  }

  /** Call once per frame. Time is in seconds, on the performance.now() clock. */
  tick(now: number, eye: THREE.Vector3) {
    for (const built of this.#things.values()) if (!built.settled) this.#pose(built, now);
    this.#gridStrength += (this.#gridTarget - this.#gridStrength) * 0.03;
    this.#ground.material.emissiveIntensity = this.#gridStrength;
    this.#sky.position.set(eye.x, 0, eye.z);
    this.#stars.position.set(eye.x, 0, eye.z);
    if (this.#forming.visible) this.#tickForming(now);
    if (this.#marker.visible) this.#marker.scale.setScalar(1 + 0.12 * Math.sin(now * 4));
  }

  /** Light gathers where Claude is about to build. Pass null when it is done. */
  form(at: Vec3 | null, eye: THREE.Vector3) {
    this.#forming.visible = at !== null;
    if (!at) return;
    this.#forming.position.set(at[0], at[1] + 0.05, at[2]);
    // Far spots get a bigger effect, so it looks about the same size from where the person stands.
    this.#forming.scale.setScalar(THREE.MathUtils.clamp(this.#forming.position.distanceTo(eye) / 9, 0.4, 8));
    this.#sparks.material.size = 0.22 * this.#forming.scale.x;
  }

  #tickForming(now: number) {
    this.#ripples.forEach((ripple, i) => {
      const t = (now * 0.45 + i / 3) % 1;
      ripple.scale.setScalar(1.6 * (1 - t) + 0.05); // rings close in on the spot
      ripple.material.opacity = Math.sin(t * Math.PI) * 0.8;
    });
    const at = this.#sparks.geometry.getAttribute("position");
    for (let i = 0; i < SPARKS; i++) {
      const t = (now * 0.35 + i / SPARKS) % 1;
      const angle = i * 2.4 + now * 1.6;
      const r = 1.1 * (1 - t) ** 1.5;
      at.setXYZ(i, Math.cos(angle) * r, t * 2.2, Math.sin(angle) * r);
    }
    at.needsUpdate = true;
  }

  #raycaster = new THREE.Raycaster();

  /** Where a pointing ray lands: on a thing, on the ground, or out in the sky. */
  point(ray: THREE.Ray): { at: Vec3; thingId: string | null } {
    this.#raycaster.ray.copy(ray);
    this.#raycaster.far = 400;
    const meshes = [...this.#things.values()].flatMap((b) => b.meshes);
    for (const mesh of meshes) mesh.computeBoundingSphere();
    const hit = this.#raycaster.intersectObjects(meshes, false)[0];
    if (hit) return { at: hit.point.toArray(), thingId: hit.object.userData.thingId as string };
    const ground = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    if (ground && ground.distanceTo(ray.origin) < 150) return { at: ground.toArray(), thingId: null };
    return { at: ray.at(40, new THREE.Vector3()).toArray(), thingId: null };
  }

  mark(at: Vec3 | null) {
    this.#marker.visible = at !== null;
    if (at) this.#marker.position.set(at[0], at[1] + 0.03, at[2]);
  }
}
