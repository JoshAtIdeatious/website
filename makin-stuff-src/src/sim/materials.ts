// Engineering properties for stress tests. Typical handbook values at room temperature; real parts vary,
// 3D prints especially (layer direction and infill), so the panel always shows the numbers it used.

import type { MaterialId } from "../model.ts";
import type { Material } from "./fe.ts";
import type { CurveKind } from "./curve.ts";

export interface EngMaterial extends Material {
  id: string; label: string;
  /** What the strength number is: where a ductile material starts to bend for good, or where a brittle one breaks. */
  strengthName: "yield strength" | "tensile strength";
  /** Something the user should know before trusting a safety factor for this material. */
  caution?: string;
  /** How its stress–strain curve goes (see curve.ts). */
  curve: CurveKind;
  ultimate?: number; // ultimate tensile strength, MPa (metals)
  breakStrain?: number; // stretch at break as a fraction (metals)
}

const PRINT = "3D prints are weaker between layers (often by a third to a half) and with low infill. Plastics also soften with heat and slowly sag under a constant load.";
const GRAIN = "Wood is many times weaker across the grain than along it. This test uses the along-grain strength everywhere, so it only holds where the stress runs along the grain.";
const BRITTLE = "Brittle: it cracks without warning, and real strength varies a lot from piece to piece. Judged by the largest pulling stress; crushing is not checked. Use a large safety factor.";

// Strength is yield strength for metals (0.2% offset) and tensile strength for the rest. Glass, concrete and stone
// (far stronger squashed than pulled) are judged by their largest pulling (principal) stress; everything else by
// von Mises stress, which also counts squashing and shear.
export const ENG_MATERIALS: EngMaterial[] = [
  { id: "al6061", curve: "metal", ultimate: 310, breakStrain: 0.12, label: "Aluminium 6061-T6", E: 69000, nu: 0.33, yield: 276, density: 2700, strengthName: "yield strength" },
  { id: "steel", curve: "metal", ultimate: 400, breakStrain: 0.2, label: "Mild steel", E: 200000, nu: 0.29, yield: 250, density: 7850, strengthName: "yield strength" },
  { id: "stainless", curve: "metal", ultimate: 505, breakStrain: 0.4, label: "Stainless steel 304", E: 193000, nu: 0.29, yield: 215, density: 8000, strengthName: "yield strength" },
  { id: "brass", curve: "metal", ultimate: 350, breakStrain: 0.3, label: "Brass", E: 100000, nu: 0.34, yield: 200, density: 8500, strengthName: "yield strength", caution: "Brass strength depends heavily on the alloy and how hard it has been worked (roughly 100 to 400 MPa). Set the strength for your grade." },
  { id: "copper", curve: "metal", ultimate: 220, breakStrain: 0.45, label: "Copper", E: 117000, nu: 0.34, yield: 70, density: 8960, strengthName: "yield strength", caution: "This is soft (annealed) copper. Hard-drawn copper is several times stronger." },
  { id: "titanium", curve: "metal", ultimate: 950, breakStrain: 0.14, label: "Titanium Ti-6Al-4V", E: 114000, nu: 0.34, yield: 880, density: 4430, strengthName: "yield strength" },
  { id: "pla", curve: "brittle", label: "PLA (3D print)", E: 3500, nu: 0.36, yield: 50, density: 1240, strengthName: "tensile strength", caution: PRINT },
  { id: "petg", curve: "plastic", label: "PETG (3D print)", E: 2100, nu: 0.38, yield: 45, density: 1270, strengthName: "tensile strength", caution: PRINT },
  { id: "abs", curve: "plastic", label: "ABS", E: 2200, nu: 0.35, yield: 40, density: 1050, strengthName: "tensile strength", caution: PRINT },
  { id: "nylon", curve: "plastic", label: "Nylon PA12", E: 1700, nu: 0.39, yield: 48, density: 1010, strengthName: "tensile strength", caution: PRINT },
  { id: "resin", curve: "brittle", label: "Standard resin (SLA)", E: 2500, nu: 0.35, yield: 55, density: 1180, strengthName: "tensile strength", caution: "Standard resin is brittle and its strength depends on curing. Plastics also soften with heat and slowly sag under a constant load." },
  { id: "carbon", curve: "brittle", label: "Carbon fibre (quasi-isotropic)", E: 50000, nu: 0.3, yield: 600, density: 1600, strengthName: "tensile strength", caution: "Carbon fibre strength depends on the layup and direction. It is weaker when squashed than when pulled, and much weaker through its thickness and between layers. Treat this as a rough guide only." },
  { id: "softwood", curve: "brittle", label: "Softwood (pine), along grain", E: 9000, nu: 0.3, yield: 40, density: 500, strengthName: "tensile strength", caution: GRAIN },
  { id: "hardwood", curve: "brittle", label: "Hardwood (oak), along grain", E: 12000, nu: 0.3, yield: 50, density: 700, strengthName: "tensile strength", caution: GRAIN },
  { id: "plywood", curve: "brittle", label: "Plywood", E: 8000, nu: 0.3, yield: 30, density: 600, strengthName: "tensile strength", caution: "Plywood is weak between its layers and its strength depends on the grade. Treat this as a rough guide only." },
  { id: "glass", curve: "brittle", label: "Glass", E: 70000, nu: 0.22, yield: 40, density: 2500, strengthName: "tensile strength", criterion: "maxPrincipal", caution: BRITTLE + " 40 MPa is a short-term breaking figure for ordinary glass; under a lasting load it can fail at well under half of that." },
  { id: "concrete", curve: "brittle", label: "Concrete (tension)", E: 30000, nu: 0.2, yield: 3, density: 2400, strengthName: "tensile strength", criterion: "maxPrincipal", caution: BRITTLE },
  { id: "stone", curve: "brittle", label: "Stone (marble, granite)", E: 50000, nu: 0.25, yield: 12, density: 2700, strengthName: "tensile strength", criterion: "maxPrincipal", caution: BRITTLE },
  { id: "rubber", curve: "none", label: "Rubber", E: 5, nu: 0.45, yield: 15, density: 1100, strengthName: "tensile strength", caution: "Rubber stretches far more than this small-movement method can follow. Stress and movement here are a rough guide only." },
];

const BY_APPEARANCE: Partial<Record<MaterialId, string>> = {
  aluminium: "al6061", brushed: "al6061", cast: "al6061",
  steel: "steel", rust: "steel", brass: "brass", copper: "copper", gold: "brass",
  pla: "pla", gloss: "abs", resin: "resin", carbon: "carbon", glass: "glass", rubber: "rubber",
  pine: "softwood", wood: "softwood", bamboo: "softwood", oak: "hardwood", walnut: "hardwood", cherry: "hardwood", teak: "hardwood", maple: "hardwood",
  plywood: "plywood", concrete: "concrete", terrazzo: "concrete", marble: "stone", blackmarble: "stone", granite: "stone",
};

/** The engineering material that best matches a part's look (fabrics and leathers fall back to PLA). */
export function engFor(appearance: MaterialId): EngMaterial {
  const id = BY_APPEARANCE[appearance] ?? "pla";
  return ENG_MATERIALS.find((m) => m.id === id)!;
}

export function engById(id: string): EngMaterial {
  return ENG_MATERIALS.find((m) => m.id === id) ?? ENG_MATERIALS[0];
}
