// "Design with AI": a chat panel where Claude builds in the open design using the app's own tools, live.
import { h, icon, toast } from "../ui/dom.ts";
import { ApiError, MODEL, checkKey, setWorkspace, streamTurn } from "./claude.ts";
import type { Block, Message } from "./claude.ts";
import { forgetKey, getKey, getWorkspace, isRemembered, looksLikeKey, maskKey, setKey } from "./key.ts";
import { SYSTEM, TOOLS, designSummary, runTool } from "./tools.ts";
import type { ToolHost } from "./tools.ts";
import { PRESETS, active, chooseBrowser, chooseClaude, forgetBrowser, forgetOther, setOther } from "./provider.ts";
import { BROWSER_MODELS, browserModelReady, browserModelSupported, loadBrowserModel, streamTurnBrowser } from "./browser-model.ts";
import type { Active } from "./provider.ts";
import { listModels, streamTurnOpenAi } from "./openai.ts";
import { SYSTEM_SIMPLE, TOOLS_SIMPLE, runSimpleTool } from "./simple.ts";


const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class AiPanel {
  readonly launcher: HTMLButtonElement;
  readonly el: HTMLElement;
  private body = h("div", { class: "ai-body" });
  private foot = h("div", { class: "ai-foot" });
  private messages: Message[] = [];
  private lastSummary = "";
  private running: { abort: AbortController; paused: boolean } | null = null;
  private input!: HTMLTextAreaElement;
  private lastFocus = 0;
  private setupTab: "claude" | "other" = "claude";

  constructor(private host: ToolHost & { busy(on: boolean): void }) {
    // Minimised, this is the "Design with AI" button; while Claude is building it becomes a slim live status bar.
    this.launcher = h("button", { class: "ai-launch", onclick: () => this.open(), title: "Design with AI" },
      h("span", { class: "ai-launch-icon" }, icon("sparkle")), h("span", { class: "ai-spinner" }),
      h("span", { class: "ai-launch-text" }, "Design with AI"), h("span", { class: "ai-launch-time" })) as HTMLButtonElement;
    this.el = h("div", { class: "ai-panel", role: "dialog", "aria-label": "Design with AI" });
    setWorkspace(getWorkspace());
    this.render();
  }

  /** Switch the minimised button between "Design with AI" and a live status line. */
  private setLauncher(status: { text: string; time: string } | null) {
    const b = this.launcher;
    b.classList.toggle("mini", !!status);
    (b.querySelector(".ai-launch-text") as HTMLElement).textContent = status ? status.text : "Design with AI";
    (b.querySelector(".ai-launch-time") as HTMLElement).textContent = status ? status.time : "";
    b.title = status ? "Show what Claude is doing" : "Design with AI";
  }

  open() {
    this.el.classList.add("show");
    this.launcher.classList.add("hidden");
    this.render();
    setTimeout(() => (this.el.querySelector("textarea, input") as HTMLElement | null)?.focus(), 60);
  }

  close() {
    this.el.classList.remove("show");
    this.launcher.classList.remove("hidden");
  }

  // ---------------------------------------------------------------- layout

  private render() {
    const who = active();
    const key = who;
    const head = h("div", { class: "ai-head" },
      h("span", { class: "ai-avatar" }, icon("sparkle")),
      h("div", { class: "ai-title" }, h("strong", {}, "Design with AI"), h("span", { class: "muted small" }, who?.kind === "other" ? who.cfg.model : who?.kind === "browser" ? `Free model in this browser (${BROWSER_MODELS.find((m) => m.id === who.model)?.label ?? "custom"})` : who ? "Claude Opus 5.5" : "Choose a model")),
      h("span", { class: "spacer" }),
      key && this.messages.length ? h("button", { class: "ai-icon-btn", title: "New chat", onclick: () => this.newChat() }, icon("plus")) : null,
      key ? h("button", { class: "ai-icon-btn", title: "Model and key", onclick: (e: MouseEvent) => this.keyMenu(e) }, icon("key")) : null,
      h("button", { class: "ai-icon-btn", title: "Minimise", onclick: () => this.close() }, icon("chevronDown")),
    );
    this.el.replaceChildren(head, this.body, this.foot);
    if (!key) this.renderSetup();
    else this.renderChat();
  }

  private renderSetup() {
    if (this.dl) this.setupTab = "other";
    const tabs = h("div", { class: "segmented ai-tabs" },
      ...([["claude", "Claude"], ["other", "Free model"]] as const).map(([v, label]) =>
        h("button", { type: "button", class: this.setupTab === v ? "active" : "", onclick: () => { this.setupTab = v; this.renderSetup(); } }, label)));
    if (this.setupTab === "other") {
      this.body.replaceChildren(tabs, this.browserSetup(),
        h("details", { class: "ai-more" }, h("summary", {}, "Other free options (these need some setting up)"), this.otherSetup()));
      this.foot.replaceChildren();
      return;
    }
    const input = h("input", { type: "password", class: "ai-key-input", placeholder: "sk-ant-…", autocomplete: "off", spellcheck: false, "aria-label": "Claude API key" }) as HTMLInputElement;
    const remember = h("input", { type: "checkbox", checked: false }) as HTMLInputElement;
    const status = h("div", { class: "ai-key-status" });
    const ws = h("input", { type: "text", class: "ai-key-input", placeholder: "wrkspc_…", autocomplete: "off", spellcheck: false, "aria-label": "Workspace ID" }) as HTMLInputElement;
    const wsField = h("label", { class: "ai-field", hidden: true },
      h("span", {}, "Workspace ID"), ws,
      h("small", { class: "muted" }, "Your organisation needs requests tied to a workspace. Find its ID in the Anthropic Console under Settings → Workspaces, or create the key inside a workspace instead and leave this empty."));
    const bad = (m: string) => { status.textContent = m; status.className = "ai-key-status is-error"; };
    const connect = h("button", { class: "btn primary", type: "submit" }, h("span", {}, "Connect")) as HTMLButtonElement;
    const form = h("form", {
      class: "ai-setup",
      onsubmit: async (e: Event) => {
        e.preventDefault();
        const k = input.value.trim();
        if (!looksLikeKey(k)) { bad("That doesn't look like a Claude API key. They start with “sk-ant-”."); return; }
        const wid = ws.value.trim();
        setWorkspace(wid || null);
        connect.disabled = true;
        status.textContent = "Checking the key…";
        status.className = "ai-key-status";
        try {
          await checkKey(k);
          setKey(k, remember.checked, wid || undefined);
          input.value = "";
          toast("Connected. Your key stays in this browser.", "success");
          this.render();
          setTimeout(() => this.input?.focus(), 50);
        } catch (err) {
          if (err instanceof ApiError && err.kind === "workspace_required") {
            wsField.hidden = false;
            bad(wid ? "That workspace ID wasn't accepted for this key. Check it in the Console." : "This key isn't tied to a workspace. Add your workspace ID above, then Connect again.");
            ws.focus();
          } else bad(err instanceof ApiError ? err.message : "Couldn't reach Anthropic. Check your connection and try again.");
        } finally {
          connect.disabled = false;
        }
      },
    },
      h("p", {}, "Paste your Claude API key and Claude will design things for you, right here in the CAD view. Usage is billed to your own Anthropic account."),
      h("label", { class: "ai-field" }, h("span", {}, "Claude API key"), input),
      wsField,
      h("label", { class: "ai-check" }, remember, h("span", {}, "Remember on this device")),
      status,
      h("div", { class: "ai-actions" },
        h("a", { href: "https://console.anthropic.com/settings/keys", target: "_blank", rel: "noopener noreferrer", class: "ai-link" }, "Get a key"),
        connect),
      h("ul", { class: "ai-secure" },
        h("li", {}, icon("lock"), h("span", {}, "Your key stays in this browser only. It's never saved in your designs or sent to this website.")),
        h("li", {}, icon("lock"), h("span", {}, "It's sent only to Anthropic (api.anthropic.com), over an encrypted connection, when Claude is working.")),
        h("li", {}, icon("lock"), h("span", {}, "It’s forgotten when you close the tab unless you tick “Remember”. Remove it any time from the key menu.")),
        h("li", {}, icon("info"), h("span", {}, "Tip: set a monthly spend limit for the key in the Anthropic Console.")),
      ),
    );
    this.body.replaceChildren(tabs, form);
    this.foot.replaceChildren();
  }

  /** A free-model download in progress. It carries on while the panel is minimised or redrawn. */
  private dl: { id: string; gb: number; share: number; phase: "download" | "start"; error?: string } | null = null;

  private dlText(): string {
    const d = this.dl;
    if (!d) return "";
    const pc = `${Math.round(d.share * 100)}%`;
    return d.phase === "download" ? `Downloading the free model: ${pc} of ${d.gb} GB. You can minimise this and carry on designing.` : `Starting the model: ${pc}`;
  }

  /** Show the download's progress wherever it is visible: in the panel if open, and on the minimised button. */
  private paintDl() {
    const d = this.dl;
    const status = this.el.querySelector<HTMLElement>(".ai-dl-status"), bar = this.el.querySelector<HTMLElement>(".ai-dl-bar"), fill = bar?.firstElementChild as HTMLElement | undefined;
    if (status) { status.textContent = d?.error ?? this.dlText(); status.className = "ai-key-status ai-dl-status" + (d?.error ? " is-error" : ""); }
    if (bar) bar.hidden = !d || !!d.error;
    if (fill && d) fill.style.width = `${Math.round(d.share * 100)}%`;
    this.el.querySelectorAll<HTMLButtonElement>(".ai-choice").forEach((b) => (b.disabled = (!!d && !d.error) || !browserModelSupported()));
    if (!this.running) this.setLauncher(d && !d.error ? { text: d.phase === "download" ? "Downloading the free model" : "Starting the free model", time: `${Math.round(d.share * 100)}%` } : null);
  }

  private async startDownload(m: { id: string; gb: number }) {
    if (this.dl && !this.dl.error) return;
    this.dl = { id: m.id, gb: m.gb, share: 0, phase: "download" };
    this.paintDl();
    try {
      await loadBrowserModel(m.id, (share, text) => {
        if (!this.dl) return;
        this.dl.share = share;
        this.dl.phase = /fetch/i.test(text) ? "download" : "start";
        this.paintDl();
      });
      this.dl = null;
      chooseBrowser(m.id);
      this.setLauncher(null);
      toast("The free model is ready. It runs on this computer: nothing is sent anywhere.", "success", 5000);
      this.render();
      setTimeout(() => this.input?.focus(), 50);
    } catch (err) {
      this.dl = { ...this.dl!, error: err instanceof ApiError ? err.message : "The model couldn't start." };
      this.paintDl();
    }
  }

  /** The no-setup option: a model that downloads once and then runs in this browser. */
  private browserSetup(): HTMLElement {
    const ok = browserModelSupported();
    const buttons = BROWSER_MODELS.map((m) => h("button", { class: "ai-choice", type: "button", disabled: !ok, onclick: () => this.startDownload(m) },
      h("strong", {}, `${m.label} · ${m.gb} GB`), h("span", {}, m.note)));
    const el = h("div", { class: "ai-setup" },
      h("p", {}, "Use a free model that runs inside this browser. Nothing to install and no account: pick a size, wait for the one-off download, and start typing. It is much smaller than Claude, so it suits simple parts (plates, spacers, brackets, boxes) and gets complicated ones wrong."),
      h("div", { class: "ai-choices" }, buttons),
      ok ? null : h("p", { class: "ai-key-status is-error" }, "This browser can't run a model itself. Use a recent Chrome or Edge on a computer (not a phone)."),
      h("div", { class: "sim-progress ai-dl-bar", hidden: true }, h("div", { class: "sim-progress-fill" })),
      h("div", { class: "ai-key-status ai-dl-status" }),
      h("ul", { class: "ai-secure" },
        h("li", {}, icon("lock"), h("span", {}, "It runs on your own computer. Your requests and designs are not sent anywhere.")),
        h("li", {}, icon("info"), h("span", {}, "The download is kept by your browser, so it only happens once."))));
    queueMicrotask(() => this.paintDl());
    return el;
  }

  /** Connect a model that isn't Claude: one on this computer, or a hosted service with a free tier. */
  private otherSetup(): HTMLElement {
    let preset = PRESETS[0];
    const sel = h("select", { class: "ai-key-input", "aria-label": "Where the model runs" }, PRESETS.map((p) => h("option", { value: p.id }, p.label))) as HTMLSelectElement;
    const model = h("input", { type: "text", class: "ai-key-input", placeholder: "model name", autocomplete: "off", spellcheck: false, "aria-label": "Model name", list: "ai-models" }) as HTMLInputElement;
    const models = h("datalist", { id: "ai-models" });
    const keyIn = h("input", { type: "password", class: "ai-key-input", placeholder: "key", autocomplete: "off", spellcheck: false, "aria-label": "Key" }) as HTMLInputElement;
    const keyField = h("label", { class: "ai-field" }, h("span", {}, "Key"), keyIn);
    const remember = h("input", { type: "checkbox", checked: false }) as HTMLInputElement;
    const rememberRow = h("label", { class: "ai-check" }, remember, h("span", {}, "Remember on this device"));
    const help = h("p", { class: "muted small" });
    const origin = h("code", {}, location.origin);
    const local = h("div", { class: "ai-local-help" });
    const status = h("div", { class: "ai-key-status" });
    const say = (m: string, bad = false) => { status.textContent = m; status.className = "ai-key-status" + (bad ? " is-error" : ""); };
    const cfg = () => ({ baseUrl: preset.baseUrl, key: keyIn.value.trim() || undefined });
    const find = h("button", { class: "btn ghost small", type: "button", onclick: async () => {
      say("Looking for models…");
      try {
        const list = await listModels(cfg());
        models.replaceChildren(...list.map((m) => h("option", { value: m })));
        if (!model.value && list.length) model.value = list.find((m) => /:free$/.test(m)) ?? list[0];
        say(list.length ? `Found ${list.length} model${list.length === 1 ? "" : "s"}. Pick one that supports tools.` : "Connected, but it has no models yet.");
      } catch (e) {
        say(e instanceof ApiError && e.status ? e.message : preset.local ? "Couldn't reach it. Check it is running and allows this website (see the steps above)." : "Couldn't reach the service.", true);
      }
    } }, h("span", {}, "Find models")) as HTMLButtonElement;
    const sync = () => {
      preset = PRESETS.find((p) => p.id === sel.value) ?? PRESETS[0];
      keyField.style.display = preset.needsKey ? "" : "none";
      rememberRow.style.display = preset.needsKey ? "" : "none";
      model.value = preset.model;
      models.replaceChildren();
      help.textContent = preset.help;
      local.replaceChildren(...(preset.id === "ollama" ? [
        h("p", { class: "muted small" }, "Start Ollama so it accepts this website. In Terminal:"),
        h("pre", {}, `OLLAMA_ORIGINS=${location.origin} ollama serve`),
        h("p", { class: "muted small" }, "Chrome, Edge and Firefox can reach a model on this computer. Safari usually can't."),
      ] : preset.id === "lmstudio" ? [h("p", { class: "muted small" }, "This site's address is ", origin, ".")] : preset.keyUrl ? [
        h("a", { href: preset.keyUrl, target: "_blank", rel: "noopener noreferrer", class: "ai-link" }, "Get a key"),
      ] : []));
      say("");
    };
    sel.addEventListener("change", sync);
    const form = h("form", {
      class: "ai-setup",
      onsubmit: async (e: Event) => {
        e.preventDefault();
        const m = model.value.trim();
        if (!m) { say("Type the model's name, or press Find models.", true); return; }
        if (preset.needsKey && !keyIn.value.trim()) { say("This service needs a key.", true); return; }
        say("Checking…");
        try {
          const list = await listModels(cfg());
          if (list.length && !list.includes(m)) { say(`That service has no model called “${m}”. Press Find models to see what it has.`, true); return; }
          setOther({ preset: preset.id, baseUrl: preset.baseUrl, model: m, key: keyIn.value.trim() || undefined }, remember.checked);
          toast(preset.local ? "Connected. Everything stays on this computer." : "Connected.", "success");
          this.render();
          setTimeout(() => this.input?.focus(), 50);
        } catch (err) {
          say(err instanceof ApiError && err.status ? err.message : preset.local ? "Couldn't reach it. Check it is running and allows this website (see the steps above)." : "Couldn't reach the service.", true);
        }
      },
    },
      h("p", {}, "Use a model that costs nothing: one running on your own computer, or a hosted one with a free tier. These are smaller than Claude. They work for simple parts (plates, brackets, boxes, spacers) and struggle with complicated ones."),
      h("label", { class: "ai-field" }, h("span", {}, "Where it runs"), sel),
      help, local,
      keyField,
      h("label", { class: "ai-field" }, h("span", {}, "Model"), model, models),
      rememberRow,
      status,
      h("div", { class: "ai-actions" }, find, h("button", { class: "btn primary", type: "submit" }, h("span", {}, "Connect"))),
      h("ul", { class: "ai-secure" },
        h("li", {}, icon("lock"), h("span", {}, "A model on this computer: your requests and designs never leave it.")),
        h("li", {}, icon("info"), h("span", {}, "A hosted service: your requests go to that service, and a key stays in this browser only.")),
      ),
    );
    sync();
    return form;
  }

  private renderChat() {
    if (!this.body.querySelector(".ai-log")) {
      const log = h("div", { class: "ai-log" });
      if (!this.messages.length) {
        log.append(h("div", { class: "ai-welcome" },
          h("p", {}, "Describe what you'd like to make. Claude builds it here with real shapes, holes and sketches, and you can edit or undo every step.")));
      }
      this.body.replaceChildren(log);
    }
    this.input = h("textarea", { rows: 1, placeholder: "What would you like to design?", spellcheck: true, "aria-label": "Message Claude" }) as HTMLTextAreaElement;
    const grow = () => { this.input.style.height = "auto"; this.input.style.height = Math.min(160, this.input.scrollHeight) + "px"; };
    this.input.addEventListener("input", grow);
    this.input.addEventListener("keydown", (e) => {
      e.stopPropagation(); // keep typing away from the editor's shortcuts
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.send(); }
      if (e.key === "Escape") this.input.blur();
    });
    const running = !!this.running;
    this.foot.replaceChildren(h("form", { class: "ai-compose", onsubmit: (e: Event) => { e.preventDefault(); this.send(); } },
      this.input,
      running
        ? h("div", { class: "ai-run-btns" },
          h("button", { type: "button", class: "ai-icon-btn", title: this.running!.paused ? "Resume" : "Pause", onclick: () => this.togglePause() }, icon(this.running!.paused ? "play" : "pause")),
          h("button", { type: "button", class: "ai-stop", title: "Stop", onclick: () => this.stop() }, icon("stop")))
        : h("button", { type: "submit", class: "ai-send", title: "Send (Enter)" }, icon("send")),
    ));
    this.input.disabled = running;
    if (running) this.input.placeholder = this.running!.paused ? "Paused" : active()?.kind === "claude" ? "Claude is designing…" : "Designing…";
  }

  private keyMenu(e: MouseEvent) {
    const who = active();
    const k = getKey();
    const menu = who?.kind === "browser"
      ? h("div", { class: "ai-menu" },
        h("div", { class: "ai-menu-info" }, h("strong", {}, "Free model in this browser"), h("span", { class: "muted small" }, "Runs on this computer")),
        h("button", {
          class: "ai-menu-item danger",
          onclick: () => { this.stop(); forgetBrowser(); if (getKey()) chooseClaude(); menu.remove(); this.newChat(); },
        }, icon("trash"), h("span", {}, "Use a different model")))
      : who?.kind === "other"
      ? h("div", { class: "ai-menu" },
        h("div", { class: "ai-menu-info" }, h("strong", {}, who.cfg.model), h("span", { class: "muted small" }, PRESETS.find((p) => p.id === who.cfg.preset)?.label ?? who.cfg.baseUrl)),
        h("button", {
          class: "ai-menu-item danger",
          onclick: () => { this.stop(); forgetOther(); if (getKey()) chooseClaude(); menu.remove(); this.newChat(); },
        }, icon("trash"), h("span", {}, "Disconnect this model")))
      : h("div", { class: "ai-menu" },
        h("div", { class: "ai-menu-info" }, h("strong", {}, maskKey(k ?? "")), h("span", { class: "muted small" }, isRemembered() ? "Remembered on this device" : "Forgotten when this tab closes")),
        h("button", {
          class: "ai-menu-item danger",
          onclick: () => { this.stop(); forgetKey(); menu.remove(); toast("API key removed from this browser", "info"); this.render(); },
        }, icon("trash"), h("span", {}, "Remove key from this browser")),
      );
    const btn = e.currentTarget as HTMLElement;
    const r = btn.getBoundingClientRect(), pr = this.el.getBoundingClientRect();
    menu.style.top = `${r.bottom - pr.top + 6}px`;
    menu.style.right = `${pr.right - r.right}px`;
    this.el.querySelector(".ai-menu")?.remove();
    this.el.append(menu);
    const off = (ev: PointerEvent) => { if (!menu.contains(ev.target as Node)) { menu.remove(); window.removeEventListener("pointerdown", off, true); } };
    setTimeout(() => window.addEventListener("pointerdown", off, true));
  }

  private newChat() {
    this.stop();
    this.messages = [];
    this.lastSummary = "";
    this.body.replaceChildren();
    this.render();
  }

  // ---------------------------------------------------------------- conversation

  private log(): HTMLElement {
    return this.body.querySelector(".ai-log") as HTMLElement;
  }

  private scroll() {
    const log = this.log();
    if (log) log.scrollTop = log.scrollHeight;
  }

  private bubble(cls: string, text = ""): HTMLElement {
    this.log().querySelector(".ai-welcome")?.remove();
    const b = h("div", { class: `ai-msg ${cls}` }, text);
    this.log().append(b);
    this.scroll();
    return b;
  }

  private togglePause() {
    if (!this.running) return;
    this.running.paused = !this.running.paused;
    this.renderChat();
  }

  private stop() {
    if (!this.running) return;
    this.running.abort.abort();
    this.running.paused = false;
  }

  /** What is in the design now, in the app's own words (a smaller model's own summary can't be relied on). */
  private builtSummary(): string {
    const doc = this.host.store.doc;
    const parts = doc.nodes.filter((n) => !n.hole);
    const box = this.host.worldBox(parts.map((n) => n.id));
    const f = (v: number) => String(Math.round(v * 10) / 10);
    const size = box ? ` Overall ${f(box.max[0] - box.min[0])} × ${f(box.max[1] - box.min[1])} × ${f(box.max[2] - box.min[2])} mm.` : "";
    return `Built ${parts.map((n) => n.name).join(", ") || "nothing"}.${size} The design check found no problems. Check the sizes are what you asked for: this free model gets them wrong fairly often.`;
  }

  /** One model turn, with whichever model is connected. Smaller models get the short playbook and fewer tools. */
  private turn(who: Active, messages: Message[], handlers: Parameters<typeof streamTurn>[4], signal: AbortSignal) {
    if (who.kind === "claude") return streamTurn(who.key, SYSTEM, TOOLS, messages, handlers, signal);
    if (who.kind === "other") return streamTurnOpenAi(who.cfg, SYSTEM_SIMPLE, TOOLS_SIMPLE, messages, handlers, signal);
    return streamTurnBrowser(who.model, SYSTEM_SIMPLE, TOOLS_SIMPLE, messages, handlers, signal);
  }

  private async send() {
    const text = this.input?.value.trim();
    const who = active();
    if (!text || this.running || !who) return;
    const simple = who.kind !== "claude";
    this.input.value = "";
    this.bubble("user", text);

    // Tell Claude what's in the design now if it changed since it last looked.
    const summary = designSummary(this.host);
    const blocks: Block[] = [];
    // A smaller model is told the state of the design every time: it can't be trusted to remember what it did or didn't build
    if (summary !== this.lastSummary || simple) blocks.push({ type: "text", text: `<current_design>\n${summary}\n</current_design>` });
    blocks.push({ type: "text", text });
    const last = this.messages[this.messages.length - 1];
    if (last?.role === "user" && Array.isArray(last.content)) last.content.push(...blocks); // after a stop mid-task
    else this.messages.push({ role: "user", content: blocks });

    const ctl = { abort: new AbortController(), paused: false };
    this.running = ctl;
    this.host.busy(true);
    this.renderChat();
    let reply: HTMLElement | null = null;
    // One live progress line that always sits at the bottom of the log: what Claude is doing, for how long.
    const t0 = performance.now();
    let steps = 0;
    let label = simple ? "Connecting to the model" : "Connecting to Claude";
    let detail = "";
    const live = h("div", { class: "ai-live" },
      h("span", { class: "ai-spinner" }), h("span", { class: "ai-live-label" }), h("span", { class: "ai-live-time" }));
    const paint = () => {
      const secs = Math.round((performance.now() - t0) / 1000);
      const text = (steps ? `Step ${steps + 1} · ` : "") + label + (detail ? ` ${detail}` : "") + (ctl.paused ? " (paused)" : "");
      const time = secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, "0")}s`;
      (live.children[1] as HTMLElement).textContent = text;
      (live.children[2] as HTMLElement).textContent = time;
      this.setLauncher({ text, time });
    };
    const showLive = () => { this.log().append(live); paint(); this.scroll(); };
    const tick = window.setInterval(paint, 1000);
    showLive();
    let lastPaint = 0;
    let changed = false, autoChecks = 0, checkedOk = false, toolsRun = 0, nudges = 0;
    const wantsTest = /\b(test|demo|simulat|motion|mov(e|es|ing)|swing|rotat|spin|turn|strong|strength|stress|fea|load)\w*/i.test(text);
    let raw = ""; // what a smaller model has written this turn, tool calls and all
    try {
      // After a page reload the in-browser model has to start up again (from the browser's own copy)
      if (who.kind === "browser" && !browserModelReady(who.model)) {
        await loadBrowserModel(who.model, (share) => { label = "Starting the model"; detail = `${Math.round(share * 100)}%`; paint(); });
        detail = "";
      }
      for (let turn = 0; turn < 60; turn++) {
        label = steps ? "Thinking about the next step" : "Thinking";
        detail = "";
        paint();
        const { content, results, stop } = await this.turn(who, this.messages, {
          onText: (d) => {
            if (simple) {
              // Smaller models write their tool calls out as text: show only the words before them
              raw += d;
              const cut = raw.search(TOOL_TEXT);
              const say = (cut >= 0 ? raw.slice(0, cut) : raw).replace(/^#{1,6}\s*/gm, "").replace(/\*\*/g, "").replace(/\n*(?:JSON Call|Tool call|Call):?\s*$/i, "").trim();
              // Only the tool's bare name so far, or nothing worth showing: no bubble
              if (!say || /^[a-z_]+$/.test(say) || /^(TOOL ANSWER|TOOL RESULT)\b/i.test(say)) { if (reply) { reply.remove(); reply = null; } return; }
              if (!reply) { reply = this.bubble("assistant"); showLive(); }
              reply.textContent = say;
              this.scroll();
              return;
            }
            if (!reply) { reply = this.bubble("assistant"); showLive(); }
            reply.textContent += d;
            this.scroll();
          },
          onProgress: (p) => {
            if (p.phase === "thinking") { label = steps ? "Thinking about the next step" : "Planning the design"; detail = ""; }
            else if (p.phase === "writing") { label = "Writing"; detail = ""; }
            else if (p.phase === "tool") {
              label = TOOL_WORDS[p.tool ?? ""] ?? "Working";
              const names = p.names ?? [];
              detail = names.length ? `: ${names.slice(-2).join(", ")}${names.length > 2 ? ` (+${names.length - 2})` : ""}` : "";
            }
            const now = performance.now();
            if (now - lastPaint > 120) { lastPaint = now; paint(); }
          },
          onTool: async (call) => {
            while (ctl.paused && !ctl.abort.signal.aborted) { paint(); await sleep(100); }
            if (ctl.abort.signal.aborted) return { content: "Stopped by the user.", is_error: true };
            reply = null;
            toolsRun++;
            label = call.name === "check_design" ? "Waiting for the CAD kernel to finish" : stepLabel(call.name, call.input); detail = ""; paint();
            const step = this.bubble("step", stepLabel(call.name, call.input));
            // Smaller models get every call checked first, with a plain message saying what to fix
            if (call.name !== "check_design" && call.name !== "get_design" && call.name !== "run_stress_test" && call.name !== "run_motion_test") changed = true; else if (call.name === "check_design") changed = false;
            const r = await (simple
              ? runSimpleTool(this.host, (n, i) => runTool(this.host, n, i), call.name, call.input)
              : runTool(this.host, call.name, call.input)).catch((e) => ({ content: String(e?.message ?? e), is_error: true, added: undefined }));
            if (r.is_error) step.classList.add("is-error");
            if (call.name === "check_design") { try { checkedOk = JSON.parse(r.content).ok === true; } catch { checkedOk = false; } } else if (call.name !== "get_design" && call.name !== "run_stress_test" && call.name !== "run_motion_test") checkedOk = false;
            if ((r as any).added?.length && performance.now() - this.lastFocus > 1200) { this.lastFocus = performance.now(); this.host.focus(); }
            steps++;
            label = "Thinking about the next step"; detail = "";
            showLive();
            return r;
          },
        }, ctl.abort.signal);
        this.messages.push({ role: "assistant", content });
        raw = ""; reply = simple ? null : reply;
        if (stop === "tool_use" && results.length) {
          this.messages.push({ role: "user", content: results });
          // A smaller model tends to keep checking a part that has already passed: once it's clean, that's the end
          // …unless a test or demo was asked for, which comes after the check
          if (simple && checkedOk && !wantsTest) { this.bubble("status", this.builtSummary()); break; }
          if (simple && turn >= 11) { this.bubble("status", "Stopped after a dozen steps. Ask again in simpler words, or fix it by hand."); break; }
          continue;
        }
        if (stop === "max_tokens" && !simple) this.bubble("status", "The model hit its output limit. Say “continue” to carry on.");
        // A smaller model that answered without a tool call it could have made: nothing happened, so say so and ask again
        // It said it can't make this: that is a proper answer, not a failure to build
        const said = content.filter((b) => b.type === "text").map((b: any) => b.text).join(" ");
        if (simple && !toolsRun && /\b(can't|cannot|can not|unable to)\s+(make|build|design|create|do)\b/i.test(said)) {
          this.bubble("status", "The free model only makes simple parts from basic shapes: plates, brackets, spacers, boxes, parts with holes. For real products or curved shapes, use Claude (the Claude tab when you change model).");
          break;
        }
        if (simple && !toolsRun && nudges < 2) {
          nudges++;
          this.bubble("status", nudges === 1 ? "The model described a design but didn't build it. Asking it to build…" : "Still nothing built. Asking once more…");
          reply = null;
          this.messages.push({ role: "user", content: [{ type: "text", text: "Nothing has been built yet: your reply contained no tool call that could be read. Reply with ONLY a build_part call and nothing else: the word build_part, then its JSON on the same line. Valid JSON only: double quotes, no comments, no trailing commas. Keep it to at most 8 shapes." }] });
          continue;
        }
        if (simple && !toolsRun) { this.bubble("error", "Nothing was built. This free model couldn't manage that request. Try describing a simpler part, with sizes, or use Claude for complicated designs."); break; }
        // A smaller model often stops without checking its work: run the check for it and hand back the result
        if (simple && changed && autoChecks < 2 && stop !== "max_tokens") {
          autoChecks++; changed = false;
          label = "Checking the build"; detail = ""; paint();
          const check = await runTool(this.host, "check_design", {}).catch((e) => ({ content: String(e?.message ?? e) }));
          let ok = false;
          try { ok = JSON.parse(check.content).ok === true; } catch { /* not JSON */ }
          if (ok) { this.bubble("status", this.builtSummary()); break; }
          this.bubble("step", "Checked the build: found problems to fix");
          reply = null;
          this.messages.push({ role: "user", content: [{ type: "text", text: `Automatic check of what you built:\n${check.content}\nFix each problem with update_part (or delete_parts and add_shapes), then call check_design. If a problem is intended, say so in one sentence and stop.` }] });
          continue;
        }
        break;
      }
      this.lastSummary = designSummary(this.host);
    } catch (err) {
      if (ctl.abort.signal.aborted) this.bubble("status", "Stopped. Everything built so far stays in your design (⌘Z to undo).");
      else {
        const msg = err instanceof ApiError ? err.message : who.kind === "browser" ? "The model stopped unexpectedly. Try again." : simple ? "Couldn't reach the model. Check it is still running." : "Couldn't reach Anthropic. Check your connection and try again.";
        this.bubble("error", msg);
        if (!simple && err instanceof ApiError && err.status === 401) { forgetKey(); setTimeout(() => this.render(), 2500); }
      }
      // A turn cut short never reached the history; make sure the next message follows a valid turn order.
      this.lastSummary = "";
    } finally {
      window.clearInterval(tick);
      live.remove();
      this.setLauncher(null);
      this.running = null;
      this.host.busy(false);
      if (active()) this.renderChat();
      this.host.focus();
      this.scroll();
    }
  }
}

/** Where a tool call written as text begins: a code fence, a tool's name before a brace, or a bare JSON object. */
const TOOL_TEXT = /```|<tool_call>|\b(?:build_part|add_group|add_shapes|update_part|copy_part|delete_parts|get_design|check_design|run_stress_test|run_motion_test)\s*[:(]?\s*\{|^\s*\{/m;

const TOOL_WORDS: Record<string, string> = {
  get_design: "Reading your design",
  add_group: "Setting up a part",
  build_part: "Building a part",
  add_shapes: "Preparing shapes",
  update_part: "Preparing changes",
  copy_part: "Preparing copies",
  delete_parts: "Tidying up",
  set_design_name: "Naming the design",
  check_design: "Checking the build",
  run_stress_test: "Running a stress test",
  run_motion_test: "Setting up the motion",
};

function stepLabel(name: string, input: any): string {
  const n = (s: any) => (typeof s === "string" && s ? s : "");
  switch (name) {
    case "get_design": return "Looking at the design";
    case "run_stress_test": return "Ran a stress test";
    case "run_motion_test": return "Set up and played the motion";
    case "check_design": return "Checking the build";
    case "set_design_name": return `Named it “${n(input?.name)}”`;
    case "build_part": return `Built ${n(input?.name) || "a part"}`;
    case "add_group": return `New part: ${n(input?.name) || "group"}`;
    case "add_shapes": {
      const s: any[] = Array.isArray(input?.shapes) ? input.shapes : [];
      const holes = s.filter((x) => x?.hole).length;
      const names = s.map((x) => n(x?.name) || x?.kind).filter(Boolean);
      const what = names.length <= 2 ? names.join(" and ") : `${names.slice(0, 2).join(", ")} +${names.length - 2} more`;
      return `${holes === s.length ? "Cut" : "Added"} ${what}`;
    }
    case "update_part": return `Adjusted ${n(input?.name) || "a part"}`;
    case "copy_part": return `Copied ×${Array.isArray(input?.copies) ? input.copies.length : 1}`;
    case "delete_parts": return `Removed ${Array.isArray(input?.ids) ? input.ids.length : 1} part(s)`;
  }
  return name;
}

export { MODEL };
