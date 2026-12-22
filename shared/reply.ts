// Reads the AI's reply while it is still arriving, so each change shows as soon as it is complete.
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

  /** True when it has written so many changes that the rest would be ignored. */
  get full() {
    return this.#ops > LIMITS.opsPerRequest;
  }

  /** Feed the next piece of text and get whatever it completed. */
  push(chunk: string): ReplyEvent[] {
    this.#text += chunk;
    const out: ReplyEvent[] = [];
    for (; this.#scanned < this.#text.length; this.#scanned++) {
      const c = this.#text[this.#scanned];
      if (this.#inString && c === "\n") {
        // Strings never hold a bare line break, so this change was broken off. Start again on the new line.
        this.#inString = this.#escaped = false;
        this.#depth = 0;
        out.push({ type: "skipped", reason: "unfinished change" });
      } else if (this.#inString) {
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
    return this.#take(value, true);
  }

  #take(value: unknown, outer: boolean): ReplyEvent[] {
    if (outer && typeof value === "object" && value !== null && !("op" in value)) {
      // Weaker models like to wrap everything, as in {"changes":[...]}.
      const list = Object.values(value).find((v) => Array.isArray(v) && v.some((o) => o && typeof o === "object" && "op" in o));
      if (list) {
        const say = "say" in value ? this.#take({ say: value.say }, false) : [];
        return [...(list as unknown[]).flatMap((v) => this.#take(v, false)), ...say];
      }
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
