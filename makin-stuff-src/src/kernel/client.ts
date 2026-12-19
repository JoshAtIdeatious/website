import type { SceneNode } from "../model.ts";
import { geometryKey } from "../model.ts";
import type { MeshData } from "./build.ts";
import type { BuildItem, KernelRequest, KernelResponse } from "./protocol.ts";

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; onBuilt?: (r: Extract<KernelResponse, { type: "built" }>) => void };
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** One CAD kernel worker (OpenCascade in WebAssembly). */
class KernelWorker {
  private worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  private nextId = 1;
  private pending = new Map<number, Pending>();

  constructor(private onBusy: (d: number) => void) {
    this.worker.onmessage = (ev: MessageEvent<KernelResponse>) => {
      const msg = ev.data;
      const p = this.pending.get(msg.reqId);
      if (!p) return;
      if (msg.type === "built") { p.onBuilt?.(msg); return; }
      this.pending.delete(msg.reqId);
      this.onBusy(-1);
      if (msg.type === "error") p.reject(new Error(msg.message));
      else p.resolve(msg);
    };
    this.worker.onerror = (e) => console.error("Kernel worker error", e);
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

  constructor() {
    const n = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
    this.workers = Array.from({ length: n }, () => new KernelWorker((d) => this.setBusy(d)));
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

  async init(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.call({ type: "init" })));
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
    const r = await this.workers[this.workers.length - 1].call<{ issues: string[] }>({ type: "audit", nodes });
    return r.issues;
  }

  async inspectStep(text: string): Promise<{ bounds: [number[], number[]]; solids: number }> {
    return this.workers[0].call({ type: "importStep", text });
  }
}
