// Lets each person choose which AI builds their world and keep their own keys for it, one per service.
// Keys stay in this browser and go only to the service they belong to. They are never part of the world.
import { chatHeaders, explainStatus } from "../shared/ask.ts";

export type Provider = "claude" | "openai" | "gemini" | "own";
export interface Connection {
  provider: Provider;
  url: string;
  key: string;
  model: string;
}

export const PROVIDERS: Record<Provider, { name: string; url: string; model: string; keys?: string; effort?: string; priced: boolean }> = {
  claude: { name: "Claude", url: "https://api.anthropic.com", model: "claude-opus-5-6", keys: "https://platform.claude.com/keys/api-keys", effort: "low", priced: true },
  openai: { name: "OpenAI", url: "https://api.openai.com/v1", model: "gpt-6.2-sol", keys: "https://platform.openai.com/api-keys", effort: "low", priced: true },
  gemini: { name: "Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.8-flash", keys: "https://aistudio.google.com/apikey", effort: "low", priced: true },
  own: { name: "Your server", url: "", model: "", priced: false },
};

type Choice = Provider | "server";
interface Ring {
  current: Choice | null;
  saved: Partial<Record<Provider, Connection>>;
}
const STORE = "world-ai";

function readRing(): Ring {
  for (const store of [() => localStorage, () => sessionStorage]) {
    try {
      const ring = JSON.parse(store().getItem(STORE) ?? "null") as Ring | null;
      if (ring?.saved) return ring;
    } catch {
      // Private browsing can refuse storage, and an unreadable entry is the same as none.
    }
  }
  return { current: null, saved: {} };
}

function writeRing(ring: Ring, keep: boolean) {
  try {
    localStorage.removeItem(STORE);
    sessionStorage.removeItem(STORE);
    (keep ? localStorage : sessionStorage).setItem(STORE, JSON.stringify(ring));
  } catch {
    // It still works until the page is closed.
  }
}

