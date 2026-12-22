// Detailed models from a Blender server: where it is, asking it for them, and reading what it sends.
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { modelKey } from "../shared/models.ts";
import type { World } from "../shared/world.ts";
import { grown } from "./shapes.ts";

const STORE = "world-blender";
const MAX_BYTES = 8_000_000;
const MAX_TRIANGLES = 60_000;

/** A model ready to draw. Its colors are in the shapes. */
export interface Drawn {
  pieces: { shape: THREE.BufferGeometry; thin: boolean }[];
  triangles: number;
  /** Outlines for the cartoon look, made when first needed. */
  ink(by: number): THREE.BufferGeometry[];
}

export async function readModel(file: ArrayBuffer): Promise<Drawn> {
  const { scene } = await new GLTFLoader().parseAsync(file, "");
  scene.updateMatrixWorld(true);
  const pieces: Drawn["pieces"] = [];
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const material = o.material as THREE.Material;
    pieces.push({ shape: (o.geometry as THREE.BufferGeometry).applyMatrix4(o.matrixWorld), thin: material.side === THREE.DoubleSide });
    material.dispose();
  });
  const triangles = pieces.reduce((n, { shape }) => n + (shape.index?.count ?? shape.getAttribute("position").count) / 3, 0);
  if (!pieces.length || triangles > MAX_TRIANGLES) throw new Error("the model is empty or too detailed");
  const inks = new Map<number, THREE.BufferGeometry[]>();
  return {
    pieces,
    triangles,
    ink(by) {
      let ink = inks.get(by);
      if (!ink) inks.set(by, (ink = pieces.filter((p) => !p.thin).map((p) => grown(p.shape, by))));
      return ink;
    },
  };
}

export const wantedModels = (world: World) => [...new Set(world.things.flatMap((t) => (t.model ? [modelKey(t.model)] : [])))];

interface Server {
  url: string;
  passcode: string;
}
function readLink(link: string): Server {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    throw new Error("Paste the whole link, starting with https://.");
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error("Paste the whole link, starting with https://.");
  if (url.hash.length < 2) throw new Error("That link is missing its last part, after #.");
  return { url: `${url.origin}${url.pathname.replace(/\/+$/, "")}/api/model`, passcode: decodeURIComponent(url.hash.slice(1)) };
}

async function call({ url, passcode }: Server, settings?: string): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, settings ? { method: "POST", headers: { "x-passcode": passcode, "content-type": "application/json" }, body: settings } : { headers: { "x-passcode": passcode } });
  } catch {
    const plain = location.protocol === "https:" && url.startsWith("http:");
    throw new Error(`The Blender server cannot be reached.${plain ? " This page needs its https link." : " Check that it is still running. Its link changes each time it starts."}`);
  }
  if (!response.ok) throw new Error((response.status < 502 && (await response.text()).slice(0, 200)) || `The Blender server had a problem (${response.status}).`);
  return response;
}

/** Keeps the chosen server and every model it has made since the page opened. */
export class Models {
  /** The files as they came, so that a shared copy can carry them. */
  readonly files = new Map<string, ArrayBuffer>();
  #server: Server | null = null;
  #asked = new Set<string>();
  #onModel: (key: string, model: Drawn) => void;
  #log: (line: string) => void;
  #onChange: () => void;

  constructor(on: { model(key: string, model: Drawn): void; change(): void; log(line: string): void }) {
    this.#onModel = on.model;
    this.#onChange = on.change;
    this.#log = on.log;
  }

  get connected() {
    return this.#server !== null;
  }
  get link(): string {
    try {
      return localStorage.getItem(STORE) ?? "";
    } catch {
      return "";
    }
  }

  /** Uses the saved server, or the one that hosts this page if it has Blender. */
  async start(passcode: string) {
    const link = this.link;
    try {
      if (link) await this.connect(link);
      else if (passcode) {
        const here = { url: new URL("api/model", location.href.split("#")[0]).href, passcode };
        const response = await fetch(here.url, { headers: { "x-passcode": passcode } });
        if (response.status === 200) this.#use(here);
      }
    } catch (error) {
      this.#log(`Blender: ${error instanceof Error ? error.message : error}`);
    }
  }

  /** Checks the link and remembers it. Throws with a readable message. */
  async connect(link: string) {
    const server = readLink(link);
    if ((await call(server)).status === 204) throw new Error("That server is running, but Blender is not installed beside it.");
    try {
      localStorage.setItem(STORE, link.trim());
    } catch {
      // It still works until the page is closed.
    }
    this.#use(server);
  }

  forget() {
    try {
      localStorage.removeItem(STORE);
    } catch {
      // Nothing was stored.
    }
    this.#use(null);
  }

  #use(server: Server | null) {
    this.#server = server;
    this.#asked.clear();
    this.#log(server ? "Blender: connected" : "Blender: not connected");
    this.#onChange();
  }

  /** Asks for whatever this world still lacks. The parts show until it comes. */
  fetchFor(world: World) {
    const server = this.#server;
    if (!server) return;
    for (const key of wantedModels(world)) {
      if (this.files.has(key) || this.#asked.has(key)) continue;
      this.#asked.add(key);
      void this.#fetch(server, key);
    }
  }

  async #fetch(server: Server, key: string) {
    const started = performance.now();
    try {
      const file = await (await call(server, key)).arrayBuffer();
      if (file.byteLength > MAX_BYTES) throw new Error("the model is too large");
      const model = await readModel(file.slice(0));
      this.files.set(key, file);
      this.#log(`Blender: a ${JSON.parse(key).make}, ${Math.round(model.triangles)} triangles, ${Math.round(file.byteLength / 1024)} KB, after ${((performance.now() - started) / 1000).toFixed(1)}s`);
      this.#onModel(key, model);
    } catch (error) {
      this.#log(`Blender: ${error instanceof Error ? error.message : error}`);
    }
  }
}

/** The button and window for choosing a Blender server. */
export function setUpBlender(models: Models) {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const dialog = $<HTMLDialogElement>("blender");
  const link = $<HTMLInputElement>("blender-link");
  const problem = $("blender-problem");
  const button = $<HTMLButtonElement>("blender-connect");
  $("blender-open").hidden = false;
  $("blender-open").onclick = () => {
    link.value = models.link;
    problem.textContent = models.connected ? "Connected." : "";
    $("blender-forget").hidden = !models.link;
    dialog.showModal();
  };
  $("blender-close").onclick = () => dialog.close();
  $("blender-forget").onclick = () => {
    models.forget();
    dialog.close();
  };
  $("blender-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    button.disabled = true;
    problem.textContent = "Testing the connection…";
    try {
      await models.connect(link.value);
      dialog.close();
    } catch (error) {
      problem.textContent = error instanceof Error ? error.message : "That did not work.";
      dialog.scrollTop = dialog.scrollHeight; // on a short screen it would be out of sight
    }
    button.disabled = false;
  });
}

const CHUNK = 0x8000;
export function toText(file: ArrayBuffer): string {
  const bytes = new Uint8Array(file);
  let text = "";
  for (let i = 0; i < bytes.length; i += CHUNK) text += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(text);
}
export const fromText = (text: string): ArrayBuffer => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;
