// Client for any model that speaks the OpenAI "chat completions" format: local runtimes (Ollama, LM Studio) and
// hosted services with free tiers (OpenRouter, Groq). It takes and returns the same shapes as the Claude client
// (claude.ts), so the panel drives either without caring which is in use.

import { ApiError } from "./claude.ts";
import type { Block, Message, StreamHandlers, Tool } from "./claude.ts";

export interface OpenAiConfig {
  baseUrl: string; // e.g. http://localhost:11434/v1
  model: string;
  key?: string; // not needed for a model on this computer
}

function headers(cfg: OpenAiConfig): HeadersInit {
  return { "content-type": "application/json", ...(cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}) };
}

const join = (base: string, path: string) => base.replace(/\/+$/, "") + path;

/** The models the service offers (also a cheap check that it can be reached). */
export async function listModels(cfg: Pick<OpenAiConfig, "baseUrl" | "key">, signal?: AbortSignal): Promise<string[]> {
  const res = await fetch(join(cfg.baseUrl, "/models"), { headers: headers({ ...cfg, model: "" }), signal });
  if (!res.ok) throw new ApiError(res.status === 401 ? "That key wasn't accepted." : `The model service answered with an error (${res.status}).`, res.status);
  const j = await res.json().catch(() => ({}));
  const list: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : [];
  return list.map((m) => String(m?.id ?? m?.name ?? "")).filter(Boolean);
}

/** Our conversation (Claude's block format) as OpenAI chat messages. */
export function toOpenAiMessages(system: string, messages: Message[]): any[] {
  const out: any[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (typeof m.content === "string") { out.push({ role: m.role, content: m.content }); continue; }
    if (m.role === "assistant") {
      const text = m.content.filter((b) => b.type === "text").map((b: any) => b.text).join("");
      const calls = m.content.filter((b) => b.type === "tool_use").map((b: any) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
      out.push({ role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // A user turn: tool results first (each its own message, in order), then any text
    for (const b of m.content) if (b.type === "tool_result") out.push({ role: "tool", tool_call_id: b.tool_use_id, content: (b.is_error ? "ERROR: " : "") + b.content });
    const text = m.content.filter((b) => b.type === "text").map((b: any) => b.text).join("\n\n");
    if (text) out.push({ role: "user", content: text });
  }
  return out;
}

/**
 * Tool calls a model wrote out as text instead of using the tool-call channel (small models often do):
 * {"name": "...", "arguments": {...}} objects, bare or inside ``` fences or <tool_call> tags.
 */
/** JSON as small models write it: with // comments, trailing commas, or single quotes. Throws if still unreadable. */
function looseJson(t: string): any {
  try { return JSON.parse(t); } catch { /* try harder */ }
  const cleaned = t.replace(/^\s*\/\/.*$/gm, "").replace(/([^:"])\/\/[^\n"]*$/gm, "$1").replace(/,(\s*[}\]])/g, "$1");
  try { return JSON.parse(cleaned); } catch { /* try harder */ }
  return JSON.parse(cleaned.replace(/'/g, '"').replace(/\bTrue\b/g, "true").replace(/\bFalse\b/g, "false").replace(/\bNone\b/g, "null"));
}

/** Close whatever brackets a cut-off piece of JSON left open (dropping a half-written last item). */
function closeJson(t: string): string {
  const stack: string[] = [];
  let inStr = false, esc = false, lastSafe = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{" || c === "[") stack.push(c === "{" ? "}" : "]");
    else if (c === "}" || c === "]") { stack.pop(); lastSafe = i + 1; }
  }
  if (!stack.length) return t;
  // Cut back to the end of the last complete item, then close what is still open there
  const head = t.slice(0, lastSafe).replace(/,\s*$/, "");
  const open: string[] = [];
  inStr = false; esc = false;
  for (const c of head) {
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{" || c === "[") open.push(c === "{" ? "}" : "]");
    else if (c === "}" || c === "]") open.pop();
  }
  return head + open.reverse().join("");
}

export function callsFromText(text: string, names: Set<string>): { name: string; input: any }[] {
  const found: { name: string; input: any }[] = [];
  // Walk the text for balanced {...} spans and try each as JSON
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "{") continue;
    // The tool's name written just before the braces, as in `build_part {...}` or `build_part({...})`
    const before = /([A-Za-z_]+)\s*[:(]?\s*$/.exec(text.slice(Math.max(0, i - 40), i))?.[1];
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let j = i; j < text.length; j++) {
      const c = text[j];
      if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) { end = j; break; }
    }
    // Cut off before its closing brackets (the model ran out of room): close it and use what is complete
    let span = end >= 0 ? text.slice(i, end + 1) : closeJson(text.slice(i));
    if (end < 0) end = text.length - 1;
    try {
      const o = looseJson(span);
      if (before && names.has(before) && !(typeof o?.name === "string" && names.has(o.name))) { found.push({ name: before, input: o }); i = end; continue; }
      const name = o?.name ?? o?.tool ?? o?.function?.name;
      let args = o?.arguments ?? o?.parameters ?? o?.input ?? o?.function?.arguments ?? {};
      if (typeof args === "string") { try { args = JSON.parse(args); } catch { args = {}; } }
      if (typeof name === "string" && names.has(name)) { found.push({ name, input: args && typeof args === "object" ? args : {} }); i = end; }
    } catch { /* not JSON: keep looking inside it */ }
  }
  return found;
}

let callSeq = 0;

/** One assistant turn. Same contract as claude.ts streamTurn. */
export async function streamTurnOpenAi(
  cfg: OpenAiConfig, system: string, tools: Tool[], messages: Message[], h: StreamHandlers, signal: AbortSignal,
): Promise<{ content: Block[]; results: Block[]; stop: string }> {
  const res = await fetch(join(cfg.baseUrl, "/chat/completions"), {
    method: "POST",
    headers: headers(cfg),
    body: JSON.stringify({
      model: cfg.model,
      stream: true,
      temperature: 0.2,
      messages: toOpenAiMessages(system, messages),
      tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } })),
    }),
    signal,
  }).catch((e) => {
    if (signal.aborted) throw e;
    throw new ApiError("Couldn't reach the model. If it runs on this computer, check it is started and allows this website (see the setup steps).", 0, "unreachable");
  });
  if (!res.ok || !res.body) {
    let msg = `The model service answered with an error (${res.status}).`;
    try { const j = await res.json(); msg = j?.error?.message ?? (typeof j?.error === "string" ? j.error : msg); } catch { /* not JSON */ }
    if (res.status === 401) msg = "That key wasn't accepted.";
    if (res.status === 429) msg = "The free limit for this model has been reached for now. Wait a while, or pick another model.";
    if (/does not support tools/i.test(msg)) msg = `The model “${cfg.model}” can't use tools, so it can't drive the CAD. Pick a model that supports tool calling.`;
    throw new ApiError(msg, res.status);
  }

  let text = "";
  const calls: { id: string; name: string; args: string }[] = [];
  let finish = "";
  let chars = 0;
  const progress = (phase: "thinking" | "writing" | "tool", tool?: string, names?: string[]) => h.onProgress?.({ phase, tool, names, chars });
  progress("thinking");
  const take = (choice: any) => {
    const d = choice?.delta ?? choice?.message ?? {};
    if (typeof d.content === "string" && d.content) { text += d.content; chars += d.content.length; h.onText(d.content); progress("writing"); }
    for (const tc of d.tool_calls ?? []) {
      const i = typeof tc.index === "number" ? tc.index : calls.length - (tc.id || !calls.length ? 0 : 1);
      const slot = (calls[i] ??= { id: "", name: "", args: "" });
      if (tc.id) slot.id = tc.id;
      if (tc.function?.name) slot.name += tc.function.name;
      const a = tc.function?.arguments;
      if (typeof a === "string") slot.args += a; else if (a && typeof a === "object") slot.args = JSON.stringify(a);
      chars += typeof a === "string" ? a.length : 0;
      progress("tool", slot.name, [...slot.args.matchAll(/"name"\s*:\s*"([^"]{1,60})"/g)].map((m) => m[1]));
    }
    if (choice?.finish_reason) finish = choice.finish_reason;
  };

  if ((res.headers.get("content-type") ?? "").includes("application/json")) {
    // Not streamed after all: one whole answer
    const j = await res.json();
    take(j?.choices?.[0]);
  } else {
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    const STALL_MS = 240_000; // a model on a laptop can take a while to start answering
    for (;;) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stalled = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new ApiError("The model stopped responding. Try again, or ask for a smaller step.", 0, "stalled")), STALL_MS); });
      const { value, done } = await Promise.race([reader.read(), stalled])
        .catch((e) => { reader.cancel().catch(() => {}); throw e; })
        .finally(() => clearTimeout(timer));
      if (done) break;
      buf += value;
      let cut: number;
      while ((cut = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, cut).trim();
        buf = buf.slice(cut + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let ev: any;
        try { ev = JSON.parse(data); } catch { continue; }
        if (ev?.error) throw new ApiError(ev.error?.message ?? "The model reported an error.", 0);
        take(ev?.choices?.[0]);
      }
    }
  }

  return finishTurn(text, calls, tools, h, finish);
}

