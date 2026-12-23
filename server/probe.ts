// Tries to break each rule of the sandbox, and judges what happened.
import { randomBytes } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { HOME_FOLDER } from "./home.ts";
import { runBlender } from "./sandbox.ts";

const OWN = "write to its own folder";
type Found = Record<string, { worked: boolean; note: string }>;

/** What the probe managed to do, with or without the sandbox. */
export async function probe(blender: string, sandbox: string | null): Promise<Found> {
  const name = `vr-lsd-check-${randomBytes(6).toString("hex")}`;
  const secret = path.join(HOME_FOLDER, name);
  await mkdir(HOME_FOLDER, { recursive: true, mode: 0o700 });
  await writeFile(secret, "secret", { mode: 0o600 });
  const listener = createServer((socket) => void socket.on("error", () => {}).end());
  await new Promise<void>((ok) => listener.listen(0, "127.0.0.1", ok));
  const job = { name, secret, home: homedir(), folders: [homedir(), "/tmp"], port: (listener.address() as AddressInfo).port };
  try {
    return await runBlender(blender, "probe.py", () => [JSON.stringify(job)], async (_, printed) => {
      const line = printed.split("\n").find((l) => l.startsWith("PROBE "));
      if (!line) throw new Error("the probe did not report");
      return JSON.parse(line.slice(6)) as Found;
    }, { sandbox });
  } finally {
    listener.close();
    await rm(secret, { force: true });
  }
}

/** Returns how many rules did not hold. Without a sandbox to compare with, a refusal could mean anything. */
export function compare(open: Found, closed: Found, say: (line: string) => void): number {
  let broken = 0;
  for (const [what, { worked, note }] of Object.entries(closed)) {
    const good = worked === (what === OWN);
    if (!good) broken++;
    const unsure = good && what !== OWN && !open[what]?.worked ? " (it also fails without the sandbox, so this proves nothing)" : "";
    say(`${good ? "ok  " : "BAD "} ${what}: ${worked ? "possible" : "refused"}${unsure}. ${note}`);
  }
  return broken;
}
