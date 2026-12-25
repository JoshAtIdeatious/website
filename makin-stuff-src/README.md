# Makin' Stuff

A browser-based 3D CAD tool. Design with shapes, holes, groups and sketches, then export
**STEP** (exact solids for other CAD programs) or **STL / 3MF** (for 3D printing).

## Run it

Double-click **Makin' Stuff** in Applications (or find it with Spotlight). It opens in your browser;
the little background server quits by itself a few minutes after you close the tab.

After changing the code, rebuild the app with `npm run app` and copy `Makin' Stuff.app` into Applications.
For development with live reload: `npm run dev`, then open http://localhost:5190.

## How it works

- **Geometry kernel:** OpenCascade (via [replicad](https://replicad.xyz)) runs in a web worker, so
  every body is a true B-rep solid. That's what makes STEP export exact.
- **Modelling:** Tinkercad-style. Shapes are *solid* or *hole*; grouping fuses solids and cuts holes.
  Every shape stays editable (the model is parametric).
- **Viewer:** three.js with physically based materials, a generated studio environment, soft shadows,
  and ambient occlusion in Photo mode.

| Folder | What's there |
| --- | --- |
| `src/model.ts` | Document model, shape definitions and defaults |
| `src/kernel/` | Solid building (`build.ts`), worker and client |
| `src/viewport/` | Rendering, materials, grid, gizmo, sketch tool |
| `src/io/` | STL / 3MF writers, mesh importers |
| `src/app.ts` | UI panels, actions, shortcuts, import/export, My parts tab |
| `src/sim/` | Simulate: voxel FEA solver and topology optimisation (`fe.ts`), meshing (`voxel.ts`), worker, panel |
| `src/catalog/` | My parts: the user's own catalog, stored in IndexedDB |

## Simulate (stress test and generative design)

Select a part and press **Simulate** (or T). Click the faces it's held by (as many as you like), press **Next: loaded faces**, then click the faces that carry load
and give each a force in newtons. **Stress test** shows stress colours, the safety factor and how far it moves. **Generative design** treats the part as the space to fill and finds the
stiffest shape using the share of material you choose; add the result as a mesh part (STL / 3MF).

It's a voxel solver (8-node cubes, multigrid-preconditioned conjugate gradients, SIMP with a sensitivity
filter). `npm test` checks it against textbook answers; `node --experimental-strip-types scripts/bench-sim.ts`
prints the accuracy table below.

### How the stress test gets its numbers

- **Grid.** The part is filled with equal cubes. A cube cut by the surface is softened by the share of it
  inside the part (`voxelizeFill`), so the grid has the part's real volume and stiffness.
- **Loads.** A force is spread as an even pressure over the picked face, shared between grid points by the
  exact area of face in each cube (`faceShares`). Held faces are fixed rigidly.
- **Stress.** Averaged at grid points from the cubes around them (`nodalStress`). Ductile materials are judged
  by von Mises stress; glass, concrete and stone by their largest pulling stress.
- **Safety factor** = strength ÷ the highest stress more than 3 cubes from a held face (`assess`). The edge of a
  rigid hold gives a spike that never settles, so it's left out and reported separately. The user sets the
  safety factor to aim for; the test can't know what the part is for.
- **Status.** "No permanent deformation expected", "Permanent deformation" (metals between yield and ultimate)
  or "Failure likely", with the result marked on the material's typical stress–strain curve (`curve.ts`).
- **Advanced details** in the panel shows the workings in a Simple and a Detailed form (`workings.ts`), with a
  second, coarser solve to show how much the answer depends on the grid.

Measured against closed-form answers (stress used for the safety factor, at about 25k / 100k / 250k cubes):

| Case | Draft | Normal | Fine |
| --- | --- | --- | --- |
| Bar in tension | +3% | +4% | +10% |
| Cantilever, end load | −2% | −2% | −1% |
| Cantilever turned 30° (stepped sides) | −5% | −9% | −8% |
| Plate with a hole (Kt ≈ 2.5) | −6% | +12% | +5% |

Deflection is within 2% on all of these. Minus means the safety factor shown is too high.

Known weak spots (the panel warns about each): walls under about 4 cubes thick read low (up to −30% at
1–2 cubes); a part held by a hole, or a force put on a hole, can read 2–3 times too low beside the hole, because
a real pin presses on one side only; and stress right at a held face is not judged.

## Motion

**Simulate → Motion** makes the design move: pick the parts that stay still, join the others, press Play, and
drag parts about while it runs. Joints are added by clicking where the part moves: a hole or pin for a hinge, a
flat face or shaft for a slider. **Find joints** hinges every pin it finds sitting in a hole, and holes lined up
for a shaft. Hinges and sliders can be driven by a motor.

- `src/motion/world.ts`: rigid bodies, joints, gravity and contact on the Rapier physics engine (loaded only when
  Play is pressed). Mass, balance point and inertia come from each part's real shape and material
  (`mass.ts`); parts collide by their convex outline, so hollows and holes count as filled.
- `src/motion/fit.ts`: finds round faces and their axes, and pairs of parts that share one.
- Fixed parts, joints and settings are saved in the design as a named test (`doc.tests`).
- `scripts/test-motion.ts` (part of `npm test`) checks free fall (½gt²), a pendulum's period (within 1% of
  theory), a motor's speed, a slider and a part at rest.

