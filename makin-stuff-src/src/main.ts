import "./style.css";
import { App } from "./app.ts";

const app = new App(document.getElementById("app")!);
(window as any).forge = app; // handy for debugging from the console
if (import.meta.env.DEV) {
  // Score the in-browser AI model from the console (see ai/bench-browser.ts). Not part of the published app.
  (window as any).forgeBench = async (model: string, only?: number, repeats?: number, system?: string) =>
    (await import("./ai/bench-browser.ts")).benchBrowserModel((app as any).ai.host, model, only, repeats, system);
}

// When served by the Makin' Stuff Mac app, tell its little server we're still open so it can quit after we close.
if (!import.meta.env.DEV && ["localhost", "127.0.0.1"].includes(location.hostname)) {
  const ping = () => fetch("/__forge/ping", { cache: "no-store" }).catch(() => {});
  ping();
  setInterval(ping, 20_000);
}
