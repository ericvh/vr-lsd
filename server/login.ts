// Starts the Blender server by itself when you log in to a Mac, as a launchd agent.
import { execFile } from "node:child_process";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOME_FOLDER } from "./home.ts";

export const LABEL = "io.github.ericvh.vr-lsd.blender";
const PROJECT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const agentFile = () => path.join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
export const LOG = path.join(HOME_FOLDER, "blender.log");

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const text = (value: string) => `<string>${escape(value)}</string>`;

/** The agent's settings. Keys and passcodes stay out, because other users can read this file. */
export function agent(node: string, args: string[], env: NodeJS.ProcessEnv): string {
  const kept = Object.entries(env).filter(([name, value]) => value && ["PORT", "BLENDER", "BLENDER_ADDRESS"].includes(name));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${text(LABEL)}
  <key>ProgramArguments</key>
  <array>${[node, path.join(PROJECT, "server", "main.ts"), ...args].map(text).join("")}</array>
  <key>WorkingDirectory</key>${text(PROJECT)}
  <key>EnvironmentVariables</key>
  <dict>${kept.map(([name, value]) => `<key>${name}</key>${text(value!)}`).join("")}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key>${text(LOG)}
  <key>StandardErrorPath</key>${text(LOG)}
</dict>
</plist>
`;
}

/** Node by the name that survives an update, such as Homebrew's, and not the folder of one version. */
async function lastingNode(): Promise<string> {
  const own = await realpath(process.execPath);
  for (const folder of (process.env.PATH ?? "").split(path.delimiter).filter((f) => path.isAbsolute(f))) {
    const candidate = path.join(folder, "node");
    if ((await realpath(candidate).catch(() => "")) === own) return candidate;
  }
  return process.execPath;
}

const launchctl = (...args: string[]) =>
  new Promise<{ ok: boolean; said: string }>((done) => execFile("/bin/launchctl", args, (error, out, complaints) => done({ ok: !error, said: (complaints || out).trim() })));
const domain = () => `gui/${process.getuid!()}`;

/** Stops the agent and waits until it is gone, because launchd does that in its own time. */
async function stop() {
  await launchctl("bootout", `${domain()}/${LABEL}`);
  for (let i = 0; i < 40 && (await launchctl("print", `${domain()}/${LABEL}`)).ok; i++) await new Promise((ok) => setTimeout(ok, 250));
}

/** Stops an agent that is already there, so that its port is free. */
export async function install(args: string[]) {
  const file = agentFile();
  await mkdir(path.dirname(file), { recursive: true });
  await mkdir(HOME_FOLDER, { recursive: true, mode: 0o700 });
  await stop();
  await writeFile(file, agent(await lastingNode(), args, process.env), { mode: 0o644 });
  const started = await launchctl("bootstrap", domain(), file);
  if (!started.ok) throw new Error(`macOS did not accept it: ${started.said}`);
  return file;
}

export async function uninstall() {
  await stop();
  await rm(agentFile(), { force: true });
}

/** macOS asks before a background program may read these folders, and nobody is there to answer. */
export const guarded = () => ["Desktop", "Documents", "Downloads"].some((name) => `${PROJECT}${path.sep}`.startsWith(path.join(homedir(), name) + path.sep));

/** Whether something listens on this port within a few seconds. */
export async function answers(port: number, tries = 40): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    const there = await new Promise<boolean>((done) => {
      const socket = connect(port, "127.0.0.1", () => (socket.destroy(), done(true))).on("error", () => done(false));
    });
    if (there) return true;
    await new Promise((ok) => setTimeout(ok, 250));
  }
  return false;
}
