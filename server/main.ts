import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { createApp } from "./app.ts";

const port = Number(process.env.PORT) || 8787;
const passcode = process.env.PASSCODE || randomBytes(9).toString("base64url");
const tunnel = process.argv.includes("--tunnel");

createApp(new Anthropic(), passcode).listen(port, tunnel ? "127.0.0.1" : process.env.HOST || "127.0.0.1", () => {
  console.log(`On this computer: http://localhost:${port}/#${passcode}`);
  if (tunnel) openTunnel();
});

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
    console.log(`On the headset:   ${url}/#${passcode}`);
    console.log("Anyone with that full link can spend your Claude credit. It stops working when you press Ctrl+C.");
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
