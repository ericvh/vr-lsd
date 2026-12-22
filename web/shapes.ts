// Turns a part drawn from points (turned, tube or cutout) into a shape three.js can draw.
import * as THREE from "three";
import { mergeGeometries, mergeVertices, toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Part, Style } from "../shared/world.ts";

const CREASE = 0.6; // radians: sharper corners than this stay crisp
const DETAIL = { wireframe: { round: 12, bend: 2, tube: 6 }, cartoon: { round: 28, bend: 4, tube: 8 }, realistic: { round: 48, bend: 5, tube: 12 } };

export const fromPoints = (part: Part) => part.shape === "turned" || part.shape === "tube" || part.shape === "cutout";

/** True for a turned part you can see the inside of, such as a lamp glass. */
export function isOpen(part: Part): boolean {
  if (part.shape !== "turned") return false;
  const first = part.outline![0]!;
  const last = part.outline!.at(-1)!;
  const closed = Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.001;
  return !closed && (Math.abs(first[0]) > 0.001 || Math.abs(last[0]) > 0.001);
}

export function drawFromPoints(part: Part, style: Style): THREE.BufferGeometry {
  const detail = DETAIL[style];
  if (part.shape === "turned") return turned(part, detail);
  if (part.shape === "tube") return tube(part, detail);
  return cutout(part, detail);
}

type Detail = (typeof DETAIL)[Style];

function turned(part: Part, detail: Detail) {
  let points = part.outline!.map(([r, y]) => new THREE.Vector2(Math.abs(r), y));
  if (part.smooth && points.length > 2) points = new THREE.SplineCurve(points).getPoints((points.length - 1) * detail.bend);
  for (const p of points) p.x = Math.max(p.x, 0);
  // Faces point outward only when the outline runs upward, so turn it round if it does not.
  if (THREE.ShapeUtils.area([...points, new THREE.Vector2(0, points.at(-1)!.y), new THREE.Vector2(0, points[0]!.y)]) < 0) points.reverse();
  return crisp(new THREE.LatheGeometry(points, detail.round));
}

function tube(part: Part, detail: Detail) {
  const points = part.path!.map((p) => new THREE.Vector3(...p)).filter((p, i, all) => !i || p.distanceTo(all[i - 1]!) > 1e-4);
  const loop = points.length > 3 && points[0]!.distanceTo(points.at(-1)!) < 0.001;
  if (loop) points.pop();
  const curve = new THREE.CatmullRomCurve3(points, loop);
  const start = (part.width ?? 0.1) / 2;
  const end = loop ? start : (part.widthEnd ?? part.width ?? 0.1) / 2;
  const steps = points.length === 2 && start === end ? 1 : points.length * detail.bend;
  const body = new THREE.TubeGeometry(curve, steps, 1, detail.tube, loop);
  const at = body.getAttribute("position");
  const middle = new THREE.Vector3();
  const p = new THREE.Vector3();
  for (let i = 0; i < at.count; i++) {
    const t = Math.floor(i / (detail.tube + 1)) / steps;
    curve.getPointAt(Math.min(t, 1), middle);
    p.fromBufferAttribute(at, i).sub(middle).multiplyScalar(start + (end - start) * t).add(middle);
    at.setXYZ(i, p.x, p.y, p.z);
  }
  if (loop) return body;
  const cap = (radius: number, where: THREE.Vector3) => new THREE.SphereGeometry(radius, detail.tube, Math.ceil(detail.tube / 2)).translate(where.x, where.y, where.z);
  return mergeGeometries([body, cap(start, points[0]!), cap(end, points.at(-1)!)]);
}

function cutout(part: Part, detail: Detail) {
  const edge = (points: [number, number][], smooth = false) => {
    const flat = points.map(([x, y]) => new THREE.Vector2(x, y));
    if (flat.length > 3 && flat[0]!.distanceTo(flat.at(-1)!) < 0.001) flat.pop();
    if (!smooth) return flat;
    const curve = new THREE.CatmullRomCurve3(flat.map((p) => new THREE.Vector3(p.x, p.y, 0)), true);
    return curve.getPoints(flat.length * detail.bend).slice(0, -1).map((p) => new THREE.Vector2(p.x, p.y));
  };
  const depth = part.depth ?? 0.1;
  const shape = new THREE.Shape(edge(part.outline!, part.smooth));
  shape.holes = (part.holes ?? []).map((hole) => new THREE.Path(edge(hole, part.smooth)));
  return crisp(new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false }).translate(0, 0, -depth / 2));
}

function crisp(shape: THREE.BufferGeometry) {
  const done = toCreasedNormals(shape, CREASE);
  if (done !== shape) shape.dispose();
  return done;
}

/** The same shape grown outward by a fixed amount, for the ink line around cartoon shapes. */
export function grown(shape: THREE.BufferGeometry, by: number): THREE.BufferGeometry {
  const bare = new THREE.BufferGeometry().setAttribute("position", shape.getAttribute("position").clone());
  if (shape.index) bare.setIndex(shape.index.clone());
  const joined = mergeVertices(bare, 1e-4);
  joined.computeVertexNormals();
  const at = joined.getAttribute("position");
  const normal = joined.getAttribute("normal");
  for (let i = 0; i < at.count; i++) at.setXYZ(i, at.getX(i) + normal.getX(i) * by, at.getY(i) + normal.getY(i) * by, at.getZ(i) + normal.getZ(i) * by);
  return joined;
}
