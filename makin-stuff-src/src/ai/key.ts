// The user's Claude API key. It lives only in this browser (never in the design file, the URL or any log) and is
// sent only to api.anthropic.com. "Remember" keeps it in this browser's local storage; otherwise it lasts until
// the tab is closed.
const STORE = "makinstuff:claude-key";
const WS = "makinstuff:claude-workspace";

export function getKey(): string | null {
  try {
    return sessionStorage.getItem(STORE) ?? localStorage.getItem(STORE);
  } catch {
    return null;
  }
}

/** Organisations can require every request to name a workspace (keys made outside one). Not a secret. */
export function getWorkspace(): string | null {
  try {
    return sessionStorage.getItem(WS) ?? localStorage.getItem(WS);
  } catch {
    return null;
  }
}

export function setKey(key: string, remember: boolean, workspace?: string) {
  forgetKey();
  try {
    const st = remember ? localStorage : sessionStorage;
    st.setItem(STORE, key);
    if (workspace) st.setItem(WS, workspace);
  } catch { /* storage blocked: the key just won't persist */ }
}

export function forgetKey() {
  for (const k of [STORE, WS]) {
    try { localStorage.removeItem(k); } catch { /* ignore */ }
    try { sessionStorage.removeItem(k); } catch { /* ignore */ }
  }
}

export function isRemembered(): boolean {
  try { return !!localStorage.getItem(STORE); } catch { return false; }
}

export function looksLikeKey(k: string): boolean {
  return /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(k);
}

/** "sk-ant-…a1b2", for showing which key is in use without revealing it. */
export function maskKey(k: string): string {
  return `sk-ant-…${k.slice(-4)}`;
}
