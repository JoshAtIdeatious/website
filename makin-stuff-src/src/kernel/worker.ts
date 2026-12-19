/// <reference lib="webworker" />
import opencascade from "replicad-opencascadejs";
import wasmUrl from "replicad-opencascadejs/wasm?url";
import { cast, exportSTEP, getOC, importSTEP, makeCompound, setOC } from "replicad";
import type { Shape3D } from "replicad";
import { DISPLAY_ANGLE, buildLocal, meshShape, placeShape, toleranceFor } from "./build.ts";
import type { MeshData } from "./build.ts";
import type { SceneNode } from "../model.ts";
import type { KernelRequest, KernelResponse } from "./protocol.ts";
import { auditDesign } from "./audit.ts";

declare const self: DedicatedWorkerGlobalScope;

const ready = (async () => {
  const oc = await (opencascade as any)({ locateFile: () => wasmUrl });
  setOC(oc);
})();

// Top-level shapes in their local frame, keyed by geometryKey.
const cache = new Map<string, Shape3D>();
const MAX_CACHE = 80;

function remember(key: string, s: Shape3D) {
  cache.set(key, s);
  while (cache.size > MAX_CACHE) {
    const first = cache.keys().next().value!;
    cache.get(first)?.delete();
    cache.delete(first);
  }
}

async function localShape(node: SceneNode, key: string): Promise<Shape3D | null> {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key); cache.set(key, hit); // LRU bump
    return hit;
  }
  const s = await buildLocal(node);
  if (s) remember(key, s);
  return s;
}

function transfer(m: MeshData): Transferable[] {
  return [m.vertices.buffer, m.normals.buffer, m.triangles.buffer, m.edges.buffer, m.edgeGroups.buffer];
}

function post(msg: KernelResponse, t: Transferable[] = []) {
  self.postMessage(msg, t);
}

self.onmessage = async (ev: MessageEvent<KernelRequest>) => {
  const req = ev.data;
  try {
    await ready;
    switch (req.type) {
      case "init":
        post({ type: "ok", reqId: req.reqId });
        break;
      case "build": {
        for (const { node, key } of req.items) {
          try {
            const s = await localShape(node, key);
            if (!s) { post({ type: "built", reqId: req.reqId, id: node.id, key, mesh: null }); continue; }
            const mesh = meshShape(s, toleranceFor(s, false), DISPLAY_ANGLE);
            post({ type: "built", reqId: req.reqId, id: node.id, key, mesh }, transfer(mesh));
          } catch (e) {
            post({ type: "built", reqId: req.reqId, id: node.id, key, mesh: null, error: errMsg(e) });
          }
        }
        post({ type: "ok", reqId: req.reqId });
        break;
      }
      case "exportStep": {
        const configs = [];
        const owned: Shape3D[] = [];
        const stats = { solids: 0, repaired: 0, notSolid: [] as string[] };
        for (const { node, key } of req.items) {
          const s = await localShape(node, key);
          if (!s) continue;
          const placed = placeShape(s.clone(), node);
          const { shape, solids, repaired, ok } = solidify(placed);
          stats.solids += solids;
          stats.repaired += repaired;
          if (!ok) stats.notSolid.push(node.name);
          owned.push(shape);
          configs.push({ shape, name: node.name, color: node.color });
        }
        if (!configs.length) throw new Error("Nothing to export");
        const blob = exportSTEP(configs, { unit: "MM", modelUnit: "MM" } as any);
        const text = await blob.text();
        owned.forEach((s) => s.delete());
        post({ type: "step", reqId: req.reqId, text, stats });
        break;
      }
      case "exportMesh": {
        const meshes: { id: string; mesh: MeshData }[] = [];
        const tr: Transferable[] = [];
        for (const { node, key } of req.items) {
          const s = await localShape(node, key);
          if (!s) continue;
          const placed = placeShape(s.clone(), node);
          const mesh = meshShape(placed, toleranceFor(placed, req.fine), req.fine ? 0.2 : 0.35, false);
          placed.delete();
          meshes.push({ id: node.id, mesh });
          tr.push(...transfer(mesh));
        }
        post({ type: "meshes", reqId: req.reqId, meshes }, tr);
        break;
      }
      case "importStep": {
        const s = (await importSTEP(new Blob([req.text]))) as Shape3D;
        const bb = s.boundingBox.bounds;
        const solids = s.solids.length;
        s.delete();
        post({ type: "stepInfo", reqId: req.reqId, bounds: bb, solids });
        break;
      }
      case "audit": {
        post({ type: "audit", reqId: req.reqId, issues: await auditDesign({ nodes: req.nodes }, 25_000) });
        break;
      }
    }
  } catch (e) {
    post({ type: "error", reqId: req.reqId, message: errMsg(e) });
  }
};

function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "number") return "The CAD kernel could not compute this shape";
  return String(e);
}

/**
 * Make sure a body goes out as valid closed solids: repair invalid solids, and stitch any loose
 * faces/shells into solids. Returns what it managed.
 */
function solidify(shape: Shape3D): { shape: Shape3D; solids: number; repaired: number; ok: boolean } {
  const oc: any = getOC();
  const valid = (sh: any) => { try { return new oc.BRepCheck_Analyzer(sh, true, false).IsValid(); } catch { return false; } };
  const solids = shape.solids;
  const solidFaces = solids.reduce((a, x) => a + x.faces.length, 0);
  let repaired = 0;
  const out: any[] = [];
  let ok = true;
  for (const so of solids) {
    if (valid(so.wrapped)) { out.push(so); continue; }
    try {
      const fix = new oc.ShapeFix_Solid(so.wrapped);
      fix.Perform(new oc.Message_ProgressRange());
      const fixed = cast(fix.Solid());
      if (valid(fixed.wrapped)) { out.push(fixed); repaired++; continue; }
    } catch { /* fall through */ }
    out.push(so);
    ok = false;
  }
  if (solidFaces < shape.faces.length) {
    // Loose faces: sew them and close into a solid
    try {
      const sew = new oc.BRepBuilderAPI_Sewing(1e-3, true, true, true, false);
      sew.Add(shape.wrapped);
      sew.Perform(new oc.Message_ProgressRange());
      const fix = new oc.ShapeFix_Solid();
      const solid = cast(fix.SolidFromShell(cast(sew.SewedShape()).wrapped));
      out.length = 0;
      out.push(solid);
      repaired++;
      ok = valid(solid.wrapped);
    } catch { ok = false; }
  }
  const result = out.length === 1 ? out[0] : makeCompound(out);
  return { shape: result as Shape3D, solids: out.length, repaired, ok };
}
