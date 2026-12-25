// The moving-parts simulation: rigid bodies, joints, gravity and contact, stepped by the Rapier physics engine.
// No DOM here, so it runs in the app and in the Node tests. Lengths come in as millimetres (the app's unit) and
// are simulated in metres, kilograms and seconds.

import type RAPIER_NS from "@dimforge/rapier3d-compat";
import { eigenSym3, massProps, quatFromColumns } from "./mass.ts";

type Rapier = typeof RAPIER_NS;
export type Vec3 = [number, number, number];

export interface MotionBody {
  id: string;
  tris: Float32Array; // the part's surface, world space, mm
  density: number; // kg/m³
  anchored: boolean; // fixed to the world
}

export type JointKind = "hinge" | "slider" | "weld" | "ball";

export interface MotionJoint {
  id: string;
  kind: JointKind;
  a: string; // a part
  b: string | null; // another part, or null for the world
  point: Vec3; // mm, world: where the joint is
  axis: Vec3; // hinge: the axis it turns about; slider: the direction it slides
  /** Drive: hinge in turns per minute, slider in mm per second (0 or absent = free to move). */
  motor?: number;
  /** Travel limits: hinge in degrees, slider in mm, measured from where it starts. */
  limits?: [number, number];
}

export interface MotionOptions {
  gravity: boolean;
  ground: boolean; // a floor at z = 0
  friction: number; // 0 (ice) to about 1 (rubber)
  bounce: number; // 0 (dead) to 1 (perfectly bouncy)
}

export const DEFAULT_OPTIONS: MotionOptions = { gravity: true, ground: true, friction: 0.5, bounce: 0.1 };

export interface BodyInfo { id: string; mass: number; anchored: boolean; com: Vec3 }

const MM = 0.001;
/** Physics step, seconds. Small, so stiff little mechanisms stay stable. */
export const STEP = 1 / 240;

/** The hardest a hand can pull on a part, as a multiple of the part's own weight. */
const GRAB_G = 4;

let rapierReady: Promise<Rapier> | null = null;
function loadRapier(): Promise<Rapier> {
  return (rapierReady ??= import("@dimforge/rapier3d-compat").then(async (m) => {
    const R = (m as any).default ?? m;
    await R.init();
    return R as Rapier;
  }));
}

export class MotionWorld {
  time = 0;
  readonly bodies: BodyInfo[] = [];
  readonly warnings: string[] = [];
  private world: RAPIER_NS.World;
  private handles = new Map<string, RAPIER_NS.RigidBody>();
  private grab: { body: RAPIER_NS.RigidBody; local: { x: number; y: number; z: number }; target: Vec3 } | null = null;

  static async create(bodies: MotionBody[], joints: MotionJoint[], opts: MotionOptions = DEFAULT_OPTIONS): Promise<MotionWorld> {
    return new MotionWorld(await loadRapier(), bodies, joints, opts);
  }

