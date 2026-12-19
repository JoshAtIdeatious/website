// Which model drives "Design with AI": Claude (the user's own API key), or another model that speaks the OpenAI
// chat format. That covers models running on the user's own computer (free, private) and hosted free tiers.
// Like the Claude key, these settings live only in this browser.

import type { OpenAiConfig } from "./openai.ts";
import { getKey } from "./key.ts";

export interface Preset {
  id: string;
  label: string;
  baseUrl: string;
  local: boolean; // runs on this computer: no key, nothing leaves the machine
  needsKey: boolean;
  model: string; // a sensible starting suggestion
  help: string;
  keyUrl?: string;
}

export const PRESETS: Preset[] = [
  { id: "ollama", label: "Ollama (on this computer)", baseUrl: "http://localhost:11434/v1", local: true, needsKey: false, model: "qwen2.5-coder:14b",
    help: "Install Ollama, download a model that supports tools, and let this website talk to it by starting it with OLLAMA_ORIGINS set to this site's address." },
  { id: "lmstudio", label: "LM Studio (on this computer)", baseUrl: "http://localhost:1234/v1", local: true, needsKey: false, model: "",
    help: "In LM Studio load a model, start the local server, and turn on CORS in the server settings." },
  { id: "openrouter", label: "OpenRouter (free models, needs a free key)", baseUrl: "https://openrouter.ai/api/v1", local: false, needsKey: true, model: "",
    help: "Sign up, create a key, and pick a model whose name ends in “:free”. Free models have daily limits.", keyUrl: "https://openrouter.ai/keys" },
  { id: "groq", label: "Groq (free tier, needs a free key)", baseUrl: "https://api.groq.com/openai/v1", local: false, needsKey: true, model: "",
    help: "Sign up and create a key. The free tier has rate limits.", keyUrl: "https://console.groq.com/keys" },
];

export interface OtherModel extends OpenAiConfig { preset: string }

const OTHER = "makinstuff:other-model";
const CHOICE = "makinstuff:ai-choice"; // "claude" | "other" | "browser"
const BROWSER = "makinstuff:browser-model";

/** Use the model that runs inside the browser (see browser-model.ts). */
export function chooseBrowser(id: string) {
  try { localStorage.setItem(BROWSER, id); localStorage.setItem(CHOICE, "browser"); } catch { /* ignore */ }
}

export function forgetBrowser() {
  try { localStorage.removeItem(BROWSER); if (localStorage.getItem(CHOICE) === "browser") localStorage.removeItem(CHOICE); } catch { /* ignore */ }
}

export function getOther(): OtherModel | null {
  try {
    const raw = sessionStorage.getItem(OTHER) ?? localStorage.getItem(OTHER);
    const o = raw ? JSON.parse(raw) : null;
    return o && typeof o.baseUrl === "string" && typeof o.model === "string" && o.model ? o : null;
  } catch { return null; }
}

export function setOther(o: OtherModel, remember: boolean) {
  forgetOther();
  try {
    // A local model has no secret, so it is always remembered; a hosted key follows the "Remember" tick
    (remember || !o.key ? localStorage : sessionStorage).setItem(OTHER, JSON.stringify(o));
    localStorage.setItem(CHOICE, "other");
  } catch { /* storage blocked */ }
}

export function forgetOther() {
  for (const st of [localStorage, sessionStorage]) { try { st.removeItem(OTHER); } catch { /* ignore */ } }
  try { localStorage.removeItem(CHOICE); } catch { /* ignore */ }
}

export function chooseClaude() {
  try { localStorage.setItem(CHOICE, "claude"); } catch { /* ignore */ }
}

export type Active = { kind: "claude"; key: string } | { kind: "other"; cfg: OtherModel } | { kind: "browser"; model: string };

/** The model to use now: the one last connected, if it is still set up. */
export function active(): Active | null {
  let choice: string | null = null;
  try { choice = localStorage.getItem(CHOICE); } catch { /* ignore */ }
  const key = getKey(), other = getOther();
  let browser: string | null = null;
  try { browser = localStorage.getItem(BROWSER); } catch { /* ignore */ }
  if (choice === "browser" && browser) return { kind: "browser", model: browser };
  if (choice === "other" && other) return { kind: "other", cfg: other };
  if (key) return { kind: "claude", key };
  if (other) return { kind: "other", cfg: other };
  if (browser) return { kind: "browser", model: browser };
  return null;
}
