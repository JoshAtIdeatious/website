// The stress test's workings as plain text: a short version anyone can follow and a detailed one with every
// number and formula. No DOM here, so the tests can check that the figures shown agree with each other.

import type { Workings, StressPoint } from "./job.ts";
import { PEAK_SHARE } from "./job.ts";

export interface WorkingsContext {
  partName: string;
  materialLabel: string;
  strengthName: string; // "yield strength" or "tensile strength"
  strengthEdited: boolean; // the user typed their own strength
  caution?: string;
  requiredSf: number;
  detail: string; // Draft / Normal / Fine
}

/** A line of workings: a sentence, or a label with its value. */
export type Line = string | [label: string, value: string];
export interface Section { title: string; lines: Line[] }

export function fmtNum(v: number): string {
  if (!Number.isFinite(v)) return "–";
  const a = Math.abs(v);
  if (a === 0) return "0";
  if (a >= 100) return Math.round(v).toLocaleString("en-US");
  if (a >= 10) return v.toFixed(1);
  if (a >= 1) return v.toFixed(2);
  if (a >= 0.01) return v.toFixed(3);
  return v.toExponential(1);
}

export function fmtSf(sf: number): string {
  return !Number.isFinite(sf) ? "–" : sf >= 100 ? Math.round(sf).toLocaleString("en-US") : sf.toFixed(1);
}

export function fmtMass(kg: number): string {
  if (!(kg > 0)) return "–";
  return kg >= 1 ? `${fmtNum(kg)} kg` : `${fmtNum(kg * 1000)} g`;
}

