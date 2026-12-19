import type { Material } from "./fe.ts";

/** A face the part is held by: the picked face's triangles, in world space. */
export interface Support { tris: Float32Array }
/** A face pushed or pulled: its triangles and the total force on it (N, world X/Y/Z). */
export interface Load { tris: Float32Array; force: [number, number, number] }

export type SimRequest =
  | { type: "static"; tris: Float32Array; target: number; material: Material; supports: Support[]; loads: Load[] }
  | { type: "optimise"; tris: Float32Array; target: number; material: Material; supports: Support[]; loads: Load[]; keep: number; iterations: number };

export type SimResponse =
  | { type: "progress"; stage: string; frac: number; surface?: Float32Array; compliance?: number; change?: number }
  | { type: "error"; message: string }
  | {
    type: "static";
    positions: Float32Array; disp: Float32Array; stress: Float32Array;
    peakStress: number; maxStress: number; maxDisp: number; mass: number; cubes: number; cubeSize: number; warnings: string[];
  }
  | {
    type: "optimised"; surface: Float32Array; keptShare: number; massBefore: number; massAfter: number;
    iterations: number; warnings: string[]; cubes: number; cubeSize: number;
  };
