// Saves the world as one file that anyone can open and walk around in, but not change.
import { toText, wantedModels } from "./models.ts";
import { finishDrafts, WorldSchema, type World } from "../shared/world.ts";

const EMPTY = '<script type="application/json" id="world">null</script>';

const NO_MODELS = '<script type="application/json" id="models">{}</script>';

/** The viewer page, which the build puts beside this one, with a world inside it. */
export function fillViewer(viewer: string, world: World, files: ReadonlyMap<string, ArrayBuffer> = new Map()): string {
  if (!viewer.includes(EMPTY) || !viewer.includes(NO_MODELS)) throw new Error("The viewer page is missing. Run npm run build.");
  // Parsing keeps only what a world is made of, so nothing else can travel along in the file.
  const json = JSON.stringify(WorldSchema.parse(finishDrafts(world))).replaceAll("<", "\\u003c");
  const models = Object.fromEntries(wantedModels(world).flatMap((key) => (files.has(key) ? [[key, toText(files.get(key)!)]] : [])));
  return viewer
    .replace(EMPTY, () => EMPTY.replace("null", () => json))
    .replace(NO_MODELS, () => NO_MODELS.replace("{}", () => JSON.stringify(models).replaceAll("<", "\\u003c")));
}

/** Returns what to tell the person. */
export async function shareCopy(world: World, files: ReadonlyMap<string, ArrayBuffer>): Promise<string> {
  try {
    const response = await fetch("./viewer.html");
    if (!response.ok) throw new Error("The viewer page is missing. Run npm run build.");
    const data = new Blob([fillViewer(await response.text(), world, files)], { type: "text/html" });
    const filename = `world-${new Date().toISOString().slice(0, 16).replace(/\D/g, "-")}.html`;
    if (import.meta.env.MODE === "artifact") {
      const downloads = await window.claude?.use("downloads");
      if (!downloads) return "This page can't save files here.";
      try {
        await downloads.save({ filename, data });
      } catch {
        return "The copy was not saved.";
      }
    } else {
      const url = URL.createObjectURL(data);
      Object.assign(document.createElement("a"), { href: url, download: filename }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
    return "Saved a view-only copy. Anyone you give the file to can look around, but not change it.";
  } catch (error) {
    return error instanceof Error ? error.message : "The copy could not be made.";
  }
}
