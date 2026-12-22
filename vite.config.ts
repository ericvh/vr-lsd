import { defineConfig, type Plugin } from "vite";

/** Puts the script and styles into the page itself, because the preview is published as one document. */
const oneDocument: Plugin = {
  name: "one-document",
  enforce: "post",
  generateBundle(_, bundle) {
    const page = bundle["index.html"];
    const script = bundle["app.js"];
    const styles = bundle["index.css"];
    if (page?.type !== "asset" || script?.type !== "chunk" || styles?.type !== "asset") throw new Error("Unexpected preview files");
    page.source = String(page.source)
      .replace(/\s*<script type="module"[^>]*><\/script>/, "")
      .replace(/<link rel="stylesheet"[^>]*>/, () => `<style>\n${styles.source}</style>`)
      .replace("</body>", () => `<script type="module">\n${script.code.replaceAll("</script", "<\\/script")}</script>\n</body>`);
    delete bundle["app.js"];
    delete bundle["index.css"];
  },
};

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
export default defineConfig(({ mode }) => {
  const preview = mode === "artifact";
  return {
    root: "web",
    base: "./",
    plugins: preview ? [oneDocument] : [onlyOwnScripts],
    server: { proxy: { "/api": "http://localhost:8787" } },
    build: {
      outDir: preview ? "../dist-preview" : "../dist",
      emptyOutDir: true,
      target: "es2022",
      minify: !preview,
      modulePreload: { polyfill: false },
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        external: preview ? ["three"] : [],
        output: preview
          ? {
              paths: { three: "https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js" },
              entryFileNames: "app.js",
              assetFileNames: "[name][extname]",
            }
          : {},
      },
    },
  };
});
