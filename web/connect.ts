// Lets each person choose which AI builds their world and keep their own keys for it, one per service.
// Keys stay in this browser and go only to the service they belong to. They are never part of the world.
import { chatHeaders, explainStatus } from "../shared/ask.ts";
import { returningSignIn, startSignIn } from "./signin.ts";

export type Provider = "openrouter" | "claude" | "openai" | "gemini" | "own";
export interface Connection {
  provider: Provider;
  url: string;
  key: string;
  model: string;
}

interface Service {
  name: string;
  /** What to say about it where people pick one. */
  about: string;
  url: string;
  /** Suggested first, when the service offers it. */
  model: string;
  /** Where people make a key. */
  keys?: string;
  effort?: string;
  priced: boolean;
}
export const PROVIDERS: Record<Provider, Service> = {
  openrouter: { name: "OpenRouter", about: "Sign in, with no key to copy. One account for Claude, GPT, Gemini and many more.", url: "https://openrouter.ai/api/v1", model: "anthropic/claude-opus-5.6", keys: "https://openrouter.ai/settings/keys", effort: "low", priced: false },
  claude: { name: "Claude", about: "Use a key from your Claude Console account.", url: "https://api.anthropic.com", model: "claude-opus-5-6", keys: "https://platform.claude.com/keys/api-keys", effort: "low", priced: true },
  openai: { name: "OpenAI", about: "Use a key from your OpenAI Platform account.", url: "https://api.openai.com/v1", model: "gpt-6.2-sol", keys: "https://platform.openai.com/api-keys", effort: "low", priced: true },
  gemini: { name: "Gemini", about: "Use a key from Google AI Studio.", url: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.8-flash", keys: "https://aistudio.google.com/apikey", effort: "low", priced: true },
  own: { name: "Your server", about: "A model or agent you run yourself, such as with Ollama or LM Studio.", url: "", model: "", priced: false },
};

type Choice = Provider | "server";
interface Ring {
  current: Choice | null;
  saved: Partial<Record<Provider, Connection>>;
  /** They chose to look around first, so don't offer the setup again until they ask. */
  skipped?: boolean;
}
const STORE = "world-ai";

function readRing(): { ring: Ring; keep: boolean } {
  for (const keep of [true, false]) {
    try {
      const ring = JSON.parse((keep ? localStorage : sessionStorage).getItem(STORE) ?? "null") as Ring | null;
      if (ring?.saved) return { ring, keep };
    } catch {
      // Private browsing can refuse storage, and an unreadable entry is the same as none.
    }
  }
  return { ring: { current: null, saved: {} }, keep: true };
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
    // OpenRouter shows its models to anyone, so ask about the key first.
    const key = to.provider === "openrouter" ? await fetch(`${to.url}/key`, { headers: chatHeaders(to.key) }) : null;
    if (key && !key.ok) response = key;
    else response = await fetch(claude ? `${to.url}/v1/models?limit=1000` : `${to.url}/models`, {
      headers: claude
        ? { authorization: `Bearer ${to.key}`, "anthropic-version": "2026-10-21", "anthropic-dangerous-direct-browser-access": "true" }
        : chatHeaders(to.key),
    });
  } catch {
    if (to.provider !== "own") throw new Error(UNREACHED(name));
    throw new Error(
      `This page could not reach that address. The server must be running and must allow requests from ${location.origin} (for Ollama, set OLLAMA_ORIGINS to that).${blocked(to.url) ? ` ${PLAIN_HTTP}` : ""}`,
    );
  }
  if (response.status === 404 && to.provider === "own") return []; // not every server can list its models
  if (!response.ok) {
    const detail = claude ? await response.text().catch(() => "") : "";
    if (detail.includes("CORS")) throw new Error("This Claude organization does not allow keys to be used from a web page.");
    throw new Error(explainStatus(to.provider === "gemini" && response.status === 400 ? 401 : response.status, name, to.model || "that"));
  }
  const body = (await response.json().catch(() => null)) as { data?: { id?: unknown }[] } | null;
  if (!Array.isArray(body?.data)) throw new Error(`${name} did not answer in the expected way. Check the address.`);
  const all = body.data.flatMap((m) => (typeof m.id === "string" ? [m.id.replace(/^models\//, "")] : []));
  return to.provider === "own" ? all : all.filter((id) => !NOT_CHAT.test(id));
}
/** These services list everything they offer, including models that can't hold a conversation or answer right away. */
const NOT_CHAT = /embed|tts|image|audio|whisper|moderation|realtime|transcribe|veo|imagen|sora|dall-e|:batch$/i;

/** The browser gives no reason when a request never arrives, so name the usual ones. */
const UNREACHED = (name: string) => `This page could not reach ${name}. Check the internet connection. A VPN, a work network or a content blocker can also stop it.`;
const PLAIN_HTTP = "Safari does not let a secure page like this one reach a plain http address. Give the model an https address, or run this project's server beside it.";
const blocked = (url: string) => location.protocol === "https:" && /^http:/i.test(url);

interface Page {
  /** Called at once and whenever the choice changes, with null when nothing is chosen. */
  use(choice: Connection | "server" | null, label: string): void;
  /** Called when someone finishes the steps. */
  ready(): void;
  /** Called just before the page goes away to sign in, so the world can be put aside. */
  leaving(): void;
}

/** Sets up the steps for connecting an AI, and shows them on a first visit. Returns a way to open them later. */
export function setUpConnections(hasServer: boolean, page: Page) {
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const dialog = $<HTMLDialogElement>("ai");
  const url = $<HTMLInputElement>("ai-url");
  const key = $<HTMLInputElement>("ai-key");
  const list = $<HTMLSelectElement>("ai-model");
  const typed = $<HTMLInputElement>("ai-model-name");
  const keep = $<HTMLInputElement>("ai-keep");
  const problem = $("ai-problem");
  const next = $<HTMLButtonElement>("ai-next");
  const { ring, keep: kept } = readRing();
  keep.checked = kept;

  let step: "pick" | "connect" | "model" = "pick";
  let provider: Provider = "openrouter";
  let tested: Connection | null = null;
  /** Goes up when the person moves on, so that a slow answer from an earlier step is ignored. */
  let turn = 0;

  const apply = () => {
    const now = ring.current ?? (hasServer ? "server" : null);
    const saved = now && now !== "server" ? ring.saved[now] : undefined;
    if (saved) page.use(saved, PROVIDERS[saved.provider].name);
    else if (hasServer) page.use("server", "this server");
    else page.use(null, "");
  };
  const finish = (choice: Choice) => {
    ring.current = choice;
    writeRing(ring, keep.checked);
    dialog.close();
    apply();
    page.ready();
  };

  const show = (to: typeof step, title: string) => {
    step = to;
    turn++;
    problem.textContent = "";
    next.disabled = false;
    $("ai-title").textContent = title;
    $("ai-pick").hidden = step !== "pick";
    $("ai-fields").hidden = step !== "connect";
    $("ai-choose").hidden = step !== "model";
    // Fields in a hidden step must not stop the form from being sent.
    for (const field of [url, key, list, typed]) field.disabled = true;
    $("ai-back").hidden = step === "pick";
    $("ai-forget").hidden = step === "pick" || !ring.saved[provider];
    next.hidden = step === "pick";
    next.textContent = step === "connect" ? "Test it" : "Start building";
    $("ai-cancel").hidden = step !== "pick";
    $("ai-cancel").textContent = ring.current || hasServer ? "Close" : "Just look around";
    if (dialog.open) $("ai-title").focus();
  };

  const pick = () => {
    show("pick", "What should build your world?");
    const choices: [Choice, string, string][] = (Object.keys(PROVIDERS) as Provider[]).map((p) => [p, p === "own" ? "My own server" : PROVIDERS[p].name, PROVIDERS[p].about]);
    if (hasServer) choices.unshift(["server", "This page's server", "Already set up. Nothing to enter."]);
    const now = ring.current ?? (hasServer ? "server" : null);
    $("ai-choices").replaceChildren(
      ...choices.map(([choice, name, about]) => {
        const button = document.createElement("button");
        button.type = "button";
        button.value = choice;
        const state = choice === now ? "In use" : choice !== "server" && ring.saved[choice] ? "Connected" : "";
        button.append(Object.assign(document.createElement("strong"), { textContent: name }));
        if (state) button.append(Object.assign(document.createElement("em"), { textContent: state }));
        button.append(Object.assign(document.createElement("small"), { textContent: about }));
        button.onclick = () => {
          if (choice === "server") return finish("server");
          provider = choice;
          connect();
          if (ring.saved[choice]) void test(); // straight on to its models
        };
        return button;
      }),
    );
  };

  const connect = () => {
    const { name, keys, ...standard } = PROVIDERS[provider];
    const own = provider === "own";
    show("connect", own ? "Connect your own server" : `Connect ${name}`);
    const saved = ring.saved[provider];
    url.disabled = !own;
    key.disabled = false;
    url.required = own;
    url.value = saved?.url ?? standard.url;
    key.required = !own;
    key.value = saved?.key ?? "";
    $("ai-signin").hidden = provider !== "openrouter";
    $("ai-address").hidden = !own;
    $("ai-key-label").textContent = own ? "Key, if your server needs one" : provider === "openrouter" ? "Or paste a key" : "Paste the key here";
    $("ai-steps").hidden = own || provider === "openrouter";
    if (keys) {
      const link = $<HTMLAnchorElement>("ai-keys");
      link.href = keys;
      link.textContent = `Open the ${name} keys page`;
    }
    $("ai-paste").hidden = own;
    $("ai-where").textContent = `The key is saved in this browser, unencrypted, and is sent only to ${own ? "your server" : name}.`;
    warn();
  };
  const warn = () => (problem.textContent = provider === "own" && blocked(url.value) ? PLAIN_HTTP : "");

  /** Checks the key and address, then moves on to the models. */
  const test = async () => {
    // Only an address someone typed needs tidying. Claude's own address has no /v1, and adding one breaks it.
    const to: Connection = { provider, url: provider === "own" ? tidy(url.value) : PROVIDERS[provider].url, key: key.value.trim(), model: "" };
    const mine = ++turn;
    next.disabled = true;
    problem.textContent = "Testing the connection…";
    try {
      if (!/^https?:\/\//i.test(to.url)) throw new Error("The address must start with https:// or http://.");
      const known = await models(to);
      if (mine === turn) model(to, known);
    } catch (error) {
      if (mine !== turn) return;
      next.disabled = false;
      problem.textContent = error instanceof Error ? error.message : "That did not work.";
    }
  };

  const model = (to: Connection, known: string[]) => {
    show("model", known.length ? "It works. Choose a model" : "Which model should it use?");
    tested = to;
    const before = ring.saved[provider]?.model;
    const suggested = PROVIDERS[provider].model;
    list.hidden = list.disabled = !known.length;
    typed.hidden = typed.disabled = known.length > 0;
    typed.value = before ?? "";
    $("ai-model-note").textContent = known.length ? "" : "That address answered, but it does not list its models. Enter the name your server uses.";
    const option = (value: string, text = value) => Object.assign(document.createElement("option"), { value, textContent: text });
    const rest = known.filter((id) => id !== suggested);
    list.replaceChildren(
      option("", "Choose one"),
      ...(rest.length < known.length ? [option(suggested, `${suggested} (suggested)`)] : []),
      ...rest.map((id) => option(id)),
    );
    list.value = [before, suggested, known.length === 1 ? known[0] : ""].find((id) => id && known.includes(id)) ?? "";
  };

  const open = () => {
    pick();
    if (!dialog.open) dialog.showModal();
  };
  url.onchange = warn;
  $("ai-open").onclick = open;
  $("ai-back").onclick = () => (step === "model" ? connect() : pick());
  $("ai-cancel").onclick = () => dialog.close();
  dialog.addEventListener("close", () => {
    turn++;
    if (ring.current || ring.skipped || Object.keys(ring.saved).length) return;
    ring.skipped = true;
    writeRing(ring, true);
  });
  $("ai-forget").onclick = () => {
    delete ring.saved[provider];
    if (ring.current === provider) ring.current = null;
    writeRing(ring, keep.checked);
    apply();
    connect();
    problem.textContent = `Removed from this browser. To stop the key working anywhere, delete it at ${provider === "own" ? "your server" : PROVIDERS[provider].name}.`;
  };
  $("ai-signin").onclick = async () => {
    try {
      page.leaving();
      await startSignIn(keep.checked);
    } catch (error) {
      problem.textContent = error instanceof Error ? error.message : "That did not work.";
    }
  };
  $("ai-form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (next.disabled) return;
    if (step === "connect") return void test();
    if (step !== "model" || !tested) return;
    ring.saved[provider] = { ...tested, model: list.disabled ? typed.value.trim() : list.value };
    finish(provider);
  });

  apply();
  const signIn = returningSignIn();
  if (signIn) {
    provider = "openrouter";
    keep.checked = signIn.keep;
    open();
    connect();
    next.disabled = true;
    problem.textContent = "Finishing the sign-in…";
    signIn.key().then(
      (got) => {
        // Saved at once, because the code can't be used again.
        ring.saved.openrouter = { provider: "openrouter", url: PROVIDERS.openrouter.url, key: got, model: ring.saved.openrouter?.model ?? "" };
        writeRing(ring, keep.checked);
        apply();
        if (!dialog.open || provider !== "openrouter" || step !== "connect") return;
        connect();
        void test();
      },
      (error: Error) => {
        if (step !== "connect") return;
        next.disabled = false;
        problem.textContent = error.message;
      },
    );
  } else if (!hasServer && !ring.current && !ring.skipped) open();
  return open;
}

/** Servers that use OpenAI's format answer under /v1, which is easy to leave out. */
function tidy(address: string): string {
  const url = address.trim().replace(/\/+$/, "");
  return /^https?:\/\/[^/]+$/i.test(url) ? `${url}/v1` : url;
}
