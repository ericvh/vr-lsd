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
/** An address and its key, as one link: the form that is saved, and that the server prints. */
function readLink(link: string): Server {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new Error("That address is not complete. It looks like https://my-computer.local:8787.");
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error("The address has to start with https:// or http://.");
  if (url.hash.length < 2) throw new Error("Enter the key too. The server prints it when it starts.");
  return { url: `${url.origin}${url.pathname.replace(/\/+$/, "")}/api/model`, passcode: decodeURIComponent(url.hash.slice(1)) };
}

/** What someone typed or pasted, as an address and a key. A pasted link holds both. */
export function splitLink(typed: string): { address: string; key: string } {
  const text = typed.trim();
  const [address = "", ...rest] = (!text || /^[a-z]+:\/\//i.test(text) ? text : `https://${text}`).split("#");
  const key = rest.join("#");
  try {
    return { address, key: decodeURIComponent(key) };
  } catch {
    return { address, key };
  }
}

/** The server is off, on another network, or not trusted. The browser does not say which. */
class Away extends Error {}

const CHECK_LIMIT = 45_000; // long enough to answer a browser's question about the local network
const MAKE_LIMIT = 180_000;
const RETRY = 30_000;

async function call({ url, passcode }: Server, settings?: string): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(settings ? MAKE_LIMIT : CHECK_LIMIT),
      headers: { "x-passcode": passcode, ...(settings && { "content-type": "application/json" }) },
      ...(settings && { method: "POST", body: settings }),
    });
  } catch {
    const plain = location.protocol === "https:" && url.startsWith("http:");
    throw new Away(
      `The Blender server cannot be reached. Check that it is running and that this device is on the same network.${
        plain ? " Safari only allows an https address here. Other browsers may ask for permission first." : " The first time, this device also has to trust its certificate."
      }`,
    );
  }
  // A proxy in front of the server answers like this while the server itself is off.
  if (response.status >= 502) throw new Away(`The Blender server is not answering (${response.status}).`);
  if (!response.ok) throw new Error((await response.text()).slice(0, 200) || `The Blender server had a problem (${response.status}).`);
  return response;
}

/** Keeps the chosen server and every model it has made since the page opened. */
export class Models {
  /** The files as they came, so that a shared copy can carry them. */
  readonly files = new Map<string, ArrayBuffer>();
  /** The server that answered last, or null while there is none to use. */
  #server: Server | null = null;
  /** The server to go back to when it can be reached again. */
  #chosen: Server | null = null;
  #retry: ReturnType<typeof setTimeout> | undefined;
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
      if (link) this.#chosen = readLink(link);
      else if (passcode) this.#chosen = { url: new URL("api/model", location.href.split("#")[0]).href, passcode };
    } catch (error) {
      this.#say(error);
    }
    addEventListener("online", () => void this.#look(true));
    await this.#look();
  }

  /** Checks a server and remembers it. Throws with a readable message. */
  async connect(address: string, key: string) {
    const link = `${address}#${encodeURIComponent(key.trim())}`;
    const server = readLink(link);
    if ((await call(server)).status === 204) throw new Error("That server is running, but Blender is not installed beside it.");
    try {
      localStorage.setItem(STORE, link);
    } catch {
      // It still works until the page is closed.
    }
    this.#chosen = server;
    this.#use(server);
  }

  forget() {
    try {
      localStorage.removeItem(STORE);
    } catch {
      // Nothing was stored.
    }
    this.#chosen = null;
    this.#use(null);
  }

  /** Tries the chosen server, and keeps trying quietly for as long as it is away. */
  async #look(again = false) {
    clearTimeout(this.#retry);
    const server = this.#chosen;
    if (!server || this.#server) return;
    try {
      const { status } = await call(server);
      if (server === this.#chosen && !this.#server && status === 200) this.#use(server);
    } catch (error) {
      if (server !== this.#chosen) return;
      if (!again) this.#say(error);
      if (error instanceof Away) this.#lookLater();
    }
  }
  #lookLater() {
    clearTimeout(this.#retry);
    this.#retry = setTimeout(() => void this.#look(true), RETRY);
  }

  #say(error: unknown) {
    this.#log(`Blender: ${error instanceof Error ? error.message : error}`);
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
      const file = await (await call(server, key)).arrayBuffer().catch(() => {
        throw new Away("The Blender server stopped answering.");
      });
      if (file.byteLength > MAX_BYTES) throw new Error("the model is too large");
      const model = await readModel(file.slice(0));
      this.files.set(key, file);
      this.#log(`Blender: a ${JSON.parse(key).make}, ${Math.round(model.triangles)} triangles, ${Math.round(file.byteLength / 1024)} KB, after ${((performance.now() - started) / 1000).toFixed(1)}s`);
      this.#onModel(key, model);
    } catch (error) {
      this.#say(error);
      if (!(error instanceof Away) || server !== this.#server) return;
      // Carry on in simple shapes. Coming back asks again for whatever is missing.
      this.#use(null);
      this.#lookLater();
    }
  }
}

/** The button and window for choosing a Blender server. */
export function setUpBlender(models: Models) {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const dialog = $<HTMLDialogElement>("blender");
  const address = $<HTMLInputElement>("blender-address");
  const key = $<HTMLInputElement>("blender-key");
  const problem = $("blender-problem");
  const button = $<HTMLButtonElement>("blender-connect");
  $("blender-open").hidden = false;
  $("blender-open").onclick = () => {
    ({ address: address.value, key: key.value } = splitLink(models.link));
    problem.textContent = models.connected ? "Connected." : models.link ? "Not reachable right now. New things use simpler shapes until it is back." : "";
    $("blender-forget").hidden = !models.link;
    dialog.showModal();
  };
  /** The server also prints one link that holds both. */
  const split = () => {
    const typed = splitLink(address.value);
    address.value = typed.address;
    if (typed.key) key.value = typed.key;
  };
  address.addEventListener("input", () => address.value.includes("#") && split());
  $("blender-close").onclick = () => dialog.close();
  $("blender-forget").onclick = () => {
    models.forget();
    dialog.close();
  };
  $("blender-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    split();
    button.disabled = true;
    problem.textContent = "Testing the connection…";
    try {
      await models.connect(address.value, key.value);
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
