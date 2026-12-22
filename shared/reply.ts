// Reads Claude's reply while it is still arriving, so each change shows as soon as it is complete.
// The reply is one JSON object per line: changes first, then {"say": "..."}.
import { LIMITS, OpSchema, type Op } from "./world.ts";

export type ReplyEvent =
  | { type: "op"; op: Op }
  | { type: "say"; text: string }
  | { type: "skipped"; reason: string };

export class ReplyReader {
  #text = "";
  #scanned = 0;
  #start = -1;
  #depth = 0;
  #inString = false;
  #escaped = false;
  #ops = 0;

  /** True when the reply stopped in the middle of a change. */
  get unfinished() {
    return this.#depth > 0;
  }

  /** Feed the next piece of text and get whatever it completed. */
  push(chunk: string): ReplyEvent[] {
    this.#text += chunk;
    const out: ReplyEvent[] = [];
    for (; this.#scanned < this.#text.length; this.#scanned++) {
      const c = this.#text[this.#scanned];
      if (this.#inString) {
        if (this.#escaped) this.#escaped = false;
        else if (c === "\\") this.#escaped = true;
        else if (c === '"') this.#inString = false;
      } else if (this.#depth > 0 && c === '"') {
        this.#inString = true;
      } else if (c === "{") {
        if (this.#depth++ === 0) this.#start = this.#scanned;
      } else if (c === "}" && this.#depth > 0 && --this.#depth === 0) {
        out.push(...this.#read(this.#text.slice(this.#start, this.#scanned + 1)));
      }
    }
    return out;
  }

  #read(json: string): ReplyEvent[] {
    let value: unknown;
    try {
      value = JSON.parse(json);
    } catch {
      return [{ type: "skipped", reason: "unreadable change" }];
    }
    if (typeof value === "object" && value !== null && "say" in value) {
      return typeof value.say === "string" ? [{ type: "say", text: value.say.slice(0, 300) }] : [];
    }
    if (++this.#ops > LIMITS.opsPerRequest) return [{ type: "skipped", reason: "too many changes" }];
    const parsed = OpSchema.safeParse(value);
    if (parsed.success) return [{ type: "op", op: parsed.data }];
    const issue = parsed.error.issues[0];
    return [{ type: "skipped", reason: `${issue?.path.join(".") || "change"}: ${issue?.message}` }];
  }
}
