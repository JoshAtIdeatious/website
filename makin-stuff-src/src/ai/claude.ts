// Minimal streaming client for the Claude Messages API, called straight from the browser with the user's own key.
// Tool calls are handed back the moment each one finishes streaming, so the design builds up live.

export const MODEL = "claude-opus-5-5";
const API = "https://api.anthropic.com/v1";

export type Block =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: any }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };

export interface Message { role: "user" | "assistant"; content: Block[] | string }

export interface Tool { name: string; description: string; input_schema: object }

export class ApiError extends Error {
  status: number;
  kind: string;
  constructor(message: string, status: number, kind = "") { super(message); this.status = status; this.kind = kind; }
}

let workspaceId: string | null = null;
/** Workspace to bill requests to, for organisations whose keys aren't tied to one. */
export function setWorkspace(id: string | null) {
  workspaceId = id?.trim() || null;
}

function headers(key: string): HeadersInit {
  return {
    ...(workspaceId ? { "anthropic-workspace-id": workspaceId } : {}),
    "content-type": "application/json",
    "x-api-key": key,
    "anthropic-version": "2023-06-01",
    // Required for calls made from a web page. The key is the user's own and stays in their browser.
    "anthropic-dangerous-direct-browser-access": "true",
  };
}

async function failure(res: Response): Promise<ApiError> {
  let msg = `Request failed (${res.status})`, kind = "";
  try {
    const j = await res.json();
    kind = j?.error?.type ?? "";
    msg = j?.error?.message ?? msg;
  } catch { /* not JSON */ }
  if (res.status === 401) msg = "That API key wasn't accepted. Check it was copied in full, or create a new one.";
  if (/workspace/i.test(msg) && res.status !== 401) kind = "workspace_required";
  if (res.status === 429) msg = "Rate limited by the API. Wait a moment and try again.";
  if (res.status === 529 || kind === "overloaded_error") msg = "Claude is busy right now. Try again in a moment.";
  return new ApiError(msg, res.status, kind);
}

/** Cheap check that a key works (lists models; costs nothing). */
export async function checkKey(key: string, signal?: AbortSignal): Promise<void> {
  const res = await fetch(`${API}/models?limit=1`, { headers: headers(key), signal });
  if (!res.ok) throw await failure(res);
}

/** What Claude is doing right now, for the live progress line. */
export interface Progress {
  phase: "connecting" | "thinking" | "writing" | "tool";
  tool?: string;       // tool being written
  names?: string[];    // part names seen so far in the tool call being written
  chars: number;       // characters received this turn (shows it's alive)
}

export interface StreamHandlers {
  onText: (delta: string) => void;
  onProgress?: (p: Progress) => void;
  /** Called as soon as a tool call has fully arrived. Its result goes back to Claude on the next turn. */
  onTool: (call: { id: string; name: string; input: any }) => Promise<{ content: string; is_error?: boolean }>;
}

