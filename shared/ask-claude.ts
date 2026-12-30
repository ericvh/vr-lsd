// Asks Claude for world changes. Used by the server, and by the page when someone enters their own key.
import Anthropic from "@anthropic-ai/sdk";
import { SYSTEM, userMessage } from "./prompt.ts";
import { ReplyReader } from "./reply.ts";
import { countUsage } from "./usage.ts";
import type { Ask, AskEvent } from "./ask.ts";

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export const CLAUDE_MODEL = "claude-opus-5-6";

export interface ClaudeOptions {
  model?: string;
  /** Low by default, because the person is standing there waiting. */
  effort?: string;
  /** Whose key it is, for messages: "The server's" or "Your". */
  whose?: string;
}

export function askClaude(client: Anthropic, { model = CLAUDE_MODEL, effort: wanted, whose = "Your" }: ClaudeOptions = {}): Ask {
  const effort = EFFORTS.find((e) => e === wanted) ?? "low";
  return async function* (request, signal) {
    const reader = new ReplyReader();
    let message: Anthropic.Beta.BetaMessage | undefined;
    // What was used so far, or nothing if Claude never started. A request that breaks off still costs money.
    const used = function* (): Generator<AskEvent> {
      if (!message) return;
      const { usage } = message;
      yield { type: "usage", usage: countUsage(usage.iterations?.length ? usage.iterations : [usage], message.model) };
    };
    try {
      const stream = client.beta.messages.stream(
        {
          model,
          max_tokens: 32000,
          ...(/haiku-4|sonnet-4-5/.test(model) ? {} : { output_config: { effort } }), // those do not take an effort
          // If a safety check declines the request, another Claude model picks it up. Only these offer it.
          ...(/^claude-(fable-5|opus-5|sonnet-5-[56])/.test(model)
            ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }
            : {}),
          system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
          messages: [{ role: "user", content: userMessage(request) }],
        },
        { signal },
      );
      for await (const event of stream) {
        message = stream.currentMessage ?? message;
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          yield* reader.push(event.delta.text);
        }
      }
      message = await stream.finalMessage();
      const { stop_reason } = message;
      yield* used();
      if (stop_reason === "refusal") yield { type: "error", message: "Claude declined that one. Try asking another way." };
      else yield { type: "done", cutShort: stop_reason === "max_tokens" || reader.unfinished };
    } catch (error) {
      if (signal.aborted) return;
      console.error("Claude request failed:", error instanceof Error ? error.message : error);
      yield* used();
      yield { type: "error", message: explain(error, whose, model) };
    }
  };
}

export function explain(error: unknown, whose: string, model: string): string {
  if (error instanceof Anthropic.AuthenticationError) {
    if (error.message.includes("CORS")) return "This Claude organization does not allow keys to be used from a web page. Use the server instead.";
    return `${whose} Claude key was not accepted.`;
  }
  if (error instanceof Anthropic.PermissionDeniedError) return `${whose} Claude key may not use this model.`;
  if (error instanceof Anthropic.NotFoundError) return `Claude has no model called "${model}".`;
  if (error instanceof Anthropic.RateLimitError) return "Claude is rate limited. Wait a moment and try again.";
  if (error instanceof Anthropic.APIConnectionError) return "Claude could not be reached. Check the internet connection. A VPN, a work network or a content blocker can also stop it.";
  if (error instanceof Anthropic.APIError) return `Claude returned an error (${error.status ?? "unknown"}).`;
  return "Claude could not be asked. Is a key set?";
}