  private constructor(R: Rapier, bodies: MotionBody[], joints: MotionJoint[], opts: MotionOptions) {
    const world = (this.world = new R.World({ x: 0, y: 0, z: opts.gravity ? -9.81 : 0 }));
    world.timestep = STEP;
    world.numSolverIterations = 12; // jointed mechanisms need more than the default to stay tight
    // Closed loops of joints (a universal joint, a four-bar) need the inner solver run several times a step,
    // or a hard pull drags the joints apart and they stay apart.
    (world as any).numInternalPgsIterations = 8;
    if (opts.ground) {
      const ground = world.createRigidBody(R.RigidBodyDesc.fixed());
      world.createCollider(R.ColliderDesc.cuboid(50, 50, 0.5).setTranslation(0, 0, -0.5).setFriction(opts.friction).setRestitution(opts.bounce), ground);
    }
    // Parts joined into one mechanism (directly or through other parts) don't collide with each other: their
    // contact outlines have hollows filled in, so a fork and the block it straddles would always be "touching".
    // They still collide with the floor and with parts of other mechanisms. Each mechanism gets one of 15 groups.
    const mech = new Map<string, number>();
    {
      const parent = new Map<string, string>();
      const find = (x: string): string => { let r = x; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(x, r); return r; };
      for (const b of bodies) parent.set(b.id, b.id);
      for (const j of joints) if (j.b !== null && parent.has(j.a) && parent.has(j.b)) parent.set(find(j.a), find(j.b));
      const index = new Map<string, number>();
      for (const b of bodies) {
        const root = find(b.id);
        // A part with no joints stays in the shared group 0 and collides with everything
        const alone = !joints.some((j) => j.a === b.id || j.b === b.id);
        if (alone) { mech.set(b.id, 0); continue; }
        if (!index.has(root)) index.set(root, 1 + (index.size % 15));
        mech.set(b.id, index.get(root)!);
      }
    }
    for (const b of bodies) {
      const mp = massProps(b.tris);
      if (!(mp.volume > 0)) { this.warnings.push(`A part has no volume, so it was left out.`); continue; }
      const body = world.createRigidBody(b.anchored ? R.RigidBodyDesc.fixed() : R.RigidBodyDesc.dynamic().setLinearDamping(0.01).setAngularDamping(0.01).setCcdEnabled(true));
      // Contact shape: the part's convex outline (hollows and holes filled in), in metres
      const pts = new Float32Array(b.tris.length);
      for (let i = 0; i < pts.length; i++) pts[i] = b.tris[i] * MM;
      const desc = R.ColliderDesc.convexHull(pts);
      if (!desc) { this.warnings.push("A part is too flat or thin to collide with anything."); }
      else {
        // Mass, balance point and inertia come from the real shape, not from the convex outline
        const mass = mp.volume * 1e-9 * b.density;
        const e = eigenSym3(mp.inertia);
        const k = b.density * 1e-15; // mm⁵ of unit density → kg·m²
        const q = quatFromColumns(e.vectors);
        desc.setMassProperties(mass, { x: mp.com[0] * MM, y: mp.com[1] * MM, z: mp.com[2] * MM },
          { x: Math.max(e.values[0] * k, 1e-12), y: Math.max(e.values[1] * k, 1e-12), z: Math.max(e.values[2] * k, 1e-12) }, { x: q[0], y: q[1], z: q[2], w: q[3] });
        desc.setFriction(opts.friction).setRestitution(opts.bounce);
        // Membership: this part's group. Filter: every group but its own mechanism's (group 0 parts collide with all).
        const g = mech.get(b.id) ?? 0;
        desc.setCollisionGroups(((1 << g) << 16) | (g === 0 ? 0xffff : 0xffff & ~(1 << g)));
        world.createCollider(desc, body);
        this.bodies.push({ id: b.id, mass, anchored: b.anchored, com: mp.com });
      }
      this.handles.set(b.id, body);
    }
    let worldBody: RAPIER_NS.RigidBody | null = null;
    for (const j of joints) {
      const A = this.handles.get(j.a);
      const B = j.b === null ? (worldBody ??= world.createRigidBody(R.RigidBodyDesc.fixed())) : this.handles.get(j.b);
      if (!A || !B || A === B) { this.warnings.push("A joint's part is missing, so the joint was left out."); continue; }
      const p = { x: j.point[0] * MM, y: j.point[1] * MM, z: j.point[2] * MM };
      const l = Math.hypot(j.axis[0], j.axis[1], j.axis[2]) || 1;
      const ax = { x: j.axis[0] / l, y: j.axis[1] / l, z: j.axis[2] / l };
      const I = { x: 0, y: 0, z: 0, w: 1 };
      // Bodies start with no rotation and their shapes in world coordinates, so a world point is also each body's own point
      const data = j.kind === "hinge" ? R.JointData.revolute(p, p, ax)
        : j.kind === "slider" ? R.JointData.prismatic(p, p, ax)
        : j.kind === "ball" ? R.JointData.spherical(p, p)
        : R.JointData.fixed(p, I, p, I);
      const joint = world.createImpulseJoint(data, A, B, true) as any;
      joint.setContactsEnabled(false); // jointed parts overlap at the joint (a pin in its hole): don't let that fight the joint
      if (j.limits && (j.kind === "hinge" || j.kind === "slider")) {
        const s = j.kind === "hinge" ? Math.PI / 180 : MM;
        joint.setLimits(Math.min(j.limits[0], j.limits[1]) * s, Math.max(j.limits[0], j.limits[1]) * s);
      }
      if (j.motor && (j.kind === "hinge" || j.kind === "slider")) {
        const target = j.kind === "hinge" ? (j.motor * 2 * Math.PI) / 60 : j.motor * MM;
        joint.configureMotorVelocity(target, 1e6); // a strong drive: holds its speed against the load
      }
    }
  }

