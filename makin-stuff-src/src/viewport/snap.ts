import * as THREE from "three";

export type SnapKind = "end" | "mid" | "center" | "edge";
export interface SnapHit {
  point: THREE.Vector3;
  kind: SnapKind;
}

export interface SnapSource {
  /** Edge polylines as segment pairs (xyz xyz …) in the object's local frame. */
  lines: Float32Array;
  /** [firstPoint, pointCount] per edge, or null to treat every segment as its own edge. */
  groups: Uint32Array | null;
  matrix: THREE.Matrix4;
}

export const SNAP_LABELS: Record<SnapKind, string> = {
  end: "Endpoint",
  mid: "Midpoint",
  center: "Center",
  edge: "On edge",
};

/**
 * Snap targets taken from the model's real edges: endpoints (corners), edge midpoints,
 * centres of circular edges, and the nearest point along any edge.
 * Built once when a drag starts, then queried on every pointer move.
 */
export class SnapSet {
  private points: { p: THREE.Vector3; kind: SnapKind }[] = [];
  private segs: Float32Array;

  constructor(sources: SnapSource[]) {
    const seen = new Set<string>();
    const segs: number[] = [];
    const key = (v: THREE.Vector3) => `${Math.round(v.x * 1e3)},${Math.round(v.y * 1e3)},${Math.round(v.z * 1e3)}`;
    const add = (p: THREE.Vector3, kind: SnapKind) => {
      const k = kind[0] + key(p);
      if (seen.has(k)) return;
      seen.add(k);
      this.points.push({ p, kind });
    };
    for (const src of sources) {
      const L = src.lines;
      const nPts = L.length / 3;
      if (nPts > 200000) continue; // very dense imported meshes: skip rather than stall
      const P = (i: number) => new THREE.Vector3(L[i * 3], L[i * 3 + 1], L[i * 3 + 2]).applyMatrix4(src.matrix);
      const world: THREE.Vector3[] = [];
      for (let i = 0; i < nPts; i++) world.push(P(i));
      for (const v of world) segs.push(v.x, v.y, v.z);
      const ranges: [number, number][] = [];
      if (src.groups && src.groups.length) {
        for (let g = 0; g < src.groups.length; g += 2) ranges.push([src.groups[g], src.groups[g + 1]]);
      } else {
        for (let i = 0; i < nPts; i += 2) ranges.push([i, 2]);
      }
      for (const [start, count] of ranges) {
        if (count < 2) continue;
        const first = world[start], last = world[start + count - 1];
        let length = 0;
        for (let i = start; i < start + count; i += 2) length += world[i].distanceTo(world[i + 1]);
        if (length < 1e-6) continue;
        const closed = first.distanceTo(last) < Math.max(1e-4, length * 1e-4);
        if (closed) {
          // Circle or closed curve: its centre is the useful point.
          const c = new THREE.Vector3();
          let n = 0;
          for (let i = start; i < start + count; i += 2) { c.add(world[i]); n++; }
          add(c.divideScalar(n), "center");
          continue;
        }
        add(first.clone(), "end");
        add(last.clone(), "end");
        // Midpoint by arc length
        let acc = 0;
        for (let i = start; i < start + count; i += 2) {
          const a = world[i], b = world[i + 1];
          const l = a.distanceTo(b);
          if (acc + l >= length / 2) {
            add(a.clone().lerp(b, (length / 2 - acc) / l), "mid");
            break;
          }
          acc += l;
        }
        // Arcs that aren't closed still have a centre worth snapping to.
        if (count > 6) {
          const mid = this.points[this.points.length - 1]?.p;
          if (mid) {
            const c = circleCentre(first, mid, last);
            if (c) add(c, "center");
          }
        }
      }
    }
    this.segs = Float32Array.from(segs);
  }

