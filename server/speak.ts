// Turns one spoken request into a stream of world changes, using Claude.
import Anthropic from "@anthropic-ai/sdk";
import { SYSTEM, userMessage, type SpeakRequest } from "../shared/prompt.ts";
import { ReplyReader, type ReplyEvent } from "../shared/reply.ts";
import { countUsage, type Usage } from "../shared/usage.ts";

export type ServerEvent = ReplyEvent | { type: "usage"; usage: Usage } | { type: "done"; cutShort: boolean } | { type: "error"; message: string };

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const model = process.env.WORLD_MODEL || "claude-opus-5-6";
const effort = EFFORTS.find((e) => e === process.env.WORLD_EFFORT) ?? "low"; // the person is standing there waiting

export async function* speak(
  client: Anthropic,
  request: SpeakRequest,
  signal: AbortSignal,
): AsyncGenerator<ServerEvent> {
  const reader = new ReplyReader();
  let message: Anthropic.Beta.BetaMessage | undefined;
  // What was used so far, or nothing if Claude never started. A request that breaks off still costs money.
  const used = function* (): Generator<ServerEvent> {
    if (!message) return;
    const { usage } = message;
    yield { type: "usage", usage: countUsage(usage.iterations?.length ? usage.iterations : [usage], message.model) };
  };
  try {
    const stream = client.beta.messages.stream(
      {
        model,
        max_tokens: 32000,
        output_config: { effort },
        // If a safety check declines the request, another Claude model picks it up.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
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
    yield { type: "error", message: explain(error) };
  }
}

function explain(error: unknown): string {
  if (error instanceof Anthropic.AuthenticationError) return "The server's Claude key was not accepted.";
  if (error instanceof Anthropic.PermissionDeniedError) return "The server's Claude key may not use this model.";
  if (error instanceof Anthropic.RateLimitError) return "Claude is rate limited. Wait a moment and try again.";
  if (error instanceof Anthropic.APIConnectionError) return "The server could not reach Claude.";
  if (error instanceof Anthropic.APIError) return `Claude returned an error (${error.status ?? "unknown"}).`;
  return "The server could not ask Claude. Is a key set?";
}