  /** Advance the simulation by `seconds` of its own time (in fixed small steps). */
  advance(seconds: number) {
    const n = Math.max(1, Math.round(seconds / STEP));
    for (let i = 0; i < n; i++) {
      if (this.grab) {
        // A firm spring from the grabbed point to the pointer, with damping, scaled to the part's mass
        const b = this.grab.body, m = b.mass() || 0.01;
        const pw = this.worldPoint(b, this.grab.local);
        const v = b.velocityAtPoint(pw);
        const k = m * 1500, c = m * 80;
        // The pull is capped (a hand, not a winch): an unlimited pull would drag joints apart
        let fx = k * (this.grab.target[0] * MM - pw.x), fy = k * (this.grab.target[1] * MM - pw.y), fz = k * (this.grab.target[2] * MM - pw.z);
        const f = Math.hypot(fx, fy, fz), cap = m * GRAB_G * 9.81;
        if (f > cap) { fx *= cap / f; fy *= cap / f; fz *= cap / f; }
        // Damping stays on top of the capped pull, so a long pull settles to a steady speed instead of spinning the part up
        let dx = -c * v.x, dy = -c * v.y, dz = -c * v.z;
        const dmp = Math.hypot(dx, dy, dz);
        if (dmp > 2 * cap) { dx *= (2 * cap) / dmp; dy *= (2 * cap) / dmp; dz *= (2 * cap) / dmp; }
        fx += dx; fy += dy; fz += dz;
        b.resetForces(true); b.resetTorques(true); // both: a force at a point also adds a turning force, which would otherwise pile up every step
        b.addForceAtPoint({ x: fx, y: fy, z: fz + (this.world.gravity.z ? m * 9.81 : 0) }, pw, true);
      }
      this.world.step();
      this.time += STEP;
    }
  }

  private worldPoint(b: RAPIER_NS.RigidBody, local: { x: number; y: number; z: number }) {
    const t = b.translation(), q = b.rotation();
    // rotate `local` by q, then translate
    const ix = q.w * local.x + q.y * local.z - q.z * local.y, iy = q.w * local.y + q.z * local.x - q.x * local.z, iz = q.w * local.z + q.x * local.y - q.y * local.x, iw = -q.x * local.x - q.y * local.y - q.z * local.z;
    return { x: ix * q.w + iw * -q.x + iy * -q.z - iz * -q.y + t.x, y: iy * q.w + iw * -q.y + iz * -q.x - ix * -q.z + t.y, z: iz * q.w + iw * -q.z + ix * -q.y - iy * -q.x + t.z };
  }

  /** How a part has moved since the start: a translation in mm and a rotation quaternion [x, y, z, w], about the world origin. */
  pose(id: string): { p: Vec3; q: [number, number, number, number] } | null {
    const b = this.handles.get(id);
    if (!b) return null;
    const t = b.translation(), q = b.rotation();
    return { p: [t.x / MM, t.y / MM, t.z / MM], q: [q.x, q.y, q.z, q.w] };
  }

  /** Speed of a part's balance point, mm/s, and its spin, turns per minute. */
  speed(id: string): { linear: number; spin: number } | null {
    const b = this.handles.get(id);
    if (!b) return null;
    const v = b.linvel(), w = b.angvel();
    return { linear: Math.hypot(v.x, v.y, v.z) / MM, spin: (Math.hypot(w.x, w.y, w.z) * 60) / (2 * Math.PI) };
  }

  /** Take hold of a part at a world point (mm) to pull it about; `dragTo` moves the hand, `release` lets go. */
  grabAt(id: string, point: Vec3): boolean {
    const b = this.handles.get(id);
    if (!b || b.isFixed()) return false;
    const t = b.translation(), q = b.rotation();
    const d = { x: point[0] * MM - t.x, y: point[1] * MM - t.y, z: point[2] * MM - t.z };
    // inverse rotation of d
    const c = { x: -q.x, y: -q.y, z: -q.z, w: q.w };
    const ix = c.w * d.x + c.y * d.z - c.z * d.y, iy = c.w * d.y + c.z * d.x - c.x * d.z, iz = c.w * d.z + c.x * d.y - c.y * d.x, iw = -c.x * d.x - c.y * d.y - c.z * d.z;
    const local = { x: ix * c.w + iw * -c.x + iy * -c.z - iz * -c.y, y: iy * c.w + iw * -c.y + iz * -c.x - ix * -c.z, z: iz * c.w + iw * -c.z + ix * -c.y - iy * -c.x };
    this.grab = { body: b, local, target: point };
    b.wakeUp();
    return true;
  }
  dragTo(point: Vec3) { if (this.grab) this.grab.target = point; }
  release() { if (this.grab) { this.grab.body.resetForces(true); this.grab.body.resetTorques(true); this.grab = null; } }

  free() { this.world.free(); }
}
