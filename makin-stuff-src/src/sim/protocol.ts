import type { Material } from "./fe.ts";
import type { SurfaceMesh } from "./surface.ts";
import type { Workings } from "./job.ts";

/** A face the part is held by: the picked face's triangles, in world space. */
export interface Support { tris: Float32Array }
/** A face pushed or pulled: its triangles and the total force on it (N, world X/Y/Z). */
export interface Load { tris: Float32Array; force: [number, number, number] }

export type SimRequest =
  | { type: "static"; tris: Float32Array; target: number; material: Material; supports: Support[]; loads: Load[]; display?: SurfaceMesh }
  | { type: "optimise"; tris: Float32Array; target: number; material: Material; supports: Support[]; loads: Load[]; keep: number; iterations: number };

export type SimResponse =
  | { type: "progress"; stage: string; frac: number; surface?: Float32Array; compliance?: number; change?: number }
  | { type: "error"; message: string }
  | {
    type: "static";
    /** The part's own surface, finely divided, with the results read onto every vertex. */
    positions: Float32Array; normals: Float32Array; index: Uint32Array; disp: Float32Array; stress: Float32Array;
    peakStress: number; maxStress: number; maxDisp: number; mass: number; cubes: number; cubeSize: number; warnings: string[];
    /** Every number behind the result, for the Advanced details section. */
    workings: Workings;
  }
  | {
    type: "optimised"; surface: Float32Array; keptShare: number; massBefore: number; massAfter: number;
    iterations: number; warnings: string[]; cubes: number; cubeSize: number;
  };
