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

Select a part and press **Simulate** (or T). Click the faces it's held by, then the faces that carry load
and give each a force in newtons. **Stress test** shows stress colours, the safety factor (strength ÷ peak
stress) and how far it moves. **Generative design** treats the part as the space to fill and finds the
stiffest shape using the share of material you choose; add the result as a mesh part (STL / 3MF).

It's a voxel solver (8-node cubes, multigrid-preconditioned conjugate gradients, SIMP with a sensitivity
filter), so treat results as good estimates for comparing designs. `npm test` checks it against beam theory.

## My parts

Drag a part from the view, or a row from the Design list, onto the shapes panel to save it under **My parts**.
Drag it back into any design: onto a face to add it to that part, or onto the ground as its own part.
Parts are kept in this browser; the back-up button saves them to a file to share or move.
