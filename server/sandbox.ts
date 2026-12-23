// Starts Blender. On a Mac it runs inside the system's sandbox, with the rules in blender/sandbox.sb.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { mkdtemp, open, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SCRIPTS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "blender");
const TIME_LIMIT = 90_000;

/** The command that applies the rules, or null to run Blender without them. */
export const SANDBOX = process.platform === "darwin" ? "/usr/bin/sandbox-exec" : null;

/** The whole app for a path inside one, because Blender also needs the files beside its program. */
export function appFolder(program: string): string {
  const app = program.match(/^.*?\.app(?=\/)/)?.[0];
  return app ?? path.dirname(program);
}

/** The program and arguments that run Blender, wrapped in the sandbox where there is one. */
export async function command(blender: string, args: string[], work: string, sandbox = SANDBOX): Promise<[string, string[]]> {
  if (!sandbox) return [blender, args];
  // The rules are compared with real paths, so links such as /tmp have to be followed first.
  const [program, folder, scripts] = await Promise.all([blender, work, SCRIPTS].map((p) => realpath(p)));
  const names = { WORK: folder!, BLENDER: appFolder(program!), SCRIPTS: scripts! };
  const set = Object.entries(names).flatMap(([name, value]) => ["-D", `${name}=${value}`]);
  return [sandbox, [...set, "-f", path.join(scripts!, "sandbox.sb"), program!, ...args]];
}

/** Runs one of our scripts in Blender, with a folder of its own that is deleted afterwards. */
export async function runBlender<T>(
  blender: string,
  script: string,
  args: (work: string) => string[],
  finish: (work: string, printed: string) => Promise<T>,
  { signal, sandbox = SANDBOX }: { signal?: AbortSignal; sandbox?: string | null } = {},
): Promise<T> {
  const work = await realpath(await mkdtemp(path.join(tmpdir(), "vr-lsd-model-")));
  try {
    const [program, all] = await command(
      blender,
      ["--background", "--factory-startup", "--offline-mode", "--python", path.join(SCRIPTS, script), "--", ...args(work)],
      work,
      sandbox,
    );
    const printed = await new Promise<string>((ok, no) => {
      // Blender gets none of this server's keys, and no shell reads the settings.
      const { PATH, SystemRoot, USERPROFILE, APPDATA } = process.env;
      const own = { HOME: work, TMPDIR: work, TEMP: work, TMP: work, BLENDER_USER_RESOURCES: work };
      execFile(
        program,
        all,
        { cwd: work, env: { PATH, SystemRoot, USERPROFILE, APPDATA, ...own }, timeout: TIME_LIMIT, killSignal: "SIGKILL", maxBuffer: 10_000_000, signal },
        (error, out, complaints) => (error ? no(new Error(`${error.message.split("\n")[0]}\n${complaints.slice(-1500)}`)) : ok(out)),
      );
    });
    return await finish(work, printed);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** Reads a finished model. A link is refused, because it could lead to a file outside the sandbox. */
export async function readFinished(file: string, limit: number): Promise<Buffer> {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const { size, nlink } = await handle.stat().then((s) => (s.isFile() ? s : { size: 0, nlink: 0 }));
    if (nlink !== 1 || size < 12 || size > limit) throw new Error("Blender did not leave a usable model");
    const data = await handle.readFile();
    if (data.toString("latin1", 0, 4) !== "glTF") throw new Error("Blender left something that is not a model");
    return data;
  } finally {
    await handle.close();
  }
}