/** Asks the service for its models. This is free, and proves the key and address work from this page. */
async function models(to: Connection): Promise<string[]> {
  const { name } = PROVIDERS[to.provider];
  const claude = to.provider === "claude";
  let response: Response;
  try {
    response = await fetch(claude ? `${to.url}/v1/models?limit=1000` : `${to.url}/models`, {
      headers: claude
        ? { authorization: `Bearer ${to.key}`, "anthropic-version": "2026-10-21", "anthropic-dangerous-direct-browser-access": "true" }
        : chatHeaders(to.key),
    });
  } catch {
    if (to.provider !== "own") throw new Error(`${name} could not be reached.`);
    throw new Error(
      `This page could not reach that address. The server must be running and must allow requests from ${location.origin} (for Ollama, set OLLAMA_ORIGINS to that).${blocked(to.url) ? ` ${PLAIN_HTTP}` : ""}`,
    );
  }
  if (response.status === 404 && to.provider === "own" && to.model) return []; // not every server can list its models
  if (!response.ok) {
    const detail = claude ? await response.text().catch(() => "") : "";
    if (detail.includes("CORS")) throw new Error("This Claude organization does not allow keys to be used from a web page.");
    throw new Error(explainStatus(to.provider === "gemini" && response.status === 400 ? 401 : response.status, name, to.model || "that"));
  }
  const body = (await response.json().catch(() => null)) as { data?: { id?: unknown }[] } | null;
  if (!Array.isArray(body?.data)) throw new Error(`${name} did not answer in the expected way. Check the address.`);
  return body.data.flatMap((m) => (typeof m.id === "string" ? [m.id.replace(/^models\//, "")] : []));
}

const PLAIN_HTTP = "Safari does not let a secure page like this one reach a plain http address. Give the model an https address, or run this project's server beside it.";
const blocked = (url: string) => location.protocol === "https:" && /^http:/i.test(url);

/** Sets up the dialog. Calls use() now and whenever the choice changes, with null when nothing is chosen. */
export function setUpConnections(hasServer: boolean, use: (choice: Connection | "server" | null, label: string) => void) {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const dialog = $<HTMLDialogElement>("ai");
  const who = $<HTMLSelectElement>("ai-who");
  const url = $<HTMLInputElement>("ai-url");
  const key = $<HTMLInputElement>("ai-key");
  const model = $<HTMLInputElement>("ai-model");
  const keep = $<HTMLInputElement>("ai-keep");
  const problem = $("ai-problem");
  const connect = $<HTMLButtonElement>("ai-connect");
  const ring = readRing();
  if (!hasServer) who.querySelector('[value="server"]')!.remove();

  const apply = () => {
    const now = ring.current ?? (hasServer ? "server" : null);
    const saved = now && now !== "server" ? ring.saved[now] : undefined;
    if (saved) use(saved, PROVIDERS[saved.provider].name);
    else if (hasServer) use("server", "this server");
    else use(null, "");
  };

  const fill = () => {
    const choice = who.value as Choice;
    const server = choice === "server";
    $("ai-fields").hidden = server;
    problem.textContent = "";
    $("ai-models").replaceChildren();
    if (server) return;
    const { name, keys, ...standard } = PROVIDERS[choice];
    const saved = ring.saved[choice];
    $("ai-address").hidden = choice !== "own";
    url.required = choice === "own";
    url.value = saved?.url ?? standard.url;
    key.required = choice !== "own";
    key.value = saved?.key ?? "";
    model.value = saved?.model ?? standard.model;
    $("ai-key-note").textContent = choice === "own" ? "Leave the key empty if your server does not need one." : "Use a separate key with a low spending limit. ";
    if (keys) $("ai-key-note").append(Object.assign(document.createElement("a"), { href: keys, target: "_blank", rel: "noreferrer", textContent: `Get a ${name} key` }));
    $("ai-where").textContent = `The key is saved in this browser, unencrypted, and is sent only to ${choice === "own" ? "your server" : name}. It does not sync to your other devices.`;
    $("ai-forget").hidden = !saved;
    warn();
  };
  const warn = () => (problem.textContent = who.value === "own" && blocked(url.value) ? PLAIN_HTTP : "");

  const open = () => {
    who.value = ring.current ?? (hasServer ? "server" : "claude");
    if (!who.value) who.value = "claude";
    fill();
    dialog.showModal();
  };
  who.onchange = fill;
  url.onchange = warn;
  $("ai-open").onclick = open;
  $("ai-cancel").onclick = () => dialog.close();
  $("ai-forget").onclick = () => {
    const choice = who.value as Provider;
    delete ring.saved[choice];
    if (ring.current === choice) ring.current = null;
    writeRing(ring, keep.checked);
    apply();
    fill();
    problem.textContent = `Removed from this browser. To stop the key working anywhere, delete it at ${choice === "own" ? "your server" : PROVIDERS[choice].name}.`;
  };

  $("ai-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (connect.disabled) return;
    const choice = who.value as Choice;
    if (choice !== "server") {
      const to: Connection = { provider: choice, url: url.value.trim().replace(/\/+$/, ""), key: key.value.trim(), model: model.value.trim() };
      connect.disabled = who.disabled = true;
      problem.textContent = "Checking…";
      try {
        if (!/^https?:\/\//i.test(to.url)) throw new Error("The address must start with https:// or http://.");
        const known = await models(to);
        $("ai-models").replaceChildren(...known.map((id) => Object.assign(document.createElement("option"), { value: id })));
        if (!to.model && known.length === 1) to.model = model.value = known[0]!;
        if (!to.model) throw new Error(known.length ? `Choose a model: ${known.slice(0, 8).join(", ")}${known.length > 8 ? "…" : ""}` : "Enter the model's name.");
        if (known.length && !known.includes(to.model)) throw new Error(`${PROVIDERS[choice].name} does not list "${to.model}". Pick one from the model box.`);
      } catch (error) {
        problem.textContent = error instanceof Error ? error.message : "That did not work.";
        return;
      } finally {
        connect.disabled = who.disabled = false;
      }
      ring.saved[choice] = to;
    }
    ring.current = choice;
    writeRing(ring, keep.checked);
    dialog.close();
    apply();
  });
  apply();
  return open;
}
