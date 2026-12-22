// Draws a world. The only file that would be replaced by a native app's own renderer.
import * as THREE from "three";
import type { Part, Sky, Style, Thing, Vec3, World } from "../shared/world.ts";
import { modelKey } from "../shared/models.ts";
import type { Drawn } from "./models.ts";
import { drawFromPoints, fromPoints, grown, isOpen } from "./shapes.ts";

const RAD = Math.PI / 180;
const GROW_SECONDS = 0.9;
const SPARKS = 36;
const GRID_TILE = 10; // meters
const PATCH_TILE = 4 * GRID_TILE;

// Every shape fits a 1 m cube, so "size" is simply its scale.
type Basic = Exclude<Part["shape"], "turned" | "tube" | "cutout">;
const shapes = (round: number, rings: number): Record<Basic, THREE.BufferGeometry> => ({
  box: new THREE.BoxGeometry(1, 1, 1),
  sphere: new THREE.SphereGeometry(0.5, round, rings),
  cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, round),
  cone: new THREE.ConeGeometry(0.5, 1, round),
  torus: new THREE.TorusGeometry(0.4, 0.1, Math.ceil(rings * 0.7), round * 2).rotateX(Math.PI / 2).scale(1, 5, 1),
  crystal: new THREE.OctahedronGeometry(0.5),
  disc: new THREE.CylinderGeometry(0.5, 0.5, 1, round * 2),
});
// Wireframes look best with few lines, realistic surfaces with smooth curves.
const SHAPES: Record<Style, ReturnType<typeof shapes>> = {
  wireframe: shapes(9, 6),
  cartoon: shapes(20, 14),
  realistic: shapes(36, 24),
};
const OUTLINE = 0.022; // meters of ink around cartoon shapes
const MODEL_TRIANGLES = 300_000; // for all detailed models together, which a standalone headset can still draw
const FADE_SECONDS = 1.6; // how long a sketch lingers while the finished thing fills it in

