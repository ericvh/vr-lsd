import { createHash } from "node:crypto";
import { defineConfig, type Plugin } from "vite";

const hash = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

/** Puts the script and styles into the page itself, because the preview and shared copies are each one document. */
const oneDocument = (name: string, locked: boolean): Plugin => ({
  name: "one-document",
  enforce: "post",
  generateBundle(_, bundle) {
    const page = bundle[name];
    const script = bundle["app.js"];
    const styles = Object.values(bundle).find((file) => file.fileName.endsWith(".css"));
    if (page?.type !== "asset" || script?.type !== "chunk" || styles?.type !== "asset") throw new Error("Unexpected files");
    const css = `\n${styles.source}`;
    const code = `\n${script.code.replaceAll("</script", "<\\/script")}`;
    let html = String(page.source)
      .replace(/\s*<script type="module"[^>]*><\/script>/, "")
      .replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${css}</style>`)
      .replace("</body>", () => `<script type="module">${code}</script>\n</body>`);
    if (locked) {
      // The browser itself then refuses every request and any script but this one.
      const policy = `default-src 'none'; script-src ${hash(code)}; style-src ${hash(css)}; img-src data:; base-uri 'none'; form-action 'none'`;
      const open = html;
      html = html.replace(/<!-- The build puts the policy here.*?-->/, () => `<meta http-equiv="Content-Security-Policy" content="${policy}">`);
      if (html === open) throw new Error("The viewer page has no place for its policy");
    }
    page.source = html;
    delete bundle["app.js"];
    delete bundle[styles.fileName];
  },
});

/** The page can hold API keys, so only its own scripts may run in it. It may still call any AI server. */
const onlyOwnScripts: Plugin = {
  name: "only-own-scripts",
  apply: "build",
  transformIndexHtml: (html, { filename }) =>
    filename.endsWith("index.html")
      ? html.replace(
          '<meta charset="utf-8">',
          `$&\n<meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https: http:; object-src 'none'; base-uri 'none'">`,
        )
      : html,
};

// "vite build" makes the site the server hosts.
// "vite build --mode artifact" makes the claude.ai preview, which loads three.js from a CDN.
// "vite build --mode viewer" adds viewer.html to either one: the empty shared copy, with everything inside it.
export default defineConfig(({ mode }) => {
  const preview = mode === "artifact";
  const viewer = mode === "viewer";
  return {
    root: "web",
    base: "./",
    plugins: preview ? [oneDocument("index.html", false)] : viewer ? [oneDocument("viewer.html", true)] : [onlyOwnScripts],
    // Shared copies need the built viewer, so in development it comes from the server's last build.
    server: { proxy: { "/api": "http://localhost:8787", "/viewer.html": "http://localhost:8787" } },
    build: {
      outDir: preview ? "../dist-preview" : "../dist",
      emptyOutDir: !viewer,
      target: "es2022",
      minify: !preview,
      modulePreload: { polyfill: false },
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        ...(viewer ? { input: "web/viewer.html" } : {}),
        external: preview ? ["three"] : [],
        output:
          preview || viewer
            ? {
                ...(preview ? { paths: { three: "https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js" } } : {}),
                entryFileNames: "app.js",
                assetFileNames: "[name][extname]",
              }
            : {},
      },
    },
  };
});
