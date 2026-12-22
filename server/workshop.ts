// Runs Blender, one model at a time, to make the detailed models in shared/models.ts.
import { execFile } from "node:child_process";
import { access, constants, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { modelKey, type Model } from "../shared/models.ts";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "blender", "build.py");
const TIME_LIMIT = 90_000;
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

export function openWorkshop(blender: string): Workshop {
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
        const file = kept.get(key) ?? (await build(blender, key, signal));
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

async function build(blender: string, settings: string, signal: AbortSignal): Promise<Buffer> {
  const folder = await mkdtemp(path.join(tmpdir(), "vr-lsd-model-"));
  const out = path.join(folder, "model.glb");
  try {
    await new Promise<void>((ok, no) => {
      // Blender gets none of this server's keys, and no shell reads the settings.
      const { PATH, HOME, TMPDIR, SystemRoot, USERPROFILE, APPDATA, TEMP } = process.env;
      execFile(
        blender,
        ["--background", "--factory-startup", "--offline-mode", "--python", SCRIPT, "--", settings, out],
        { env: { PATH, HOME, TMPDIR, SystemRoot, USERPROFILE, APPDATA, TEMP }, timeout: TIME_LIMIT, killSignal: "SIGKILL", maxBuffer: 10_000_000, signal },
        (error, _out, complaints) => (error ? no(new Error(`${error.message.split("\n")[0]}\n${complaints.slice(-1500)}`)) : ok()),
      );
    });
    return await readFile(out);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
