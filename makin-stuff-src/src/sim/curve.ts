// The material's stress–strain curve and where a test result sits on it. No DOM here.
//
// The curves are drawn from a few handbook numbers (stiffness, yield strength, ultimate strength, stretch at
// break). They show the typical shape for the material, not test data for a particular batch.

export type CurveKind =
  | "metal" // springy up to yield, then bends for good and hardens up to its ultimate strength
  | "plastic" // springy up to its tensile strength, then yields or breaks; how far it stretches varies widely
  | "brittle" // springy right up to breaking, with no warning
  | "none"; // not something a small-movement test can place on a curve (rubber)

export interface CurveInfo {
  kind: CurveKind;
  E: number; // MPa
  strength: number; // MPa: yield strength for metals, tensile strength for the rest
  ultimate?: number; // MPa, metals only
  breakStrain?: number; // stretch at break as a fraction, metals only
}

export type StressState = "elastic" | "permanent" | "failure" | "unknown";

export const STATE_LABEL: Record<StressState, string> = {
  elastic: "No permanent deformation expected",
  permanent: "Permanent deformation",
  failure: "Failure likely",
  unknown: "",
};

/** Which part of the curve a stress falls in. */
export function stateOf(stress: number, c: CurveInfo): StressState {
  if (c.kind === "none" || !(stress >= 0)) return "unknown";
  if (stress < c.strength) return "elastic";
  if (c.kind === "metal" && c.ultimate !== undefined && stress < c.ultimate) return "permanent";
  return "failure";
}

export interface Curve {
  solid: [number, number][]; // (strain, stress MPa): the part the handbook numbers pin down
  dashed: [number, number][]; // a continuation whose length is not known (plastics)
  maxStrain: number;
  maxStress: number;
}

/** Points of the typical curve. Metals: straight to yield, then a smooth rise that levels off at the ultimate strength by the break strain. */
export function curvePoints(c: CurveInfo): Curve | null {
  if (c.kind === "none" || !(c.E > 0) || !(c.strength > 0)) return null;
  const ey = c.strength / c.E;
  if (c.kind === "brittle") return { solid: [[0, 0], [ey, c.strength]], dashed: [], maxStrain: ey, maxStress: c.strength };
  if (c.kind === "plastic") return { solid: [[0, 0], [ey, c.strength]], dashed: [[ey, c.strength], [ey * 2.2, c.strength]], maxStrain: ey * 2.2, maxStress: c.strength };
  const su = Math.max(c.ultimate ?? c.strength, c.strength), eb = Math.max(c.breakStrain ?? ey * 10, ey * 2);
  const solid: [number, number][] = [[0, 0], [ey, c.strength]];
  const steps = 40;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    // levels off: 98% of the way from yield to ultimate by t = 1
    solid.push([ey + t * (eb - ey), c.strength + (su - c.strength) * (1 - Math.exp(-4 * t)) / (1 - Math.exp(-4))]);
  }
  return { solid, dashed: [], maxStrain: eb, maxStress: su };
}
