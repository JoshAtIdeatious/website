// Recorded "AI builds it" demos: a scripted, narrated, step-by-step build of an example design,
// played back live in the editor with pause / skip / stop. Always labelled as a recorded demo.
import type { Doc, MaterialId, SceneNode } from "./model.ts";
import { DEFAULT_GREY, cloneNode, findNode } from "./model.ts";
import { EXAMPLES } from "./examples.ts";

export interface DemoDef {
  id: string;
  prompt: string; // what the "user" asks for
  exampleId: string;
  intro: string;
  granularity: "feature" | "part";
}

export const DEMOS: DemoDef[] = [
  { id: "yacht", prompt: "Design a sailing yacht with curved sails", exampleId: "yacht", intro: "A small cruising yacht: a smooth lofted hull, pine deck, cabin, fin keel with a bulb, and a mast carrying a curved mainsail and jib.", granularity: "feature" },
  { id: "f1", prompt: "Model the outside of a Formula 1 car", exampleId: "f1", intro: "A 1:18 Formula 1 car body: lofted nose and sidepods, carbon-fibre wings and floor, a halo, suspension and four tyres.", granularity: "part" },
  { id: "stand", prompt: "Design a phone stand with a cable slot", exampleId: "stand", intro: "A phone stand: a weighted base, a back rest tilted 18°, and a lip to hold the phone, with room for a charging cable.", granularity: "feature" },
  { id: "gear", prompt: "Make a 24-tooth spur gear, module 2, with a keyed 8 mm bore", exampleId: "gear", intro: "A module-2 spur gear with 24 teeth: pitch diameter 48 mm. I'll add a hub, a keyed bore and lightening holes.", granularity: "feature" },
  { id: "knob", prompt: "Make a grippy control knob for a 6 mm D-shaft", exampleId: "knob", intro: "A 32 mm knob with grip ridges, a dished top for your finger, a pointer, and a D-shaped bore for a 6 mm shaft.", granularity: "feature" },
  { id: "flange", prompt: "Model a DN100 weld-neck pipe flange", exampleId: "flange", intro: "A DN100 weld-neck flange: tapered hub with a weld bevel, raised face with gasket serrations, and an 8-bolt circle.", granularity: "feature" },
  { id: "organiser", prompt: "Build a desk organiser with a pen cup, tray and card slot", exampleId: "organiser", intro: "A desk organiser: a hexagonal pen cup, a divided tray, and a slot for business cards, finished in satin wood.", granularity: "feature" },
  { id: "bridge", prompt: "Design a 48 m steel truss road bridge (1:100 model)", exampleId: "bridge", intro: "A 48 m Warren truss road bridge at 1:100: two trusses 6 m deep, a floor system, concrete deck, bracing, bearings and abutments.", granularity: "part" },
];

export interface DemoStep {
  say: string;
  /** Apply this step to the document (as one undoable change). Returns ids of what was added, for the grow animation. */
  apply: (doc: Doc) => string[];
  focus?: boolean;
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const baseName = (s: string) => s.replace(/\s*\d+[a-z]?$/i, "").replace(/\s*\((in|out)\)$/i, "").trim();
const plural = (s: string, n: number) => (n === 1 ? s : /[sxz]$|ch$|sh$/i.test(s) ? s + "es" : s + "s");

const MATERIAL_WORDS: Partial<Record<MaterialId, string>> = {
  brass: "a brass finish", steel: "a polished steel finish", aluminium: "brushed aluminium", wood: "a satin wood finish",
  rubber: "soft-touch rubber", gloss: "a glossy painted finish", pla: "a matte finish", resin: "clear resin",
};

/** Turn an example into narrated build steps. */
export function buildScript(def: DemoDef): { doc: Doc; steps: DemoStep[] } {
  const final = EXAMPLES.find((e) => e.id === def.exampleId)!.make();
  const steps: DemoStep[] = [];
  steps.push({ say: def.intro, apply: () => [] });

  for (const top of final.nodes) {
    if (def.granularity === "part" || top.kind !== "group") {
      steps.push({
        say: `${top.kind === "group" ? "Placing" : "Adding"} the ${lower(top.name)}.`,
        apply: (d) => { const c = cloneNode(top); d.nodes.push(c); return [c.id]; },
        focus: true,
      });
      continue;
    }
    // Group: start with its first child in plain grey, then add the rest in batches of similar features.
    const kids = top.children ?? [];
    const shell = cloneNode(top);
    shell.children = [];
    shell.color = DEFAULT_GREY;
    shell.material = "cast";
    const topId = shell.id;
    const batches: SceneNode[][] = [];
    for (const k of kids) {
      const last = batches[batches.length - 1];
      if (last && baseName(last[0].name) === baseName(k.name) && last[0].hole === k.hole && last[0].kind === k.kind) last.push(k);
      else batches.push([k]);
    }
    batches.forEach((batch, bi) => {
      const first = batch[0];
      const name = baseName(first.name) || first.name;
      const say = bi === 0
        ? `Starting with the ${lower(first.name)}.`
        : batch.length > 1
          ? `${first.hole ? "Cutting" : "Adding"} ${batch.length} ${lower(plural(name, batch.length))}.`
          : `${first.hole ? "Cutting the" : first.kind === "group" ? "Building the" : "Adding the"} ${lower(first.name)}.`;
      steps.push({
        say,
        apply: (d) => {
          if (bi === 0) { const s = cloneNode(shell); s.id = topId; d.nodes.push(s); }
          const g = findNode(d.nodes, topId)!;
          const added = batch.map((k) => cloneNode(k));
          g.children!.push(...added);
          return added.map((a) => a.id);
        },
        focus: bi === 0 || bi === 2,
      });
    });
    if (top.material !== "cast" || top.color !== DEFAULT_GREY) {
      steps.push({
        say: `Finishing it in ${MATERIAL_WORDS[top.material] ?? "its final material"}.`,
        apply: (d) => { const g = findNode(d.nodes, topId); if (g) { g.material = top.material; g.color = top.color; } return []; },
      });
    }
  }
  steps.push({ say: `Done. Click the part, then click again to explore and edit any feature. ⌘Z steps back through the build.`, apply: () => [], focus: true });
  return { doc: final, steps };
}

/** Scale a node's size parameters (for the grow-in animation). */
export function scaledParams(n: SceneNode, k: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, v] of Object.entries(n.params)) {
    out[key] = key === "sides" ? v : Math.max(0.05, Math.round(v * k * 1000) / 1000);
  }
  return out;
}
