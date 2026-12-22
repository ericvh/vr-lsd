// Asks an AI for world changes. This file covers any service that speaks OpenAI's chat format, which includes
// OpenAI, Gemini and most programs for running your own model. Claude has its own file, ask-claude.ts.
import { SYSTEM, userMessage, type SpeakRequest } from "./prompt.ts";
import { ReplyReader, type ReplyEvent } from "./reply.ts";
import { countUsage, estimateUsage, type Usage } from "./usage.ts";

export type AskEvent =
  | ReplyEvent
  | { type: "usage"; usage: Usage }
  | { type: "done"; cutShort: boolean }
  | { type: "error"; message: string };

/** Always ends with "done" or "error", unless the signal stops it. */
export type Ask = (request: SpeakRequest, signal: AbortSignal) => AsyncGenerator<AskEvent>;

export interface ChatService {
  /** How to name it to the person, such as "OpenAI". */
  name: string;
  /** Ends before /chat/completions, such as https://api.openai.com/v1 */
  url: string;
  key: string;
  model: string;
  /** Asks for quick answers. Many small models do not know this setting, so leave it out for those. */
  effort?: string;
  /** Whether the list prices in usage.ts apply. If not, a cost shows only when the service reports one. */
  priced: boolean;
}

export const chatHeaders = (key: string): Record<string, string> => ({
  "content-type": "application/json",
  ...(key ? { authorization: `Bearer ${key}` } : {}),
});

export function askChat(service: ChatService): Ask {
  return async function* (request, signal) {
    const { name, model } = service;
    const reader = new ReplyReader();
    const user = userMessage(request);
    const stop = new AbortController();
    const both = AbortSignal.any([signal, stop.signal]);
    let said = "";
    let tokens: ChatUsage | null = null;
    const used = (): AskEvent => ({ type: "usage", usage: tokens ? chatUsage(tokens, service) : estimateUsage(SYSTEM + user, said) });
    const send = (extra: object) =>
      fetch(`${service.url.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: chatHeaders(service.key),
        signal: both,
        body: JSON.stringify({
          model,
          stream: true,
          stream_options: { include_usage: true },
          messages: [{ role: "system", content: SYSTEM }, { role: "user", content: user }],
          ...extra,
        }),
      });
    try {
      let response = await send(service.effort ? { reasoning_effort: service.effort } : {});
      // Older models refuse the effort setting, and every other part of the request is plain.
      if (response.status === 400 && service.effort) response = await send({});
      if (!response.ok || !response.body) {
        yield { type: "error", message: explainStatus(response.status, name, model) };
        return;
      }
      const answer = new AnswerText();
      let finish: string | null = null;
      for await (const event of serverSentEvents(response.body)) {
        if (event.error) throw new Error("the service reported an error");
        if (event.usage) tokens = event.usage;
        const choice = event.choices?.[0];
        finish = choice?.finish_reason ?? finish;
        if (typeof choice?.delta?.content !== "string") continue;
        said += choice.delta.content;
        yield* reader.push(answer.push(choice.delta.content));
        if (reader.full) break; // a small model can repeat itself forever
      }
      yield used();
      if (finish === "content_filter") yield { type: "error", message: `${name} declined that one. Try asking another way.` };
      else yield { type: "done", cutShort: finish === "length" || reader.unfinished || reader.full };
    } catch (error) {
      if (signal.aborted) return;
      if (said) yield used();
      console.error(`${name} request failed:`, error instanceof Error ? error.message : error);
      yield { type: "error", message: said ? `${name} stopped partway.` : `${name} could not be reached.` };
    } finally {
      stop.abort();
    }
  };
}

export function explainStatus(status: number, name: string, model: string): string {
  if (status === 401 || status === 403) return `${name} did not accept the key.`;
  if (status === 404) return `${name} does not have a model called "${model}" at that address.`;
  if (status === 402) return `${name} says the account is out of credit.`;
  if (status === 429) return `${name} is limiting requests, or the account is out of credit. Wait a moment and try again.`;
  return `${name} returned an error (${status}).`;
}

interface ChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  /** Dollars. OpenRouter reports this. */
  cost?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
}
interface ChatChunk {
  error?: unknown;
  usage?: ChatUsage | null;
  choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[];
}

function chatUsage(u: ChatUsage, service: ChatService): Usage {
  const read = u.prompt_tokens ?? 0;
  const cached = Math.min(u.prompt_tokens_details?.cached_tokens ?? 0, read);
  // Some services leave thinking out of completion_tokens but count it in the total.
  const wrote = Math.max(u.completion_tokens ?? 0, (u.total_tokens ?? 0) - read);
  const usage = countUsage(
    [{ input_tokens: read - cached, cache_read_input_tokens: cached, cache_creation_input_tokens: 0, output_tokens: wrote }],
    service.model,
  );
  return service.priced ? usage : { ...usage, cost: u.cost ?? null };
}

async function* serverSentEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ChatChunk> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    buffer += done ? decoder.decode() + "\n" : decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      const data = line.startsWith("data:") ? line.slice(5).trim() : "";
      if (data === "[DONE]") return;
      if (data) yield JSON.parse(data) as ChatChunk;
    }
    if (done) return;
  }
}

/** Some models write their thinking first, between <think> tags. It can hold half-made changes, so drop it. */
class AnswerText {
  #held: string | null = "";

  push(text: string): string {
    if (this.#held === null) return text;
    this.#held += text;
    const start = this.#held.trimStart();
    if (start.startsWith("<think>")) {
      const end = start.indexOf("</think>");
      if (end < 0) return "";
      this.#held = null;
      return start.slice(end + 8);
    }
    if ("<think>".startsWith(start)) return "";
    const all = this.#held;
    this.#held = null;
    return all;
  }
}
