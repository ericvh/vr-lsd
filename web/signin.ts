// Signs in to OpenRouter, the one service here that gives a web page a key of its own without anyone copying it.
// The page sends the person there, and they come back with a code that only this tab can trade for the key.
// https://openrouter.ai/docs/guides/overview/auth/oauth
const PENDING = "world-signin";

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

/** Leaves this page. Throws with a readable message if it can't. */
export async function startSignIn(keep: boolean) {
  if (!globalThis.crypto?.subtle) throw new Error("Signing in needs a secure (https) page. Use a key here instead.");
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  try {
    sessionStorage.setItem(PENDING, JSON.stringify({ verifier, keep }));
  } catch {
    throw new Error("This browser is not letting the page store anything, so signing in can't work. Use a key instead.");
  }
  const to = new URL("https://openrouter.ai/auth");
  to.search = new URLSearchParams({
    callback_url: location.origin + location.pathname,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  location.assign(to);
}

/** Picks up a sign-in that left from this tab, or returns null when there is none. */
export function returningSignIn(): { keep: boolean; key(): Promise<string> } | null {
  let pending: { verifier: string; keep: boolean } | null = null;
  try {
    pending = JSON.parse(sessionStorage.getItem(PENDING) ?? "null");
    sessionStorage.removeItem(PENDING);
  } catch {
    // The same as having none.
  }
  if (!pending) return null;
  const { verifier, keep } = pending;
  const code = new URLSearchParams(location.search).get("code");
  // The code works once, so it should not stay in the address or the history.
  if (code) history.replaceState(null, "", location.pathname + location.hash);
  return {
    keep,
    async key() {
      if (!code) throw new Error("The sign-in was not finished. You can try again.");
      const response = await fetch("https://openrouter.ai/api/v1/auth/keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: "S256" }),
      }).catch(() => null);
      if (!response) throw new Error("OpenRouter could not be reached to finish signing in.");
      const body = (await response.json().catch(() => null)) as { key?: unknown } | null;
      if (!response.ok || typeof body?.key !== "string") throw new Error(`OpenRouter did not accept the sign-in (${response.status}). Try again.`);
      return body.key;
    },
  };
}