It shows how a mechanism moves. It is not a source of exact forces or speeds: friction is a typical guess, parts
are perfectly rigid, and contact uses simplified shapes.

**Examples → Simulation demo** opens a ready-made design with two saved tests to try: a car-style universal joint
turned by a motor (set Motor to 0 to turn it by hand; four hinges; its output shaft speed matches theory in `scripts/test-motion.ts`) and a plate on two
blocks to stress test. Changing the material while a stress result is showing runs the test again.

Parts joined into one mechanism don't collide with each other (their contact outlines have hollows filled in, so
a fork and what it straddles would always touch); they still collide with the floor and with other mechanisms.

## Saved tests

Every stress test that is run and every motion setup is saved with the design (`doc.tests`) and shown as a tab
above the view: "FEA 1", "Motion 1" and so on. Clicking a tab sets the test up as it was and runs it again; the
× deletes it. A stress test remembers its part, material, target, and each held and loaded face (as a side of
the part or a point on the face). Running again on the same part updates the test; **New test** in the results
starts a separate one.

## Design with AI

The AI panel builds in the open design with the app's own tools (`src/ai/tools.ts`), and can run a stress test on
what it built (`run_stress_test`) and set up and play a motion test (`run_motion_test`). Both are saved as tabs
above the view, so "design me X and show me a test" ends with the demos one click away.

- **Claude** (the user's own API key): the full brief and every tool.
- **Free model in the browser** (`src/ai/browser-model.ts`, WebLLM on WebGPU): one button, a one-off download
  (2 GB or 5 GB), no account and nothing to install. Uses simple mode, with the tools described in words.
- **Other free options** (`src/ai/openai.ts`, any OpenAI-style service: Ollama or LM Studio on the user's own
  computer, or OpenRouter / Groq free tiers): "simple mode" (`src/ai/simple.ts`). That is a short step-by-step
  playbook with worked examples, basic shapes only, every tool call checked with a message saying what to fix,
  and an automatic design check when the model stops.

`node --experimental-strip-types scripts/test-ai.ts` checks that path (including that the playbook's own examples
build cleanly). `scripts/bench-ai.ts` scores a model on ten requests, easy to hard; see the top of that file.
Scores so far (one run each, ten requests, so treat them as rough):

| Model | Passed |
| --- | --- |
| Mac's built-in on-device model (macOS 27, text bridge), before the forgiving tools | 1 of 10 |
| Llama 3.2 3B (Ollama), before the forgiving tools | 0 of 10 |
| Llama 3.2 3B (Ollama), with them | 5 of 10 |
| Qwen2.5-Coder 7B (Ollama), with them | 6 of 10 (7 with the hexagon size the script now expects) |

| Qwen2.5-Coder 3B in the browser (the "Small" free model), first six requests only | 4 of 6 |

Passes are mostly the plain plates, boxes and spacers; brackets and multi-part designs mostly fail. The free models are told to decline real products and curved shapes (a skateboard, say) rather than build a
blocky stand-in, and the app writes the "built" summary itself.

## My parts

Drag a part from the view, or a row from the Design list, onto the shapes panel to save it under **My parts**.
Drag it back into any design: onto a face to add it to that part, or onto the ground as its own part.
Parts are kept in this browser; the back-up button saves them to a file to share or move.
