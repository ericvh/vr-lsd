// What each request used, and roughly what it cost.

export interface Usage {
  /** Tokens Claude read: the instructions, the whole world and the request. Includes cached ones. */
  read: number;
  /** Of those, the ones read from the cache at a much lower price. */
  cached: number;
  /** Tokens Claude wrote, including its thinking. */
  wrote: number;
  /** Dollars at list price, or null when no price applies or the model's price is not known. */
  cost: number | null;
  /** True when these are guesses from the length of the text, not counts from Claude. */
  estimated: boolean;
}

/** One model's share of a request, in the names the Claude API uses. */
export interface Attempt {
  model?: string | null;
  input_tokens: number;
  cache_creation_input_tokens: number | null;
  cache_read_input_tokens: number | null;
  output_tokens: number;
}

// Dollars per million tokens: input, five-minute cache write, cache read, output.
// From https://platform.claude.com/docs/en/about-claude/pricing on 2026-12-22.
const PRICES: Record<string, [number, number, number, number]> = {
  "claude-fable-5-2": [8, 10, 0.2, 40],
  "claude-fable-5-1": [10, 12.5, 0.25, 50],
  "claude-fable-5": [10, 12.5, 1, 50],
  "claude-opus-5-6": [4, 5, 0.2, 20],
  "claude-opus-5-5": [4, 5, 0.2, 20],
  "claude-opus-5": [5, 6.25, 0.5, 25],
  "claude-opus-4-8": [5, 6.25, 0.5, 25],
  "claude-sonnet-5-6": [2, 2.5, 0.1, 10],
  "claude-sonnet-5-5": [2, 2.5, 0.1, 10],
  "claude-sonnet-5": [2, 2.5, 0.2, 10],
  "claude-haiku-5-5": [0.1, 0.125, 0.01, 0.5],
};
const HAIKU_LONG: [number, number, number, number] = [0.5, 0.625, 0.05, 2.5]; // prompts over 100,000 tokens

/** Adds up a request. There is more than one attempt when another model took over from the first. */
export function countUsage(attempts: Attempt[], defaultModel: string): Usage {
  const total: Usage = { read: 0, cached: 0, wrote: 0, cost: 0, estimated: false };
  for (const a of attempts) {
    const written = a.cache_creation_input_tokens ?? 0;
    const cached = a.cache_read_input_tokens ?? 0;
    const read = a.input_tokens + written + cached;
    total.read += read;
    total.cached += cached;
    total.wrote += a.output_tokens;
    const model = (a.model ?? defaultModel).replace(/-\d{8}$/, "");
    const price = model === "claude-haiku-5-5" && read > 100_000 ? HAIKU_LONG : PRICES[model];
    if (!price || total.cost === null) total.cost = null;
    else total.cost += (a.input_tokens * price[0] + written * price[1] + cached * price[2] + a.output_tokens * price[3]) / 1e6;
  }
  return total;
}

/** The claude.ai page reports no counts, so guess from the text. Thinking is not visible, so it is left out. */
export function estimateUsage(sent: string, received: string): Usage {
  const tokens = (text: string) => Math.ceil(text.length / 3); // a rough figure for a mix of English and JSON
  return { read: tokens(sent), cached: 0, wrote: tokens(received), cost: null, estimated: true };
}

export function addUsage(list: Usage[]): Usage {
  const sum = (key: "read" | "cached" | "wrote") => list.reduce((n, u) => n + u[key], 0);
  return {
    read: sum("read"),
    cached: sum("cached"),
    wrote: sum("wrote"),
    cost: list.reduce<number | null>((n, u) => (n === null || u.cost === null ? null : n + u.cost), 0),
    estimated: list.some((u) => u.estimated),
  };
}

export function dollars(cost: number): string {
  if (cost > 0 && cost < 0.001) return "under $0.001";
  return `$${cost.toFixed(cost < 1 ? 3 : 2)}`;
}

/** "4,400 tokens, about $0.044", or "roughly 4,400 tokens" for a guess. */
export function describeUsage(u: Usage): string {
  const all = u.read + u.wrote;
  if (u.estimated) return `roughly ${(Math.round(all / 100) * 100 || all).toLocaleString("en-US")} tokens`;
  return `${all.toLocaleString("en-US")} tokens${u.cost === null ? "" : `, about ${dollars(u.cost)}`}`;
}
