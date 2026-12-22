// Hold to talk. In VR the microphone is opened once, on the button that enters the world, and stays
// open: pinching inside an immersive page may not count as permission to start it.
import type { Dictation } from "./claude.ts";

export interface Voice {
  /** Keep the microphone open across phrases. Call from a click. */
  open(): void;
  close(): void;
  begin(): void;
  /** Resolves to what was said since begin(). */
  end(): Promise<string>;
  onText: (text: string) => void;
  onProblem: (problem: string) => void;
}

interface Recognition extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
}

const SETTLE_MS = 900; // how long to wait for late words after release
const LONGEST_WAIT_MS = 3000;

export function browserVoice(log: (line: string) => void): Voice | null {
  const w = window as unknown as Record<string, (new () => Recognition) | undefined>;
  const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  if (!Ctor) return null;

  const r = new Ctor();
  r.continuous = true;
  r.interimResults = true;
  r.lang = navigator.language || "en-US";

  let running = false;
  let keepOpen = false;
  let talking = false;
  let fatal = false;
  let quickEnds = 0;
  let startedAt = 0;
  let results: { text: string; final: boolean }[] = [];
  let firstResult = 0; // results before this belong to an earlier phrase
  let ignorePrefix = ""; // words already heard when this phrase began
  let carried = ""; // words from before the recognizer restarted mid-phrase
  let changedAt = 0;

  const start = () => {
    if (running) return;
    try {
      r.start();
      running = true;
    } catch (error) {
      voice.onProblem(`could not start listening (${(error as Error).name})`);
    }
  };
  const heard = () => {
    let text = results.slice(firstResult).map((x) => x.text.trim()).join(" ");
    if (ignorePrefix && text.toLowerCase().startsWith(ignorePrefix.toLowerCase())) text = text.slice(ignorePrefix.length);
    return `${carried} ${text}`.replace(/\s+/g, " ").trim();
  };

  r.onstart = () => {
    startedAt = performance.now();
    log("microphone listening");
  };
  r.onresult = (e) => {
    results = Array.from(e.results, (x) => ({ text: x[0]?.transcript ?? "", final: x.isFinal }));
    changedAt = performance.now();
    if (talking) voice.onText(heard());
  };
  r.onerror = (e) => {
    log(`microphone: ${e.error}`);
    if (e.error === "no-speech" || e.error === "aborted") return;
    if (e.error === "not-allowed" || e.error === "service-not-allowed" || e.error === "audio-capture") fatal = true;
    voice.onProblem(fatal ? "the microphone is blocked" : `listening stopped (${e.error})`);
  };
  r.onend = () => {
    running = false;
    if (talking) carried = heard();
    results = [];
    firstResult = 0;
    ignorePrefix = "";
    quickEnds = performance.now() - startedAt < 1000 ? quickEnds + 1 : 0;
    // Recognizers stop by themselves after a silence. Give up if one keeps closing at once.
    if (!fatal && (keepOpen || talking) && quickEnds < 5) setTimeout(start, 150);
  };

  const voice: Voice = {
    onText: () => {},
    onProblem: () => {},
    open() {
      keepOpen = true;
      fatal = false;
      quickEnds = 0;
      start();
    },
    close() {
      keepOpen = false;
      if (running) r.stop();
    },
    begin() {
      const last = results.at(-1);
      const midSentence = last !== undefined && !last.final;
      firstResult = midSentence ? results.length - 1 : results.length;
      ignorePrefix = midSentence ? last.text.trim() : "";
      carried = "";
      talking = true;
      fatal = false;
      quickEnds = 0;
      start();
    },
    async end() {
      const released = performance.now();
      changedAt = released;
      if (!keepOpen && running) r.stop();
      for (;;) {
        await new Promise((ok) => setTimeout(ok, 50));
        const now = performance.now();
        const settled = results.length > firstResult && results.slice(firstResult).every((x) => x.final);
        if ((!keepOpen && !running) || (settled && now - released > 250)) break;
        if (now - changedAt > SETTLE_MS || now - released > LONGEST_WAIT_MS) break;
      }
      const text = heard();
      talking = false;
      return text;
    },
  };
  return voice;
}

/** Voice inside a claude.ai page, where the browser's own recognizer is blocked. */
export function previewVoice(d: Dictation): Voice {
  let settled = "";
  let guess = "";
  let starting: Promise<void> = Promise.resolve();
  const heard = () => `${settled} ${guess}`.replace(/\s+/g, " ").trim();
  d.onPartial(({ text }) => {
    guess = text;
    voice.onText(heard());
  });
  d.onFinal(({ text }) => {
    settled += ` ${text}`;
    guess = "";
    voice.onText(heard());
  });
  const voice: Voice = {
    onText: () => {},
    onProblem: () => {},
    open() {},
    close() {},
    begin() {
      settled = guess = "";
      starting = d.start().catch((e: { code?: string }) => {
        voice.onProblem(e.code === "not_granted" ? "the microphone is blocked" : "the microphone did not start");
      });
    },
    async end() {
      await starting;
      await d.stop().catch(() => {});
      return heard();
    },
  };
  return voice;
}
