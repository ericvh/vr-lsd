// The web server: hosts the built page and the one endpoint that talks to Claude.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type Anthropic from "@anthropic-ai/sdk";
import { RequestSchema } from "../shared/prompt.ts";
import { speak, type ServerEvent } from "./speak.ts";

const DIST = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
};
const MAX_BODY = 2_000_000;
const MAX_AT_ONCE = 3;

const digest = (s: string) => createHash("sha256").update(s).digest();

export function createApp(client: Anthropic, passcode: string) {
  let running = 0;

  async function handleSpeak(req: IncomingMessage, res: ServerResponse) {
    // The address may be public while testing on a headset, and each request costs money.
    const given = String(req.headers["x-passcode"] ?? "");
    if (!timingSafeEqual(digest(given), digest(passcode))) {
      return sendError(res, 401, "Open the full link that the server printed, including the part after #.");
    }
    if (running >= MAX_AT_ONCE) return sendError(res, 429, "Still working on earlier requests.");
    running++;
    try {
      const body = await readBody(req);
      if (body === null) return sendError(res, 413, "That world is too large to send.");
      let json: unknown;
      try {
        json = JSON.parse(body);
      } catch {
        return sendError(res, 400, "The request was not readable.");
      }
      const parsed = RequestSchema.safeParse(json);
      if (!parsed.success) return sendError(res, 400, "The request was not in the expected form.");

      const gone = new AbortController();
      res.on("close", () => gone.abort());
      res.writeHead(200, {
        "content-type": "application/x-ndjson",
        "cache-control": "no-store, no-transform",
        "x-accel-buffering": "no",
      });
      res.flushHeaders();
      for await (const event of speak(client, parsed.data, gone.signal)) {
        res.write(JSON.stringify(event) + "\n");
      }
      res.end();
    } finally {
      running--;
    }
  }

  async function handleFile(req: IncomingMessage, res: ServerResponse) {
    let name: string;
    try {
      name = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    } catch {
      return void res.writeHead(400).end();
    }
    const file = path.join(DIST, name === "/" ? "index.html" : name);
    if (!file.startsWith(DIST + path.sep)) return void res.writeHead(404).end();
    try {
      const data = await readFile(file);
      res.writeHead(200, {
        "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
        "cache-control": name.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      });
      res.end(data);
    } catch {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end(name === "/" ? "Run `npm run build` first." : "Not found");
    }
  }

  return createServer((req, res) => {
    const route =
      req.method === "POST" && req.url === "/api/speak"
        ? handleSpeak(req, res)
        : req.method === "GET"
          ? handleFile(req, res)
          : Promise.resolve(void res.writeHead(405).end());
    route.catch((error) => {
      console.error("Request failed:", error);
      if (!res.headersSent) sendError(res, 500, "The server had a problem.");
      else res.end();
    });
  });
}

function sendError(res: ServerResponse, status: number, message: string) {
  const event: ServerEvent = { type: "error", message };
  res.writeHead(status, { "content-type": "application/x-ndjson" });
  res.end(JSON.stringify(event) + "\n");
}

async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
