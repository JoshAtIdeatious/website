// Loft cross-sections: from ellipses to rounded rectangles, flat-bottomed, tapered, cambered or twisted.
import type { LoftSection } from "../model.ts";

/**
 * True when a section's shape needs the general (spline) path. Plain, rotated or cambered ellipses use exact
 * ellipses instead (camber is dropped there: thin bent sections don't make valid solids).
 */
export function isFancy(s: LoftSection): boolean {
  return (s.n ?? 2) !== 2 || (s.nb ?? s.n ?? 2) !== 2 || (s.top ?? 1) !== 1 || (s.bottom ?? 1) !== 1;
}

/**
 * Closed outline of a section in its plane (not closed-repeated). Superellipse with separate exponents for the
 * upper (y > 0) and lower half, an optional narrower top (taper), camber (bends it like an aerofoil / sail),
 * and an in-plane rotation (angle of attack, twist).
 */
export function sectionPoints(s: LoftSection, count = 40): [number, number][] {
  // Exponents below 2 make near-cusps that break booleans, so clamp; use `bottom` taper for V shapes instead.
  const n = Math.max(2, s.n ?? 2), nb = Math.max(2, s.nb ?? n), top = s.top ?? 1, bottom = s.bottom ?? 1, camber = s.camber ?? 0;
  const rot = ((s.rot ?? 0) * Math.PI) / 180, cr = Math.cos(rot), sr = Math.sin(rot);
  const out: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    const t = (i / count) * Math.PI * 2;
    const c = Math.cos(t), sn = Math.sin(t);
    const e = sn >= 0 ? n : nb;
    let x = s.rx * Math.sign(c) * Math.abs(c) ** (2 / e);
    let y = s.ry * Math.sign(sn) * Math.abs(sn) ** (2 / e);
    if (y > 0) x *= 1 - (1 - top) * (y / s.ry);
    else x *= 1 - (1 - bottom) * (-y / s.ry);
    if (camber) y += camber * (1 - (x / s.rx) ** 2);
    out.push([s.cx + x * cr - y * sr, s.cy + x * sr + y * cr]);
  }
  return out;
}
