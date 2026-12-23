// The smallest .glb a Blender builder could send: one colored triangle.
export function tinyModel(): Buffer {
  const place = Buffer.from(new Float32Array([-1, 0, 0, 1, 0, 0, 0, 3, 0]).buffer);
  const colors = Buffer.from([255, 80, 40, 255, 255, 80, 40, 255, 255, 220, 90, 255]);
  const data = Buffer.concat([place, colors]);
  let json = JSON.stringify({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 }, material: 0 }] }],
    materials: [{ doubleSided: true }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [-1, 0, 0], max: [1, 3, 0] },
      { bufferView: 1, componentType: 5121, normalized: true, count: 3, type: "VEC4" },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 12 }],
    buffers: [{ byteLength: 48 }],
  });
  json = json.padEnd(Math.ceil(json.length / 4) * 4);
  const words = (...n: number[]) => Buffer.from(new Uint32Array(n).buffer);
  return Buffer.concat([words(0x46546c67, 2, 12 + 8 + json.length + 8 + data.length), words(json.length, 0x4e4f534a), Buffer.from(json), words(data.length, 0x004e4942), data]);
}
