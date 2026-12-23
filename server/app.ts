// The web server: hosts the built page and the one endpoint that talks to the AI.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RequestSchema } from "../shared/prompt.ts";
import type { Ask, AskEvent } from "../shared/ask.ts";
import { ModelSchema } from "../shared/models.ts";
import type { Workshop } from "./workshop.ts";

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

export interface Options {
  /** With these it answers over https. */
  secure?: { key: string; cert: string };
  /** Decides by address who may connect at all. */
  admit?: (address: string | undefined) => boolean;
}

/** Without an AI it only makes models, for pages that are hosted somewhere else. */
export function createApp(ask: Ask | null, passcode: string, workshop: Workshop | null = null, { secure, admit }: Options = {}) {
  let running = 0;
  const allowed = (req: IncomingMessage) => timingSafeEqual(digest(String(req.headers["x-passcode"] ?? "")), digest(passcode));

  async function handleSpeak(req: IncomingMessage, res: ServerResponse) {
    // The address may be public while testing on a headset, and each request costs money.
    if (!allowed(req)) {
      return sendError(res, 401, "Open the full link that the server printed, including the part after #.");
    }
    if (!ask) return sendError(res, 404, "This server only makes models.");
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
      for await (const event of ask(parsed.data, gone.signal)) {
        res.write(JSON.stringify(event) + "\n");
      }
      res.end();
    } finally {
      running--;
    }
  }

  /** Pages on any site may ask, because the passcode is what decides. */
  async function handleModel(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("access-control-allow-origin", "*");
    const say = (status: number, message: string) => void res.writeHead(status, { "content-type": "text/plain" }).end(message);
    if (req.method === "OPTIONS") {
      return void res.writeHead(204, { "access-control-allow-headers": "content-type, x-passcode", "access-control-allow-methods": "GET, POST", "access-control-max-age": "86400" }).end();
    }
    if (!allowed(req)) return say(401, "The Blender server did not accept that key. Copy the one it printed when it started.");
    // Having no Blender is normal, so asking about it is not an error.
    if (req.method === "GET") return void res.writeHead(workshop ? 200 : 204).end();
    if (!workshop) return say(404, "This server has no Blender.");
    if (req.method !== "POST") return say(405, "Not allowed");
    const body = await readBody(req);
    let json: unknown;
    try {
      json = JSON.parse(body ?? "");
    } catch {
      return say(400, "The request was not readable.");
    }
    const model = ModelSchema.safeParse(json);
    if (!model.success) return say(400, "Blender has no builder for that.");
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    try {
      const file = await workshop.make(model.data, gone.signal);
      res.writeHead(200, { "content-type": "model/gltf-binary", "cache-control": "no-store" }).end(file);
    } catch (error) {
      if (gone.signal.aborted) return;
      console.error("Blender failed:", error instanceof Error ? error.message : error);
      say(500, "Blender could not make that one.");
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

  const answer = (req: IncomingMessage, res: ServerResponse) => {
    const route =
      req.url === "/api/model"
        ? handleModel(req, res)
        : !ask && req.method === "GET"
          ? Promise.resolve(void res.writeHead(200, { "content-type": "text/plain" }).end("This is a Blender server. In the app, press Blender and enter the address and key that this server printed."))
        : req.method === "POST" && req.url === "/api/speak"
        ? handleSpeak(req, res)
        : req.method === "GET"
          ? handleFile(req, res)
          : Promise.resolve(void res.writeHead(405).end());
    route.catch((error) => {
      console.error("Request failed:", error);
      if (!res.headersSent) sendError(res, 500, "The server had a problem.");
      else res.end();
    });
  };
  const server = secure ? createSecureServer(secure, answer) : createServer(answer);
  if (admit) server.on("connection", (socket) => void (admit(socket.remoteAddress) || socket.destroy()));
  return server;
}

function sendError(res: ServerResponse, status: number, message: string) {
  const event: AskEvent = { type: "error", message };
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
