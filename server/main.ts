import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { Server as SecureServer } from "node:https";
import Anthropic from "@anthropic-ai/sdk";
import { askChat } from "../shared/ask.ts";
import { askClaude } from "../shared/ask-claude.ts";
import { createApp, type Options } from "./app.ts";
import { homeName, isNear, keptCertificate, keptPasscode } from "./home.ts";
import { answers, guarded, install, LOG, uninstall } from "./login.ts";
import { isOnTailscale, keepUpToDate, publicCertificate, publicName } from "./public-name.ts";
import { SANDBOX } from "./sandbox.ts";
import { findBlender, openWorkshop } from "./workshop.ts";

const port = Number(process.env.PORT) || 8787;
const tunnel = process.argv.includes("--tunnel");
/** Let other devices on the same network connect straight to this computer. */
const home = process.argv.includes("--home");
/** At home, plain http instead of https, for browsers that allow it after asking. */
const plain = process.argv.includes("--plain");
/** Only make models, with no AI, for a page that is hosted somewhere else. */
const onlyBlender = process.argv.includes("--blender");
/** Start by itself at every login on a Mac, or stop doing so. */
const atLogin = process.argv.includes("--at-login");
const notAtLogin = process.argv.includes("--not-at-login");
if (home && tunnel) {
  console.error("Choose --home or --tunnel, not both.");
  process.exit(1);
}

if ((atLogin || notAtLogin) && (process.platform !== "darwin" || !onlyBlender || !home)) {
  console.error("Starting at login is only for the Blender server on a Mac: npm run blender -- --at-login");
  process.exit(1);
}
if (notAtLogin) {
  await uninstall();
  console.log("The Blender server is stopped and no longer starts at login.");
  process.exit(0);
}

const { WORLD_MODEL: model, WORLD_EFFORT: effort, WORLD_API_URL: url, WORLD_API_KEY: key = "" } = process.env;
if (url && !model && !onlyBlender) {
  console.error("Set WORLD_MODEL to the name of the model at WORLD_API_URL.");
  process.exit(1);
}
const ask = onlyBlender
  ? null
  : url && model
    ? askChat({ name: "The server's AI", url, key, model, effort, priced: false })
    : askClaude(new Anthropic(), { model: model || undefined, effort, whose: "The server's" });

const blender = await findBlender();
if (blender) console.log(`Blender: ${blender}${SANDBOX ? ", in a sandbox with no network and no access to your files" : ""}`);
else if (onlyBlender) {
  console.error("Blender was not found. On a Mac: brew install --cask blender. If it is somewhere unusual, set BLENDER to its full path.");
  process.exit(1);
}

// People save the address and key of a Blender server, so those have to stay the same.
const passcode = (!atLogin && process.env.PASSCODE) || (onlyBlender || home ? await keptPasscode() : randomBytes(9).toString("base64url"));
const name = home ? await homeName() : "localhost";
/** With a public name of your own, the certificate is one that every device already trusts. */
const known = home && !plain ? await publicName() : null;
const isPublic = known?.name === name;
const tailscale = isPublic && !!known?.tailscale;
const certificate = isPublic ? await publicCertificate(name) : home && !plain ? await keptCertificate(name) : null;
if (isPublic && !certificate) {
  console.error(`The certificate for ${name} is missing or has run out. Get a new one: npm run blender:name -- ${name}`);
  process.exit(1);
}
const options: Options = { secure: certificate ?? undefined, admit: home ? (address) => isNear(address) || (tailscale && isOnTailscale(address)) : undefined };

const describe = () => {
  const address = `${certificate ? "https" : "http"}://${name}:${port}/`;
  if (onlyBlender) {
    console.log(`\nIn the app, press Blender and enter:\n  Address  ${address}\n  Key      ${passcode}\nOr paste this link as the address: ${address}#${passcode}\n`);
  } else console.log(`${home ? "On your network" : "On this computer"}: ${address}#${passcode}`);
  if (home) console.log(`Only devices on the same network${tailscale ? " or in your Tailscale network" : ""} can connect. The address and key stay the same each time.${atLogin ? "" : " Press Ctrl+C to stop."}`);
  if (certificate?.file) {
    console.log(`${certificate.isNew ? "This certificate is new, so each headset has to trust it once" : "Each headset has to trust this certificate once"}: ${certificate.file}`);
    if (process.platform === "darwin") console.log(`To see it in Finder, for AirDrop: open -R "${certificate.file}"`);
    console.log("How to trust it: https://github.com/ericvh/vr-lsd#trust-the-computer-once");
  }
};

if (atLogin) {
  if (process.env.PASSCODE) console.log("PASSCODE is not saved for the login start. It uses the key below.");
  if (guarded()) console.log("This project is in a folder that macOS guards. If the server does not start, move it, for example to your home folder.");
  await install(["--blender", "--home", ...(plain ? ["--plain"] : [])]).catch((error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
  if (!(await answers(port))) {
    console.error(`It was set up but does not answer yet. Look in ${LOG} for the reason.`);
    process.exit(1);
  }
  describe();
  console.log(`It is running now and starts again at each login. What it prints goes to ${LOG}\nTo stop that: npm run blender -- --not-at-login`);
  process.exit(0);
}

const app = createApp(ask, passcode, blender ? openWorkshop(blender) : null, options);
app.on("error", (error: NodeJS.ErrnoException) => {
  console.error(error.code === "EADDRINUSE" ? `Port ${port} is taken. Is this server already running? If not, set PORT to another number.` : error.message);
  process.exit(1);
});
const ready = () => {
  describe();
  if (isPublic) keepUpToDate(name, certificate!, (next) => (app as SecureServer).setSecureContext(next), console.log);
  if (tunnel) openTunnel();
};
// Without a host it listens on every network, which is what lets other devices in.
if (home) app.listen(port, ready);
else app.listen(port, tunnel ? "127.0.0.1" : process.env.HOST || "127.0.0.1", ready);

/** Headsets only allow immersive pages over https, so borrow a temporary https address. */
function openTunnel() {
  const child = spawn("cloudflared", ["tunnel", "--url", `http://127.0.0.1:${port}`], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  let log = "";
  let found = false;
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    if (found) return;
    log += text;
    const url = log.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)?.[0];
    if (!url) return;
    found = true;
    console.log(`${onlyBlender ? "Blender link, for any page or headset" : "On the headset"}: ${url}/#${passcode}`);
    console.log(`Anyone with that full link can ${onlyBlender ? "make models on this computer" : "use your AI account"}. It stops working when you press Ctrl+C.`);
  });
  child.on("error", () => {
    console.error("cloudflared is not installed. On a Mac: brew install cloudflared");
    process.exit(1);
  });
  child.on("exit", (code) => {
    console.error(`The tunnel closed (${code}).${found ? "" : `\n${log}`}`);
    process.exit(1);
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      child.removeAllListeners("exit");
      child.kill();
      process.exit(0);
    });
  }
}
