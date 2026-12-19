import { defineConfig } from "vite";
import type { Plugin } from "vite";

// Content Security Policy for the published app: only this site's own code runs, and the page can only talk to
// itself, to Anthropic's API, to a model on the user's own computer and to the listed free-tier model services.
// This protects an API key kept in the browser from injected scripts.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  // huggingface / githubusercontent: the one-off download of the model that runs in the browser.
  // Anthropic for Claude; a model on this computer (Ollama, LM Studio); and the hosted free-tier services offered in the AI panel
  "connect-src 'self' https://api.anthropic.com http://localhost:* http://127.0.0.1:* https://openrouter.ai https://api.groq.com https://huggingface.co https://*.huggingface.co https://*.hf.co https://raw.githubusercontent.com blob: data:",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

const csp = (): Plugin => ({
  name: "csp",
  apply: "build",
  transformIndexHtml: (html) => html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />\n    <meta name="referrer" content="no-referrer" />`),
});

export default defineConfig({
  base: "./", // relative paths, so the build works from any folder (e.g. ideatious.com/makin-stuff/)
  plugins: [csp()],
  worker: { format: "es" },
  optimizeDeps: { exclude: ["replicad-opencascadejs"] },
  build: { target: "es2022", chunkSizeWarningLimit: 4000 },
  server: { port: 5190 },
});