interface Copy {
  x: number;
  z: number;
  turn: number;
  scale: number;
  phase: number;
}
interface Built {
  thing: Thing;
  /** The detailed model it shows in place of its parts. */
  model: Drawn | null;
  group: THREE.Group;
  copies: Copy[];
  meshes: THREE.InstancedMesh[];
  /** Where each mesh sits in the thing. More than one when the part repeats in a ring. */
  offsets: THREE.Matrix4[][];
  /** Shapes made for this thing alone, to free with it. */
  ownShapes: THREE.BufferGeometry[];
  /** Which part each mesh draws, because cartoon parts have a second mesh for their outline. */
  partOf: number[];
  /** When each part begins to appear. Later parts wait their turn. */
  partBorn: number[];
  halos: { points: THREE.Points; at: THREE.Vector3[] }[];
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

/** Fine near the person and coarse far away. It moves with them in whole tiles, so its pattern stays put. */
function groundShape(): THREE.BufferGeometry {
  const shape = new THREE.RingGeometry(0.0001, 1, 72, 48);
  const at = shape.getAttribute("position");
  const uv = shape.getAttribute("uv");
  for (let i = 0; i < at.count; i++) {
    const r = Math.hypot(at.getX(i), at.getY(i));
    const stretch = (800 * r ** 4 + 12 * r) / Math.max(r, 1e-6);
    at.setXY(i, at.getX(i) * stretch, at.getY(i) * stretch);
    uv.setXY(i, at.getX(i) / GRID_TILE, at.getY(i) / GRID_TILE);
  }
  return shape.rotateX(-Math.PI / 2);
}

/** Faint patches, so there is a sense of distance underfoot. */
function patchTile(): THREE.Texture {
  const size = 32;
  const random = randomFrom("ground");
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) data.fill(255 * (0.78 + random() * 0.22), i * 4, i * 4 + 3).fill(255, i * 4 + 3, i * 4 + 4);
  const tile = new THREE.DataTexture(data, size, size);
  tile.wrapS = tile.wrapT = THREE.RepeatWrapping;
  tile.repeat.setScalar(GRID_TILE / PATCH_TILE);
  tile.magFilter = THREE.LinearFilter;
  tile.minFilter = THREE.LinearMipmapLinearFilter;
  tile.generateMipmaps = true;
  tile.needsUpdate = true;
  return tile;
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

/** Soft blotches that keep realistic surfaces from looking like plastic. */
function grain(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  g.fillStyle = "#999";
  g.fillRect(0, 0, 256, 256);
  const random = randomFrom("grain");
  for (let i = 0; i < 2600; i++) {
    const shade = Math.floor(random() * 255);
    const r = 1 + random() * random() * 14;
    const x = random() * 256;
    const y = random() * 256;
    g.fillStyle = `rgba(${shade},${shade},${shade},0.16)`;
    for (const dx of [-256, 0, 256]) for (const dy of [-256, 0, 256]) {
      g.beginPath();
      g.arc(x + dx, y + dy, r, 0, 7);
      g.fill();
    }
  }
  const texture = new THREE.CanvasTexture(c);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(2, 2);
  return texture;
}

/** Three flat bands of light, for cartoon shading. */
function toonBands(): THREE.Texture {
  const bands = new THREE.DataTexture(new Uint8Array([110, 180, 255]), 3, 1, THREE.RedFormat);
  bands.needsUpdate = true;
  return bands;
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

  #renderer: THREE.WebGLRenderer;
  #style: Style | null = null;
  #grain = grain();
  #bands = toonBands();
  #surroundings: THREE.WebGLRenderTarget | null = null;
  /** Sketches on their way out while the finished thing fills in. */
  #fading: { built: Built; since: number }[] = [];

  constructor(renderer: THREE.WebGLRenderer) {
    this.#renderer = renderer;
    renderer.shadowMap.enabled = true;
    const cast = this.#sun.shadow;
    cast.mapSize.set(2048, 2048);
    cast.camera = new THREE.OrthographicCamera(-32, 32, 32, -32, 1, 220);
    cast.bias = -0.0004;
    cast.normalBias = 0.16;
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
    this.#ground = new THREE.Mesh(groundShape(), new THREE.MeshStandardMaterial({ roughness: 1, map: patchTile(), emissiveMap: gridTile() }));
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
    this.scene.add(this.#sky, this.#stars, this.#ground, this.#sun, this.#sun.target, this.#ambient, this.#marker);
    this.#ground.receiveShadow = true;
  }

  #models = new Map<string, Drawn>();
  /** Makes a detailed model available. Things that want it use it from the next show(). */
  addModel(key: string, model: Drawn) {
    this.#models.set(key, model);
  }

  /** Make the scene match the world. Untouched things keep their objects and their motion. */
  show(world: World, now: number) {
    const restyled = world.style !== this.#style;
    if (restyled || world.sky !== this.#shownSky) this.#showSky(world.sky, world.style);
    this.#style = world.style;
    this.#gridTarget = !world.things.length ? 1 : world.style === "wireframe" ? 0.5 : world.style === "realistic" ? 0 : 0.15;
    const keep = new Set<string>();
    let room = world.style === "wireframe" ? 0 : MODEL_TRIANGLES; // a wireframe of so many triangles is only a blur
    for (const thing of world.things) {
      keep.add(thing.id);
      const old = this.#things.get(thing.id);
      let model = (thing.model && !thing.draft && this.#models.get(modelKey(thing.model))) || null;
      const cost = model ? model.triangles * (thing.scatter?.count ?? 1) : 0;
      if (cost > room) model = null;
      else room -= cost;
      if (old?.thing === thing && old.model === model && !restyled) continue;
      const filling = old?.thing.draft && !thing.draft;
      const arriving = model !== null && old !== undefined && !old.model && !restyled;
      this.#things.set(thing.id, this.#build(thing, now, filling || arriving ? undefined : old?.partBorn, model));
      if (old && arriving && !filling) {
        // The parts turn back into a sketch, which fades as the model grows through it.
        this.#fading.push({ built: this.#build({ ...thing, draft: true }, now, thing.parts.map(() => -100)), since: now });
        this.#discard(old);
      } else if (old && filling) this.#fading.push({ built: old, since: now });
      else if (old) this.#discard(old);
    }
    for (const [id, built] of this.#things) {
      if (keep.has(id)) continue;
      this.#discard(built);
      this.#things.delete(id);
    }
  }

  /** Bright in an empty world, then a faint guide once there is something to look at. */
  #toSun = new THREE.Vector3(0, 1, 0);
  #gridStrength = 1;
  #gridTarget = 1;
  #ticked = 0;

  #showSky(sky: Sky, style: Style) {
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
    this.#toSun.copy(sun).setY(Math.max(sun.y, 0.15));
    this.#sun.target.position.set(0, 0, 0);
    this.#sun.position.copy(this.#toSun).multiplyScalar(100);
    this.#ambient.color.set(sky.top).lerp(new THREE.Color(sky.light), 0.5);
    this.#ambient.groundColor.set(sky.ground);
    this.#ambient.intensity = 1.7 * sky.brightness;
    const realistic = style === "realistic";
    this.#renderer.toneMappingExposure = 1.3;
    this.#renderer.toneMapping = realistic ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
    this.#sun.castShadow = realistic;
    if (realistic) {
      this.#ambient.intensity *= 0.8; // the rest comes from the sky all around
      this.#sun.intensity *= 1.5;
      this.#lightFromSky(sky);
    } else this.scene.environment = null;
    this.#stars.material.opacity = sky.stars;
    this.#stars.visible = sky.stars > 0;
  }

  /** Lets realistic surfaces pick up the colors of the sky and ground around them. */
  #lightFromSky(sky: Sky) {
    const around = new THREE.Scene();
    const dome = new THREE.Mesh(this.#sky.geometry, this.#sky.material);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(800, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: sky.ground }));
    floor.position.y = -20;
    around.add(dome, floor);
    const baker = new THREE.PMREMGenerator(this.#renderer);
    const baked = baker.fromScene(around, 0.03, 1, 1000);
    baker.dispose();
    floor.geometry.dispose();
    floor.material.dispose();
    this.#surroundings?.dispose();
    this.#surroundings = baked;
    this.scene.environment = baked.texture;
    this.scene.environmentIntensity = 1.3 * sky.brightness;
  }

  #material(part: Part, style: Style, draft: boolean): THREE.Material {
    if (draft || style === "wireframe") {
      return new THREE.MeshBasicMaterial({
        color: draft ? 0x9fe4ff : new THREE.Color(part.color).lerp(new THREE.Color(0xffffff), 0.25),
        wireframe: true,
        transparent: true,
        opacity: draft ? 0.75 : 0.9,
        depthWrite: false,
      });
    }
    const metal = part.metal ?? 0;
    const common = {
      side: isOpen(part) ? THREE.DoubleSide : THREE.FrontSide,
      color: part.color,
      emissive: part.color,
      emissiveIntensity: part.glow * 1.1,
      transparent: part.opacity < 1,
      opacity: part.opacity,
      depthWrite: part.opacity > 0.6,
    };
    if (style === "cartoon") return new THREE.MeshToonMaterial({ ...common, gradientMap: this.#bands });
    return new THREE.MeshStandardMaterial({
      ...common,
      roughness: part.shape === "crystal" || part.opacity < 1 ? 0.12 : 0.95 - 0.55 * metal,
      metalness: metal,
      roughnessMap: this.#grain,
      bumpMap: this.#grain,
      bumpScale: 1.5 * (1 - metal),
      flatShading: part.shape === "crystal",
    });
  }

  #build(thing: Thing, now: number, births: number[] = [], model: Drawn | null = null): Built {
    const style = this.#style ?? "cartoon";
    const group = new THREE.Group();
    group.position.set(...thing.at);
    group.rotation.y = thing.turn * RAD;
    group.scale.setScalar(thing.scale);
    const copies = layOut(thing);
    const built: Built = { thing, model, group, copies, meshes: [], offsets: [], ownShapes: [], partOf: [], partBorn: [], halos: [], settled: false };
    if (model) this.#buildModel(built, model, style, births[0] ?? now);
    else thing.parts.forEach((part, index) => {
      built.partBorn.push(births[index] ?? now + (index - births.length) * (thing.draft ? 0.05 : 0.13));
      const plain = !thing.draft && style !== "wireframe";
      const [rx, ry, rz] = part.rotate;
      const look = thing.draft ? "wireframe" : style;
      const own = fromPoints(part) ? drawFromPoints(part, look) : null;
      const ring = Array.from({ length: part.ring ?? 1 }, (_, i, all = part.ring ?? 1) => new THREE.Matrix4().makeRotationY((i / all) * Math.PI * 2));
      const place = new THREE.Matrix4().compose(
        new THREE.Vector3(...part.at),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rx * RAD, ry * RAD, rz * RAD)),
        new THREE.Vector3(1, 1, 1),
      );
      const bounds = new THREE.Box3();
      if (own) bounds.setFromBufferAttribute(own.getAttribute("position") as THREE.BufferAttribute);
      const middle = own ? bounds.getCenter(new THREE.Vector3()) : new THREE.Vector3();
      const size = own ? bounds.getSize(new THREE.Vector3()).toArray() : part.size!;
      const draw = (material: THREE.Material, extra: number) => {
        const shape = own ? (extra ? grown(own, extra / 2) : own) : SHAPES[look][part.shape as Basic];
        if (own) built.ownShapes.push(shape);
        const stretch = own ? new THREE.Vector3(1, 1, 1) : new THREE.Vector3(...size).addScalar(extra);
        const mesh = new THREE.InstancedMesh(shape, material, copies.length * ring.length);
        mesh.userData.thingId = thing.id;
        mesh.frustumCulled = false; // copies move, and stale bounds would make them vanish
        mesh.castShadow = mesh.receiveShadow = plain && part.opacity > 0.6;
        group.add(mesh);
        built.meshes.push(mesh);
        built.partOf.push(index);
        built.offsets.push(ring.map((turn) => turn.clone().multiply(place).scale(stretch)));
      };
      draw(this.#material(part, style, thing.draft), 0);
      // The thinnest parts would drown in ink.
      const thinnest = part.shape === "tube" ? Math.min(part.width ?? 0.1, part.widthEnd ?? 1e9) : Math.min(...size);
      if (plain && style === "cartoon" && part.opacity === 1 && part.glow < 0.7 && thinnest > OUTLINE * 2) {
        const ink = new THREE.Color(part.color).multiplyScalar(0.16);
        draw(new THREE.MeshBasicMaterial({ color: ink, side: THREE.BackSide }), (OUTLINE * 2) / thing.scale);
      }
      if (plain && part.glow > 0.3) {
        const shape = new THREE.BufferGeometry().setAttribute(
          "position",
          new THREE.BufferAttribute(new Float32Array(copies.length * ring.length * 3), 3),
        );
        const points = new THREE.Points(
          shape,
          new THREE.PointsMaterial({
            size: Math.min(Math.max(...size) * 2.6 * thing.scale, 60),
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
        built.halos.push({ points, at: ring.map((turn) => middle.clone().applyMatrix4(place).applyMatrix4(turn)) });
      }
    });
    this.scene.add(group);
    this.#pose(built, now);
    return built;
  }

  #buildModel(built: Built, model: Drawn, style: Style, born: number) {
    built.partBorn.push(born);
    const draw = (shape: THREE.BufferGeometry, material: THREE.Material, shadows: boolean) => {
      const mesh = new THREE.InstancedMesh(shape, material, built.copies.length);
      mesh.userData.thingId = built.thing.id;
      mesh.frustumCulled = false;
      mesh.castShadow = mesh.receiveShadow = shadows;
      built.group.add(mesh);
      built.meshes.push(mesh);
      built.partOf.push(0);
      built.offsets.push([new THREE.Matrix4()]);
    };
    for (const { shape, thin } of model.pieces) {
      const common = { vertexColors: true, side: thin ? THREE.DoubleSide : THREE.FrontSide };
      draw(shape, style === "cartoon" ? new THREE.MeshToonMaterial({ ...common, gradientMap: this.#bands }) : new THREE.MeshStandardMaterial({ ...common, roughness: 0.9 }), true);
    }
    if (style !== "cartoon") return;
    for (const shape of model.ink(OUTLINE / built.thing.scale)) draw(shape, new THREE.MeshBasicMaterial({ color: 0x1a140f, side: THREE.BackSide }), false);
  }

  #discard(built: Built) {
    this.scene.remove(built.group);
    for (const mesh of built.meshes) {
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    }
    for (const shape of built.ownShapes) shape.dispose();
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
    let growing = false;
    const sizeNow = (index: number, copy: number) => {
      const t = Math.min(1, Math.max(0, (now - b.partBorn[index]! - (copy / b.copies.length) * 0.8) / GROW_SECONDS));
      if (t < 1) growing = true;
      return Math.max(1 - (1 - t) ** 3 * Math.cos(t * 5), 0.0001); // springs slightly past full size, then rests
    };
    b.copies.forEach((copy, i) => {
      let { x, z } = copy;
      let y = 0;
      let turn = copy.turn;
      let lean = 0;
      let size = copy.scale;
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
      b.meshes.forEach((mesh, j) => {
        const offsets = b.offsets[j]!;
        this.#scale.setScalar(sizeNow(b.partOf[j]!, i));
        offsets.forEach((offset, k) => {
          this.#matrix.multiplyMatrices(this.#copyMatrix, offset);
          mesh.setMatrixAt(i * offsets.length + k, this.#matrix.scale(this.#scale));
        });
      });
      for (const { points, at } of b.halos) {
        at.forEach((spot, k) => {
          this.#position.copy(spot).applyMatrix4(this.#copyMatrix);
          points.geometry.getAttribute("position").setXYZ(i * at.length + k, this.#position.x, this.#position.y, this.#position.z);
        });
      }
    });
    for (const mesh of b.meshes) mesh.instanceMatrix.needsUpdate = true;
    for (const { points } of b.halos) points.geometry.getAttribute("position").needsUpdate = true;
    b.settled = b.thing.motion === "none" && !growing;
  }

  /** Call once per frame. Time is in seconds, on the performance.now() clock. */
  tick(now: number, eye: THREE.Vector3) {
    for (const built of this.#things.values()) if (!built.settled) this.#pose(built, now);
    this.#fading = this.#fading.filter(({ built, since }) => {
      const left = 1 - (now - since) / FADE_SECONDS;
      if (left <= 0) {
        this.#discard(built);
        return false;
      }
      this.#pose(built, now);
      for (const mesh of built.meshes) (mesh.material as THREE.Material).opacity = left * 0.75;
      return true;
    });
    if (this.#sun.castShadow) {
      // Shadows are drawn around the person, moving in whole steps so their edges do not shimmer.
      this.#sun.target.position.set(Math.round(eye.x / 4) * 4, 0, Math.round(eye.z / 4) * 4);
      this.#sun.position.copy(this.#toSun).multiplyScalar(100).add(this.#sun.target.position);
    }
    const step = Math.min(1, Math.max(0, now - this.#ticked) * 2);
    this.#ticked = now;
    this.#gridStrength += (this.#gridTarget - this.#gridStrength) * step;
    this.#ground.material.emissiveIntensity = this.#gridStrength;
    this.#ground.position.set(Math.round(eye.x / PATCH_TILE) * PATCH_TILE, 0, Math.round(eye.z / PATCH_TILE) * PATCH_TILE);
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
