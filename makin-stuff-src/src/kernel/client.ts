import type { SceneNode } from "../model.ts";
import { geometryKey } from "../model.ts";
import type { MeshData } from "./build.ts";
import type { BuildItem, KernelRequest, KernelResponse } from "./protocol.ts";

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; onBuilt?: (r: Extract<KernelResponse, { type: "built" }>) => void };
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** One CAD kernel worker (OpenCascade in WebAssembly). If it crashes, it's replaced and its jobs fail cleanly. */
class KernelWorker {
  private worker!: Worker;
  private nextId = 1;
  private pending = new Map<number, Pending>();

  private restarts: number[] = [];
  onRestart: () => void = () => {};

  constructor(private onBusy: (d: number) => void) {
    this.spawn();
  }

  private spawn() {
    this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (ev: MessageEvent<KernelResponse>) => {
      const msg = ev.data;
      const p = this.pending.get(msg.reqId);
      if (!p) return;
      if (msg.type === "built") { p.onBuilt?.(msg); return; }
      this.pending.delete(msg.reqId);
      this.onBusy(-1);
      if (msg.type === "error") {
        p.reject(new Error(msg.message));
        // OpenCascade aborted (usually out of memory): that instance is broken for good, so start afresh.
        if (/abort|RuntimeError|out of memory|memory access/i.test(msg.message)) this.restart(new Error("The CAD kernel ran out of memory and restarted."));
      } else p.resolve(msg);
    };
    const crashed = (e: Event | ErrorEvent) => {
      console.error("Kernel worker error", e);
      this.restart(new Error("The CAD kernel ran out of memory and restarted. Your design is safe; it's rebuilding."));
    };
    this.worker.onerror = crashed;
    this.worker.onmessageerror = crashed;
  }

  /** Throw away a stuck or crashed worker and start a fresh one; every waiting job is rejected. */
  restart(reason: Error) {
    this.worker.terminate();
    for (const p of this.pending.values()) { this.onBusy(-1); p.reject(reason); }
    this.pending.clear();
    // Give up after repeated crashes in a short time (e.g. offline, so the worker can't even load).
    const now = Date.now();
    this.restarts = this.restarts.filter((t) => now - t < 60000);
    if (this.restarts.length >= 3) { console.error("CAD kernel keeps crashing; not restarting again"); return; }
    this.restarts.push(now);
    this.spawn();
    this.worker.postMessage({ type: "init", reqId: 0 } as KernelRequest);
    setTimeout(() => this.onRestart(), 50);
  }

  terminate() {
    this.worker.terminate();
    for (const p of this.pending.values()) { this.onBusy(-1); p.reject(new Error("Stopped")); }
    this.pending.clear();
  }

  call<T>(req: DistributiveOmit<KernelRequest, "reqId">, onBuilt?: Pending["onBuilt"]): Promise<T> {
    const reqId = this.nextId++;
    this.onBusy(1);
    return new Promise<T>((resolve, reject) => {
      this.pending.set(reqId, { resolve, reject, onBuilt });
      this.worker.postMessage({ ...req, reqId } as KernelRequest);
    });
  }
}

/**
 * A small pool of kernel workers. Separate parts build in parallel; each part always goes to the same
 * worker (by its geometry key) so that worker's cache of built solids is reused on the next change.
 */
export class Kernel {
  private workers: KernelWorker[];
  busy = 0;
  onBusyChange: (busy: boolean) => void = () => {};

  private size: number;

  constructor() {
    // Phones and small laptops get one kernel: each one holds its own copy of OpenCascade in memory.
    const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
    this.size = mem <= 4 ? 1 : Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
    this.workers = [this.makeWorker()];
  }

  /** Called after a crashed kernel restarts, so the app can rebuild what it lost. */
  onRestart: () => void = () => {};

  private makeWorker(): KernelWorker {
    const w = new KernelWorker((d) => this.setBusy(d));
    w.onRestart = () => this.onRestart();
    return w;
  }

  private setBusy(d: number) {
    const was = this.busy > 0;
    this.busy += d;
    if (was !== this.busy > 0) this.onBusyChange(this.busy > 0);
  }

  private pick(key: string): KernelWorker {
    let h = 0;
    for (let i = 0; i < key.length; i += 7) h = (h * 31 + key.charCodeAt(i)) | 0;
    return this.workers[Math.abs(h) % this.workers.length];
  }

  /** Split items across workers by key, run in parallel. */
  private byWorker(nodes: SceneNode[]): Map<KernelWorker, BuildItem[]> {
    const groups = new Map<KernelWorker, BuildItem[]>();
    for (const node of nodes) {
      const key = geometryKey(node);
      const w = this.pick(key);
      if (!groups.has(w)) groups.set(w, []);
      groups.get(w)!.push({ node, key });
    }
    return groups;
  }

  /** Start the first kernel, then the rest: they reuse the WebAssembly file the first one downloaded. */
  async init(): Promise<void> {
    await this.workers[0].call({ type: "init" });
    // Extra kernels start in the background and join as they become ready; one failing (low memory) is fine.
    for (let i = 1; i < this.size; i++) {
      const w = this.makeWorker();
      w.call({ type: "init" }).then(() => this.workers.push(w), () => w.terminate());
    }
  }

  async build(nodes: SceneNode[], onBuilt: (id: string, key: string, mesh: MeshData | null, error?: string) => void): Promise<void> {
    // Heaviest-looking parts first within each worker so the big shapes appear early.
    await Promise.all([...this.byWorker(nodes)].map(([w, items]) =>
      w.call({ type: "build", items }, (m) => onBuilt(m.id, m.key, m.mesh, m.error))));
  }

  async exportStep(nodes: SceneNode[]): Promise<{ text: string; stats?: { solids: number; repaired: number; notSolid: string[] } }> {
    // STEP needs every solid in one file, so one worker assembles it (rebuilding anything it hasn't cached).
    const items = nodes.map((node) => ({ node, key: geometryKey(node) }));
    return this.workers[0].call<{ text: string; stats?: { solids: number; repaired: number; notSolid: string[] } }>({ type: "exportStep", items });
  }

  async exportMeshes(nodes: SceneNode[], fine: boolean): Promise<{ id: string; mesh: MeshData }[]> {
    const parts = await Promise.all([...this.byWorker(nodes)].map(([w, items]) =>
      w.call<{ meshes: { id: string; mesh: MeshData }[] }>({ type: "exportMesh", items, fine })));
    const out = parts.flatMap((p) => p.meshes);
    const order = new Map(nodes.map((n, i) => [n.id, i]));
    return out.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  }

  /** Design checks (gaps, floating parts, holes that miss, uneven walls, asymmetry…) on a copy of the design. */
  async audit(nodes: SceneNode[]): Promise<string[]> {
    // A throw-away kernel: the checks make many temporary solids, and this way all that memory is freed
    // afterwards and ordinary rebuilds don't queue behind a long check.
    // On low-memory devices a second OpenCascade is too much, so the one kernel does the check.
    if (this.size === 1) return (await this.workers[0].call<{ issues: string[] }>({ type: "audit", nodes })).issues;
    const w = new KernelWorker((d) => this.setBusy(d));
    try {
      await w.call({ type: "init" });
      const r = await w.call<{ issues: string[] }>({ type: "audit", nodes });
      return r.issues;
    } finally {
      w.terminate();
    }
  }

  async inspectStep(text: string): Promise<{ bounds: [number[], number[]]; solids: number }> {
    return this.workers[0].call({ type: "importStep", text });
  }
}
