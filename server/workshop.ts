// Runs Blender, one model at a time, to make the detailed models in shared/models.ts.
import { access, constants, readdir } from "node:fs/promises";
import path from "node:path";
import { modelKey, type Model } from "../shared/models.ts";
import { readFinished, runBlender, SANDBOX } from "./sandbox.ts";

const MAX_BYTES = 8_000_000; // the app refuses anything larger
const MAX_WAITING = 8;
const MAX_KEPT = 40; // finished models, about 1 MB each

export interface Workshop {
  /** Resolves to a .glb file. */
  make(model: Model, signal: AbortSignal): Promise<Buffer>;
}

export async function findBlender(): Promise<string | null> {
  const onPath = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, process.platform === "win32" ? "blender.exe" : "blender"));
  const places = process.env.BLENDER ? [process.env.BLENDER] : ["/Applications/Blender.app/Contents/MacOS/Blender", ...onPath, ...(await onWindows())];
  for (const place of places) {
    try {
      await access(place, constants.X_OK);
      return place;
    } catch {
      // Look in the next place.
    }
  }
  return null;
}

/** The Windows installer uses one folder for each version, so the newest comes first. */
async function onWindows(): Promise<string[]> {
  if (process.platform !== "win32") return [];
  const folder = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Blender Foundation");
  const versions = await readdir(folder).catch(() => []);
  return versions
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
    .map((version) => path.join(folder, version, "blender.exe"));
}

export function openWorkshop(blender: string, sandbox = SANDBOX): Workshop {
  const kept = new Map<string, Buffer>();
  let line: Promise<unknown> = Promise.resolve();
  let waiting = 0;

  return {
    make(model, signal) {
      if (waiting >= MAX_WAITING) return Promise.reject(new Error("too many models are waiting"));
      waiting++;
      const mine = line.then(async () => {
        signal.throwIfAborted();
        const key = modelKey(model);
        const file = kept.get(key) ?? (await build(blender, key, signal, sandbox));
        kept.delete(key); // put back at the end, so the least used goes first
        kept.set(key, file);
        if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
        return file;
      });
      line = mine.catch(() => {}).finally(() => waiting--);
      return mine;
    },
  };
}

const build = (blender: string, settings: string, signal: AbortSignal, sandbox: string | null) =>
  runBlender(blender, "build.py", (work) => [settings, path.join(work, "model.glb")], (work) => readFinished(path.join(work, "model.glb"), MAX_BYTES), { signal, sandbox });