const pct = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v) < 10 ? Math.abs(v).toFixed(1) : Math.round(Math.abs(v))}%`;
const vec = (v: ArrayLike<number>) => `(${fmtNum(v[0])}, ${fmtNum(v[1])}, ${fmtNum(v[2])})`;

export type Verdict = "ok" | "warn" | "bad";

export interface Assessment {
  /** The stress the safety factor is based on, MPa, and which of the three peaks it is. */
  stress: number;
  basis: "typical" | "away";
  point: StressPoint;
  strength: number;
  sf: number; // strength ÷ stress
  sfTypical: number;
  sfHotSpot: number | null; // from the highest cube away from held faces
  sfAnywhere: number; // from the highest cube of all
  /** How far the governing stress moved from the coarser grid to this one (fraction of this one), if checked. */
  gridShift: number | null;
  verdict: Verdict;
  headline: string;
}

const div = (strength: number, stress: number) => (stress > 0 ? strength / stress : Infinity);

/**
 * The safety factor and what to say about it. One place decides this, so the panel, the hover readout and the
 * workings always show the same figure.
 */
export function assess(w: Workings, requiredSf: number): Assessment {
  const strength = w.material.yield;
  const typical = w.stress.typicalPeak, away = w.stress.maxAwayFromHeld;
  // Judge by the highest cube that isn't next to a held face (a rigid hold makes artificial spikes there);
  // never by less than the typical peak.
  const useAway = !!away && away.value > typical.value;
  const point = useAway ? away! : typical;
  const sf = div(strength, point.value);
  const gc = w.gridCheck;
  const coarse = gc ? (useAway ? gc.maxAwayFromHeld : gc.typicalPeak) : null;
  const gridShift = coarse !== null && coarse !== undefined && point.value > 0 ? (point.value - coarse) / point.value : null;
  const need = Math.max(1, requiredSf);
  const verdict: Verdict = sf < 1 ? "bad" : sf < need ? "warn" : "ok";
  const headline = !Number.isFinite(sf) ? "No stress to judge."
    : sf < 1 ? "Stress is above the material's strength under this load."
    : sf < need ? `Below the safety factor you asked for (${fmtSf(need)}).`
    : `Meets the safety factor you asked for (${fmtSf(need)}) under this load.`;
  return {
    stress: point.value, basis: useAway ? "away" : "typical", point, strength, sf,
    sfTypical: div(strength, typical.value), sfHotSpot: away ? div(strength, away.value) : null, sfAnywhere: div(strength, w.stress.max.value),
    gridShift, verdict, headline,
  };
}

/** Things the test cannot know or does not model. Shown every time. */
export const LIMITS: string[] = [
  "It only knows the forces you typed in. It does not know what the part is for, so it cannot tell you whether those forces are the right ones.",
  "The load is steady and applied once. Knocks, drops, vibration and loads repeated thousands of times (fatigue) can break a part at much lower stress.",
  "Held faces are fixed perfectly rigidly. Real bolts, glue and clamps give a little, and can be the weak point themselves.",
  "The part is built from small cubes. Stress right at sharp inside corners, small holes, thin walls and curved or sloped surfaces is only roughly captured.",
  "Movements are assumed small and the material springy (linear). Buckling of thin or slender parts is not checked.",
  "The material is assumed flawless and the same in every direction, with typical handbook properties. Your actual material may differ.",
  "The part's own weight is not included.",
];

/** Above this change between the coarse and the fine grid, the stress is called rough. */
export const GRID_ROUGH = 0.2;

export function gridNote(shift: number): string {
  const s = Math.abs(shift);
  return s > GRID_ROUGH ? "The stress is still changing a lot as the grid gets finer. That usually means a sharp corner, a small feature or the edge of a held face sets it. Treat the safety factor as rough, and try Fine detail."
    : s > 0.08 ? `The stress moved by ${Math.round(s * 100)}% between grids. Allow for about that much error in the safety factor.`
    : "The stress changed little between grids, so the grid is fine enough for this part.";
}

const criterionName = (w: Workings) => (w.criterion === "maxPrincipal" ? "largest pulling stress (maximum principal stress)" : "von Mises stress");

function tensorLines(p: StressPoint): Line[] {
  const [xx, yy, zz, yz, xz, xy] = p.tensor;
  return [
    ["Where", `x ${fmtNum(p.position[0])}, y ${fmtNum(p.position[1])}, z ${fmtNum(p.position[2])} mm`],
    ["Normal stresses σx, σy, σz", `${fmtNum(xx)}, ${fmtNum(yy)}, ${fmtNum(zz)} MPa`],
    ["Shear stresses τyz, τxz, τxy", `${fmtNum(yz)}, ${fmtNum(xz)}, ${fmtNum(xy)} MPa`],
    ["Principal stresses σ1, σ2, σ3", `${fmtNum(p.principal[0])}, ${fmtNum(p.principal[1])}, ${fmtNum(p.principal[2])} MPa`],
    ["Von Mises stress", `√( ½[(σx−σy)² + (σy−σz)² + (σz−σx)²] + 3[τyz² + τxz² + τxy²] ) = ${fmtNum(p.vonMises)} MPa`],
  ];
}

export function buildWorkings(w: Workings, ctx: WorkingsContext): { simple: Section[]; detailed: Section[]; assessment: Assessment } {
  const a = assess(w, ctx.requiredSf);
  const m = w.material;
  const total = w.loads.reduce((s, l) => [s[0] + l.force[0], s[1] + l.force[1], s[2] + l.force[2]], [0, 0, 0]);
  const basisText = a.basis === "away" ? "the highest-stressed cube away from the held faces" : `the level that ${(PEAK_SHARE * 100).toFixed(1)}% of the part stays under`;
  const c = w.checks;
  const appliedMag = Math.hypot(...c.applied);
  const imbalance = appliedMag > 0 ? Math.hypot(c.applied[0] + c.reaction[0], c.applied[1] + c.reaction[1], c.applied[2] + c.reaction[2]) / appliedMag : 0;
  const energyGap = c.work > 0 ? Math.abs(c.strainEnergy - c.work) / c.work : 0;
  const gc = w.gridCheck;

  const loadLines: Line[] = w.loads.map((l, i) => [
    w.loads.length > 1 ? `Load ${i + 1}` : "Load",
    `${fmtNum(l.magnitude)} N (the weight of about ${fmtNum(l.magnitude / 9.81)} kg), direction ${vec(l.force.map((f) => (l.magnitude ? f / l.magnitude : 0)))}, spread over a face of ${fmtNum(l.area)} mm² (average pressure ${fmtNum(l.area > 0 ? l.magnitude / l.area : NaN)} MPa)`,
  ]);

  const trust: Line[] = [
    ["Force balance", `the held faces push back with ${fmtNum(Math.hypot(...c.reaction))} N against ${fmtNum(appliedMag)} N applied (out by ${(imbalance * 100).toFixed(2)}%)`],
  ];
  if (gc && a.gridShift !== null) {
    const coarse = a.basis === "away" ? gc.maxAwayFromHeld! : gc.typicalPeak;
    trust.push(["Grid check", `with a quarter as many cubes the stress was ${fmtNum(coarse)} MPa; now ${fmtNum(a.stress)} MPa (${pct(a.gridShift * 100)}). Movement went from ${fmtNum(gc.maxDisp)} to ${fmtNum(w.maxDisp)} mm.`]);
    trust.push(gridNote(a.gridShift));
  } else {
    trust.push("No grid check was run for this test (the part has too few cubes at this detail).");
  }
  if (!w.solver.converged) trust.push("The solver did not fully settle. Treat the numbers as rough.");

  const simple: Section[] = [
    {
      title: "The answer in one line",
      lines: [
        `Safety factor = ${ctx.strengthName} of the material ÷ highest stress in the part`,
        `= ${fmtNum(a.strength)} MPa ÷ ${fmtNum(a.stress)} MPa = ${fmtSf(a.sf)}`,
        a.headline,
        "A safety factor of 1 means the stress just reaches the material's strength. How much more than 1 you need depends on what the part is for, and the test does not know that. You set the number to aim for.",
      ],
    },
    {
      title: "What went in",
      lines: [
        ["Part", ctx.partName],
        ["Material", `${ctx.materialLabel}: ${ctx.strengthName} ${fmtNum(m.yield)} MPa${ctx.strengthEdited ? " (your value)" : " (typical handbook value)"}, stiffness ${fmtNum(m.E / 1000)} GPa`],
        ["Held", `${w.heldFaces} face${w.heldFaces === 1 ? "" : "s"}, fixed rigidly`],
        ...loadLines,
        ["Safety factor to aim for", fmtSf(Math.max(1, ctx.requiredSf))],
      ],
    },
    {
      title: "What came out",
      lines: [
        ["Highest stress", `${fmtNum(a.stress)} MPa (${basisText})`],
        ["Safety factor", `${fmtNum(a.strength)} ÷ ${fmtNum(a.stress)} = ${fmtSf(a.sf)}`],
        ["Moves at most", `${fmtNum(w.maxDisp)} mm`],
        ["Mass", fmtMass(w.mass)],
      ],
    },
    { title: "How far to trust it", lines: [...trust, ...(ctx.caution ? [ctx.caution] : [])] },
    { title: "What this test does not know", lines: LIMITS },
  ];

  const lam = (m.E * m.nu) / ((1 + m.nu) * (1 - 2 * m.nu)), G = m.E / (2 * (1 + m.nu));
  const detailed: Section[] = [
    {
      title: "1. Inputs",
      lines: [
        ["Part", ctx.partName],
        ["Material", ctx.materialLabel],
        ["Young's modulus E", `${fmtNum(m.E)} MPa`],
        ["Poisson's ratio ν", String(m.nu)],
        [`Strength (${ctx.strengthName})`, `${fmtNum(m.yield)} MPa${ctx.strengthEdited ? " (your value)" : ""}`],
        ["Density ρ", `${fmtNum(m.density)} kg/m³`],
        ["Judged by", criterionName(w)],
        ...w.loads.map((l, i): Line => [`Load ${i + 1} force (x, y, z)`, `${vec(l.force)} N, size ${fmtNum(l.magnitude)} N, face area ${fmtNum(l.area)} mm²`]),
        ["Total force (x, y, z)", `${vec(total)} N`],
        ["Detail", ctx.detail],
      ],
    },
    {
      title: "2. Method",
      lines: [
        "Linear static finite-element analysis. The part is filled with equal cubes (8-node hexahedral elements, trilinear shape functions, 2 × 2 × 2 Gauss integration). Units: mm, N, MPa.",
        "Solve K·u = f for the movement u of every grid point, where K is the stiffness of all the cubes together and f the applied forces. Held points have u = 0.",
        ["Material law (Hooke, isotropic)", `σ = D·ε with λ = Eν / ((1+ν)(1−2ν)) = ${fmtNum(lam)} MPa and shear modulus G = E / (2(1+ν)) = ${fmtNum(G)} MPa`],
        "Strain ε comes from the slopes of u inside each cube. Stress is worked out at the eight corners of each cube, and the cube is given the highest of the eight.",
      ],
    },
    {
      title: "3. Grid",
      lines: [
        ["Cube size h", `${fmtNum(w.grid.h)} mm`],
        ["Grid", `${w.grid.nx} × ${w.grid.ny} × ${w.grid.nz} cubes, ${w.grid.cubes.toLocaleString("en-US")} of them inside the part`],
        ["Grid points", `${w.grid.points.toLocaleString("en-US")}, of which ${w.heldPoints.toLocaleString("en-US")} are held`],
        ["Unknowns", `${w.grid.unknowns.toLocaleString("en-US")} (three movements per free point)`],
        ["Volume", `part ${fmtNum(w.grid.partVolume)} mm³, cubes ${fmtNum(w.grid.gridVolume)} mm³ (${pct((w.grid.gridVolume / w.grid.partVolume - 1) * 100)})`],
      ],
    },
    {
      title: "4. Holds and loads on the grid",
      lines: [
        `Held: every grid point within ${fmtNum(0.75 * w.grid.h)} mm (¾ of a cube) of a held face is fixed in x, y and z.`,
        ...w.loads.map((l, i): Line => [`Load ${i + 1}`, `shared equally between ${l.nodes.toLocaleString("en-US")} grid points on the face: ${vec(l.force.map((f) => f / l.nodes))} N each`]),
      ],
    },
    {
      title: "5. Solving",
      lines: [
        ["Solver", "conjugate gradients with a multigrid preconditioner"],
        ["Steps taken", String(w.solver.iterations)],
        ["Stops when", `|f − K·u| ÷ |f| < ${w.solver.tolerance.toExponential(0)}`],
        ["Settled", w.solver.converged ? "yes" : "no"],
      ],
    },
    {
      title: "6. Checks on the solution",
      lines: [
        "These are worked out from the answer itself, not taken from the solver.",
        ["Leftover force", `|f − K·u| ÷ |f| = ${c.residual.toExponential(1)} (0 would be exact)`],
        ["Applied force (x, y, z)", `${vec(c.applied)} N`],
        ["Reaction at held points (x, y, z)", `${vec(c.reaction)} N`],
        ["Balance", `applied + reaction is out by ${(imbalance * 100).toFixed(3)}% of the applied force`],
        ["Work done by the loads ½·u·f", `${fmtNum(c.work)} N·mm`],
        ["Energy stored in the part ½·u·K·u", `${fmtNum(c.strainEnergy)} N·mm (differs by ${(energyGap * 100).toFixed(3)}%)`],
      ],
    },
    {
      title: "7. Stress",
      lines: [
        ["Level that " + (PEAK_SHARE * 100).toFixed(1) + "% of cubes stay under", `${fmtNum(w.stress.typicalPeak.value)} MPa (${w.stress.pointsAboveTypical.toLocaleString("en-US")} grid points are above it)`],
        ["Highest cube away from held faces", w.stress.maxAwayFromHeld ? `${fmtNum(w.stress.maxAwayFromHeld.value)} MPa (leaves out cubes within ${w.heldLayers} cubes of a held face)` : "none: every cube is next to a held face"],
        ["Highest cube anywhere", `${fmtNum(w.stress.max.value)} MPa`],
        `The safety factor uses ${basisText}. Cubes right next to a held face are left out because a perfectly rigid hold creates stress spikes there that grow without limit as the grid gets finer.`,
        "Stress state at the point that sets the safety factor:",
        ...tensorLines(a.point),
        ["Judged by", `${criterionName(w)} = ${fmtNum(a.point.value)} MPa`],
      ],
    },
    {
      title: "8. Safety factor",
      lines: [
        ["Safety factor", `${fmtNum(a.strength)} MPa ÷ ${fmtNum(a.stress)} MPa = ${fmtSf(a.sf)}`],
        ["Using the " + (PEAK_SHARE * 100).toFixed(1) + "% level instead", `${fmtNum(a.strength)} ÷ ${fmtNum(w.stress.typicalPeak.value)} = ${fmtSf(a.sfTypical)}`],
        ["Using the highest cube anywhere instead", `${fmtNum(a.strength)} ÷ ${fmtNum(w.stress.max.value)} = ${fmtSf(a.sfAnywhere)}`],
        ["Safety factor to aim for", fmtSf(Math.max(1, ctx.requiredSf))],
        a.headline,
      ],
    },
    {
      title: "9. Movement and mass",
      lines: [
        ["Largest movement of any grid point", `${fmtNum(w.maxDisp)} mm`],
        ["Mass", `volume × density = ${fmtNum(w.grid.partVolume)} mm³ × ${fmtNum(m.density)} kg/m³ = ${fmtMass(w.mass)}`],
      ],
    },
    {
      title: "10. Grid check",
      lines: gc ? [
        ["Coarser grid", `${gc.cubes.toLocaleString("en-US")} cubes of ${fmtNum(gc.h)} mm`],
        ["Level that " + (PEAK_SHARE * 100).toFixed(1) + "% stay under", `${fmtNum(gc.typicalPeak)} MPa then, ${fmtNum(w.stress.typicalPeak.value)} MPa now (${pct((w.stress.typicalPeak.value / gc.typicalPeak - 1) * 100)})`],
        ...(gc.maxAwayFromHeld !== null && w.stress.maxAwayFromHeld ? [["Highest cube away from held faces", `${fmtNum(gc.maxAwayFromHeld)} MPa then, ${fmtNum(w.stress.maxAwayFromHeld.value)} MPa now (${pct((w.stress.maxAwayFromHeld.value / gc.maxAwayFromHeld - 1) * 100)})`] as Line] : []),
        ["Largest movement", `${fmtNum(gc.maxDisp)} mm then, ${fmtNum(w.maxDisp)} mm now (${pct((w.maxDisp / gc.maxDisp - 1) * 100)})`],
        "If a number keeps changing as the grid gets finer, it has not settled and should be treated as rough.",
      ] : ["Not run for this test."],
    },
    { title: "11. Limits", lines: [...LIMITS, ...(ctx.caution ? [ctx.caution] : [])] },
  ];
  return { simple, detailed, assessment: a };
}

/** The workings as plain text, for copying out. */
export function workingsText(sections: Section[]): string {
  return sections.map((s) => [s.title, ...s.lines.map((l) => (typeof l === "string" ? `  ${l}` : `  ${l[0]}: ${l[1]}`))].join("\n")).join("\n\n");
}