/** One assistant turn, streamed. Returns the assistant content, the tool results and why it stopped. */
export async function streamTurn(
  key: string, system: string, tools: Tool[], messages: Message[], h: StreamHandlers, signal: AbortSignal,
): Promise<{ content: Block[]; results: Block[]; stop: string }> {
  // Cache the long, unchanging system prompt and tool list, and the conversation so far.
  const cachedTools = tools.map((t, i) => (i === tools.length - 1 ? { ...t, cache_control: { type: "ephemeral" } } : t));
  const msgs = messages.map((m, i) => {
    if (i !== messages.length - 1 || typeof m.content === "string") return m;
    const c = m.content.slice();
    c[c.length - 1] = { ...c[c.length - 1], cache_control: { type: "ephemeral" } } as any;
    return { ...m, content: c };
  });
  const res = await fetch(`${API}/messages`, {
    method: "POST",
    headers: headers(key),
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 32000,
      stream: true,
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      tools: cachedTools,
      messages: msgs,
    }),
    signal,
  });
  if (!res.ok || !res.body) throw await failure(res);

  const content: Block[] = [];
  const partial = new Map<number, string>(); // tool input JSON, as it streams
  const pending: Promise<void>[] = [];
  const results: Block[] = [];
  let stop = "end_turn";

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  let chars = 0;
  const progress = (p: Omit<Progress, "chars">) => h.onProgress?.({ ...p, chars });
  progress({ phase: "thinking" });
  const handle = (ev: any) => {
    switch (ev.type) {
      case "content_block_start": {
        const b = ev.content_block;
        if (b.type === "text") content[ev.index] = { type: "text", text: "" };
        else if (b.type === "tool_use") {
          content[ev.index] = { type: "tool_use", id: b.id, name: b.name, input: {} };
          partial.set(ev.index, "");
          progress({ phase: "tool", tool: b.name });
        }
        else content[ev.index] = b; // e.g. thinking blocks: kept as-is for the next turn
        break;
      }
      case "content_block_delta": {
        const b = content[ev.index] as any;
        if (ev.delta.type === "text_delta") { b.text += ev.delta.text; chars += ev.delta.text.length; h.onText(ev.delta.text); progress({ phase: "writing" }); }
        else if (ev.delta.type === "input_json_delta") {
          const js = (partial.get(ev.index) ?? "") + ev.delta.partial_json;
          partial.set(ev.index, js);
          chars += ev.delta.partial_json.length;
          const names = [...js.matchAll(/"name"\s*:\s*"([^"]{1,60})"/g)].map((m) => m[1]);
          progress({ phase: "tool", tool: b.name, names });
        }
        else if (ev.delta.type === "thinking_delta") { b.thinking = (b.thinking ?? "") + ev.delta.thinking; chars += ev.delta.thinking.length; progress({ phase: "thinking" }); }
        else if (ev.delta.type === "signature_delta") b.signature = ev.delta.signature;
        break;
      }
      case "content_block_stop": {
        const b = content[ev.index];
        if (b?.type === "tool_use") {
          const raw = partial.get(ev.index) ?? "";
          let input: any = {};
          let bad = false;
          try { input = raw ? JSON.parse(raw) : {}; } catch { bad = true; }
          b.input = input;
          // Tool calls run in order, each as soon as it arrives.
          const prev = pending[pending.length - 1] ?? Promise.resolve();
          const slot = results.length;
          results.push({ type: "tool_result", tool_use_id: b.id, content: "" });
          pending.push(prev.then(async () => {
            const r = bad
              ? { content: "The tool input was not valid JSON (it may have been cut off). Send smaller steps.", is_error: true }
              : await h.onTool({ id: b.id, name: b.name, input }).catch((e) => ({ content: String(e?.message ?? e), is_error: true }));
            results[slot] = { type: "tool_result", tool_use_id: b.id, content: r.content, ...(r.is_error ? { is_error: true } : {}) };
          }));
        }
        break;
      }
      case "message_delta":
        if (ev.delta?.stop_reason) stop = ev.delta.stop_reason;
        break;
      case "error":
        throw new ApiError(ev.error?.message ?? "Stream error", 0, ev.error?.type);
    }
  };
  const STALL_MS = 150_000;
  for (;;) {
    // If the connection goes quiet for too long, stop waiting rather than spin forever.
    let timer = 0;
    const stalled = new Promise<never>((_, rej) => { timer = window.setTimeout(() => rej(new ApiError("Claude stopped responding (no data for over 2 minutes). Try again, or ask for a smaller step.", 0, "stalled")), STALL_MS); });
    const { value, done } = await Promise.race([reader.read(), stalled])
      .catch((e) => { reader.cancel().catch(() => {}); throw e; })
      .finally(() => clearTimeout(timer));
    if (done) break;
    buf += value;
    let cut: number;
    while ((cut = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, cut);
      buf = buf.slice(cut + 2);
      for (const line of chunk.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data) handle(JSON.parse(data));
      }
    }
  }
  await Promise.all(pending);
  return { content: content.filter(Boolean), results, stop };
}
