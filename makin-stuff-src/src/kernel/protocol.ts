import type { SceneNode } from "../model.ts";
import type { MeshData } from "./build.ts";

export interface BuildItem {
  node: SceneNode;
  key: string;
}

export type KernelRequest =
  | { type: "init"; reqId: number }
  | { type: "build"; reqId: number; items: BuildItem[] }
  | { type: "exportStep"; reqId: number; items: BuildItem[] }
  | { type: "exportMesh"; reqId: number; items: BuildItem[]; fine: boolean }
  | { type: "importStep"; reqId: number; text: string }
  | { type: "audit"; reqId: number; nodes: SceneNode[] };

export type KernelResponse =
  | { type: "ok"; reqId: number }
  | { type: "error"; reqId: number; message: string }
  | { type: "built"; reqId: number; id: string; key: string; mesh: MeshData | null; error?: string }
  | { type: "step"; reqId: number; text: string; stats?: { solids: number; repaired: number; notSolid: string[] } }
  | { type: "meshes"; reqId: number; meshes: { id: string; mesh: MeshData }[] }
  | { type: "stepInfo"; reqId: number; bounds: [number[], number[]]; solids: number }
  | { type: "audit"; reqId: number; issues: string[] };
