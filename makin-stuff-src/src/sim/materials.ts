// Engineering properties for stress tests. Typical handbook values at room temperature; real parts vary,
// 3D prints especially (layer direction and infill), so the panel always shows the numbers it used.

import type { MaterialId } from "../model.ts";
import type { Material } from "./fe.ts";

export interface EngMaterial extends Material { id: string; label: string }

export const ENG_MATERIALS: EngMaterial[] = [
  { id: "al6061", label: "Aluminium 6061-T6", E: 69000, nu: 0.33, yield: 276, density: 2700 },
  { id: "steel", label: "Mild steel", E: 200000, nu: 0.29, yield: 250, density: 7850 },
  { id: "stainless", label: "Stainless steel 304", E: 193000, nu: 0.29, yield: 215, density: 8000 },
  { id: "brass", label: "Brass", E: 100000, nu: 0.34, yield: 200, density: 8500 },
  { id: "copper", label: "Copper", E: 117000, nu: 0.34, yield: 70, density: 8960 },
  { id: "titanium", label: "Titanium Ti-6Al-4V", E: 114000, nu: 0.34, yield: 880, density: 4430 },
  { id: "pla", label: "PLA (3D print)", E: 3500, nu: 0.36, yield: 50, density: 1240 },
  { id: "petg", label: "PETG (3D print)", E: 2100, nu: 0.38, yield: 45, density: 1270 },
  { id: "abs", label: "ABS", E: 2200, nu: 0.35, yield: 40, density: 1050 },
  { id: "nylon", label: "Nylon PA12", E: 1700, nu: 0.39, yield: 48, density: 1010 },
  { id: "resin", label: "Standard resin (SLA)", E: 2500, nu: 0.35, yield: 55, density: 1180 },
  { id: "carbon", label: "Carbon fibre (quasi-isotropic)", E: 70000, nu: 0.3, yield: 600, density: 1600 },
  { id: "softwood", label: "Softwood (pine), along grain", E: 9000, nu: 0.3, yield: 40, density: 500 },
  { id: "hardwood", label: "Hardwood (oak), along grain", E: 12000, nu: 0.3, yield: 50, density: 700 },
  { id: "plywood", label: "Plywood", E: 8000, nu: 0.3, yield: 30, density: 600 },
  { id: "glass", label: "Glass", E: 70000, nu: 0.22, yield: 40, density: 2500 },
  { id: "concrete", label: "Concrete (tension)", E: 30000, nu: 0.2, yield: 3, density: 2400 },
  { id: "stone", label: "Stone (marble, granite)", E: 50000, nu: 0.25, yield: 12, density: 2700 },
  { id: "rubber", label: "Rubber", E: 5, nu: 0.45, yield: 15, density: 1100 },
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