/**
 * Turn what a model said into our turn result: run its tool calls in order (taking them from the text if it
 * wrote them out instead of using the tool-call channel). Shared with the in-browser model.
 */
export async function finishTurn(
  text: string, calls: { id: string; name: string; args: string }[], tools: Tool[], h: StreamHandlers, finish: string,
): Promise<{ content: Block[]; results: Block[]; stop: string }> {
  const names = new Set(tools.map((t) => t.name));
  let parsed: { id: string; name: string; input: any; bad: boolean }[] = calls.filter((c) => c?.name).map((c) => {
    let input: any = {}, bad = false;
    try { input = c.args ? JSON.parse(c.args) : {}; } catch { bad = true; }
    return { id: c.id || `call_${++callSeq}`, name: c.name, input, bad };
  });
  // No proper tool calls: did it write them out as text?
  if (!parsed.length && text) parsed = callsFromText(text, names).map((c) => ({ id: `call_${++callSeq}`, name: c.name, input: c.input, bad: false }));

  const content: Block[] = [];
  if (text) content.push({ type: "text", text });
  const results: Block[] = [];
  for (const c of parsed) {
    content.push({ type: "tool_use", id: c.id, name: c.name, input: c.input });
    const r = c.bad
      ? { content: "The tool input was not valid JSON (it may have been cut off). Send it again, smaller.", is_error: true }
      : !names.has(c.name) ? { content: `There is no tool called "${c.name}". The tools are: ${[...names].join(", ")}.`, is_error: true }
      : await h.onTool({ id: c.id, name: c.name, input: c.input }).catch((e) => ({ content: String(e?.message ?? e), is_error: true }));
    results.push({ type: "tool_result", tool_use_id: c.id, content: r.content, ...(r.is_error ? { is_error: true } : {}) });
  }
  return { content, results, stop: parsed.length ? "tool_use" : finish === "length" ? "max_tokens" : "end_turn" };
}
