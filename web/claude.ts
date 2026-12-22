// Two ways to reach Claude: this project's server, or the viewer's own Claude account inside a claude.ai page.
import { SYSTEM, userMessage, type SpeakRequest } from "../shared/prompt.ts";
import { ReplyReader, type ReplyEvent } from "../shared/reply.ts";
import { estimateUsage, type Usage } from "../shared/usage.ts";

export type BuilderEvent = ReplyEvent | { type: "usage"; usage: Usage };

export interface Builder {
  /** Calls onEvent as changes arrive. Resolves to true if the reply was cut short. Throws with a readable message. */
  speak(request: SpeakRequest, onEvent: (event: BuilderEvent) => void): Promise<boolean>;
}

type ServerEvent = BuilderEvent | { type: "done"; cutShort: boolean } | { type: "error"; message: string };

export function serverBuilder(passcode: string): Builder {
  return {
    async speak(request, onEvent) {
      let response: Response;
      try {
        response = await fetch("api/speak", {
          method: "POST",
          headers: { "content-type": "application/json", "x-passcode": passcode },
          body: JSON.stringify(request),
        });
      } catch {
        throw new Error("The server cannot be reached.");
      }
      if (!response.body) throw new Error("The server sent nothing back.");
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        buffer += value ?? "";
        const lines = buffer.split("\n");
        buffer = done ? "" : lines.pop()!;
        for (const line of lines) {
          if (!line.trim()) continue;
          let event: ServerEvent;
          try {
            event = JSON.parse(line);
          } catch {
            throw new Error(`The server had a problem (${response.status}).`);
          }
          if (event.type === "error") throw new Error(event.message);
          if (event.type === "done") return event.cutShort;
          onEvent(event);
        }
        if (done) throw new Error("The connection dropped.");
      }
    },
  };
}

interface Sample {
  (input: string, opts: { onText: (t: { text: string }) => void; cache: boolean }): Promise<{ text: string; truncated: boolean }>;
}
export interface ClaudePage {
  use(name: "sample"): Promise<Sample | null>;
  use(name: "dictation"): Promise<Dictation | null>;
  use(name: "downloads"): Promise<{ save(file: { filename: string; data: Blob }): Promise<unknown> } | null>;
  hot?: { snapshot(save: () => unknown): void; ready?(start: (data: unknown) => void): void; data?: unknown };
}
export interface Dictation {
  start(): Promise<void>;
  stop(): Promise<void>;
  onPartial(f: (e: { text: string }) => void): void;
  onFinal(f: (e: { text: string }) => void): void;
}
declare global {
  interface Window {
    claude?: ClaudePage;
  }
}

export function previewBuilder(): Builder {
  return {
    async speak(request, onEvent) {
      const sample = await window.claude?.use("sample");
      if (!sample) throw new Error("Claude is not available on this page. Open it while signed in to claude.ai.");
      const reader = new ReplyReader();
      const prompt = `${SYSTEM}\n\n---\n\n${userMessage(request)}`;
      let seen = 0;
      let received = "";
      const take = (all: string) => {
        // Until the answer starts, the page passes a placeholder such as "Thinking..." instead.
        if (all.length <= seen || !all.includes("{")) return;
        const events = reader.push(all.slice(seen));
        seen = all.length;
        received = all;
        events.forEach(onEvent);
      };
      try {
        const reply = await sample(prompt, {
          onText: ({ text }) => take(text),
          cache: false,
        });
        take(reply.text);
        onEvent({ type: "usage", usage: estimateUsage(prompt, received) });
        return reply.truncated || reader.unfinished;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (received) onEvent({ type: "usage", usage: estimateUsage(prompt, received) });
        if (code === "not_granted") throw new Error("This page needs your permission to ask Claude.");
        if (code === "rate_limited") throw new Error("Claude is busy. Wait a moment and try again.");
        throw new Error("Claude could not answer that. Try again.");
      }
    },
  };
}