  /** Points (corners, midpoints, centres) catch within `radius` px; edges only when the cursor is right on them. */
  /**
   * `visible(p)` says whether a point can actually be seen (not hidden behind geometry); hidden
   * candidates are skipped so the snap never jumps to something on the far side of a part.
   */
  query(ray: THREE.Ray, camera: THREE.Camera, width: number, height: number, mx: number, my: number, radius = 10, edgeRadius = 4, visible: (p: THREE.Vector3) => boolean = () => true): SnapHit | null {
    const toScreen = (p: THREE.Vector3) => {
      const v = p.clone().project(camera);
      if (v.z > 1 || v.z < -1) return null;
      return [((v.x + 1) / 2) * width, ((1 - v.y) / 2) * height];
    };
    const near: { hit: SnapHit; score: number }[] = [];
    for (const c of this.points) {
      const s = toScreen(c.p);
      if (!s) continue;
      const d = Math.hypot(s[0] - mx, s[1] - my);
      if (d > radius) continue;
      near.push({ hit: { point: c.p.clone(), kind: c.kind }, score: d + (c.kind === "mid" ? 2 : 0) }); // corners and centres win ties
    }
    near.sort((a, b) => a.score - b.score);
    for (const n of near.slice(0, 6)) if (visible(n.hit.point)) return n.hit;
    // Nearest point along any edge
    const S = this.segs;
    const A = new THREE.Vector3(), B = new THREE.Vector3(), d1 = new THREE.Vector3(), r = new THREE.Vector3(), q = new THREE.Vector3();
    const u = ray.direction;
    const edges: { p: THREE.Vector3; d: number }[] = [];
    for (let i = 0; i < S.length; i += 6) {
      A.set(S[i], S[i + 1], S[i + 2]);
      B.set(S[i + 3], S[i + 4], S[i + 5]);
      d1.subVectors(B, A);
      r.subVectors(A, ray.origin);
      const a = d1.dot(d1), b = d1.dot(u), c = d1.dot(r), f = u.dot(r);
      const denom = a - b * b;
      let s = denom > 1e-9 ? (b * f - c) / denom : 0;
      s = Math.min(1, Math.max(0, s));
      q.copy(A).addScaledVector(d1, s);
      const sc = toScreen(q);
      if (!sc) continue;
      const d = Math.hypot(sc[0] - mx, sc[1] - my);
      if (d < edgeRadius) edges.push({ p: q.clone(), d });
    }
    edges.sort((a, b) => a.d - b.d);
    for (const e of edges.slice(0, 4)) if (visible(e.p)) return { point: e.p, kind: "edge" };
    return null;
  }
}

function circleCentre(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): THREE.Vector3 | null {
  const ab = b.clone().sub(a), ac = c.clone().sub(a);
  const n = ab.clone().cross(ac);
  const nn = n.lengthSq();
  if (nn < 1e-10) return null; // straight edge
  const t1 = n.clone().cross(ab).multiplyScalar(ac.lengthSq());
  const t2 = ac.clone().cross(n).multiplyScalar(ab.lengthSq());
  return a.clone().add(t1.add(t2).divideScalar(2 * nn));
}

/** Small HTML marker that shows what we're snapping to. */
export class SnapMarker {
  private el: HTMLDivElement;
  constructor(host: HTMLElement) {
    this.el = document.createElement("div");
    this.el.className = "snap-marker";
    this.el.innerHTML = `<span class="snap-glyph"></span><span class="snap-text"></span>`;
    host.appendChild(this.el);
  }
  show(hit: SnapHit, camera: THREE.Camera, canvas: HTMLCanvasElement) {
    const v = hit.point.clone().project(camera);
    this.el.style.display = "flex";
    this.el.style.left = `${((v.x + 1) / 2) * canvas.clientWidth}px`;
    this.el.style.top = `${((1 - v.y) / 2) * canvas.clientHeight}px`;
    this.el.dataset.kind = hit.kind;
    (this.el.lastChild as HTMLElement).textContent = SNAP_LABELS[hit.kind];
  }
  hide() {
    this.el.style.display = "none";
  }
}
