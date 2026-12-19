import * as THREE from "three";
import type { MaterialId } from "../model.ts";

const cache = new Map<string, THREE.MeshPhysicalMaterial>();

/** Clean accent colours for highlights; we pick whichever contrasts most with the part. */
const ACCENTS = ["#2f7bff", "#ff8a1f", "#e0409a", "#12b3a0", "#8a5cff", "#f2b705"];

/** A stylish highlight colour that stands out against `color` (blue on greys, orange on blues…). */
export function contrastAccent(color: string): string {
  const c = new THREE.Color(color);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  if (hsl.s < 0.18) return hsl.l > 0.25 ? ACCENTS[0] : "#5b9bff"; // greys, whites, blacks
  let best = ACCENTS[0], bestD = -1;
  for (const a of ACCENTS) {
    const ah = { h: 0, s: 0, l: 0 };
    new THREE.Color(a).getHSL(ah);
    const d = Math.min(Math.abs(ah.h - hsl.h), 1 - Math.abs(ah.h - hsl.h));
    if (d > bestD) { bestD = d; best = a; }
  }
  return best;
}

export function surfaceMaterial(id: MaterialId, color: string, hole: boolean, selected: boolean): THREE.MeshPhysicalMaterial {
  const key = `${id}|${color}|${hole}|${selected}`;
  let m = cache.get(key);
  if (m) return m;
  m = hole ? holeMaterial() : buildMaterial(id, color);
  if (selected) {
    m.emissive = new THREE.Color(contrastAccent(color));
    // Light parts need only a hint of tint (edges and handles carry the highlight); darker parts need more.
    const lum = new THREE.Color(color).getHSL({ h: 0, s: 0, l: 0 }).l;
    m.emissiveIntensity = hole ? 0.25 : ["aluminium", "steel", "brass"].includes(id) ? 0.06 : lum > 0.6 ? 0.05 : 0.14;
  }
  cache.set(key, m);
  return m;
}

function holeMaterial() {
  return new THREE.MeshPhysicalMaterial({
    color: "#8e99a8",
    roughness: 0.35,
    metalness: 0,
    transparent: true,
    opacity: 0.32,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

function buildMaterial(id: MaterialId, color: string, small = false): THREE.MeshPhysicalMaterial {
  const c = new THREE.Color(color);
  const sc = SCANS[id];
  if (sc) return scanned(id, sc, c, small);
  switch (id) {
    case "copper":
      return new THREE.MeshPhysicalMaterial({ color: c, metalness: 1, roughness: 0.22 });
    case "gold":
      return new THREE.MeshPhysicalMaterial({ color: c, metalness: 1, roughness: 0.16 });
    case "gloss":
      return new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.22, clearcoat: 0.9, clearcoatRoughness: 0.06, specularIntensity: 0.6 });
    case "glass":
      // Clear glass: no tint of its own, sharp reflections, real refraction and a touch of dispersion (colour fringes)
      return new THREE.MeshPhysicalMaterial({
        color: c, roughness: 0.0, metalness: 0, transmission: 1, thickness: 12, ior: 1.52, dispersion: 0.5,
        attenuationColor: c, attenuationDistance: 400, specularIntensity: 1, specularColor: new THREE.Color("#ffffff"),
        envMapIntensity: 1.2,
      });
    case "resin":
      return new THREE.MeshPhysicalMaterial({
        color: c, roughness: 0.03, transmission: 1, thickness: 10, ior: 1.5, dispersion: 0.35,
        attenuationColor: c, attenuationDistance: 35, specularIntensity: 1, clearcoat: 0.6, clearcoatRoughness: 0.02,
      });
    case "aluminium":
      return new THREE.MeshPhysicalMaterial({ color: c, metalness: 1, roughness: 0.34 });
    case "steel":
      return new THREE.MeshPhysicalMaterial({ color: c, metalness: 1, roughness: 0.14 });
    case "brass":
      return new THREE.MeshPhysicalMaterial({ color: c, metalness: 1, roughness: 0.24 });
    case "rubber":
      return grain(new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.88, sheen: 0.4, sheenRoughness: 0.8, sheenColor: new THREE.Color("#555") }));
    case "wood":
      return new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.6, clearcoat: 0.35, clearcoatRoughness: 0.35 });
    case "pine":
      return pine(new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.55, clearcoat: 0.25, clearcoatRoughness: 0.45, specularIntensity: 0.5 }));
    case "brushed":
      return brushed(new THREE.MeshPhysicalMaterial({ color: c, metalness: 1, roughness: 0.3 }));
    case "carbon":
      return carbon(new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.05, specularIntensity: 0.6 }));
    case "cast":
      return grain(new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.72, specularIntensity: 0.4, sheen: 0.12, sheenRoughness: 0.8, sheenColor: new THREE.Color("#dfe3ea") }));
    case "pla":
    default:
      return new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.58, sheen: 0.25, sheenRoughness: 0.6, sheenColor: c.clone().lerp(new THREE.Color("#fff"), 0.5), specularIntensity: 0.45 });
  }
}

export const edgeMaterial = new THREE.LineBasicMaterial({ color: "#1b2330", transparent: true, opacity: 0.55 });
export const edgeMaterialSelected = new THREE.LineBasicMaterial({ color: "#2f6bff", transparent: true, opacity: 0.95 });
const selectedEdgeCache = new Map<string, THREE.LineBasicMaterial>();
/** Selection edge colour that contrasts with the part's own colour. */
export function edgeMaterialFor(partColor: string): THREE.LineBasicMaterial {
  const accent = contrastAccent(partColor);
  let m = selectedEdgeCache.get(accent);
  if (!m) { m = new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: 0.95 }); selectedEdgeCache.set(accent, m); }
  return m;
}
export const edgeMaterialHole = new THREE.LineBasicMaterial({ color: "#5d6878", transparent: true, opacity: 0.6 });

/** A photo-studio style environment: soft top light, key and fill softboxes, gradient walls. */
/**
 * A procedural HDR photo studio, like the lighting domes rendering programs use:
 *  - a soft cyclorama (dark floor, mid-grey walls, lighter ceiling),
 *  - a large overhead softbox, two tall key strips and a big cool fill panel,
 *  - thin rim strips behind the subject and a small warm kicker,
 *  - every light brighter in the middle with feathered edges (real softbox falloff),
 *  - two dark "flags" that add contrast so reflections have shape.
 * Everything is analytic in the shader, so it is smooth at any resolution; values above 1 act as HDR.
 */
export type EnvPreset = "studio" | "dark" | "outdoor";

/**
 * Image-based lighting, like a KeyShot HDRI: what shiny surfaces reflect and glass refracts. Built procedurally
 * (no downloads) as an HDR dome with crisp-edged softboxes and strip lights, so gloss paint, chrome and glass show
 * clean, readable highlights and edge lines.
 *  - studio: light cyclorama, big overhead softbox, tall strip lights, rim lights, a floor and horizon.
 *  - dark: black studio with a few hard-edged panels: high-contrast reflections that define every curve.
 *  - outdoor: sky with a sun, soft clouds, horizon haze and ground.
 * Rendered at 1024 px so reflections stay sharp on polished surfaces.
 */
export function studioEnvironment(renderer: THREE.WebGLRenderer, preset: EnvPreset = "studio"): THREE.Texture {
  const env = new THREE.Scene();
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(50, 256, 128),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: { uPreset: { value: preset === "dark" ? 1 : preset === "outdoor" ? 2 : 0 } },
      vertexShader: `varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `
        varying vec3 vP;
        uniform int uPreset;
        // Rectangular softbox: centre direction, half-extents (tangent units), edge feather, internal falloff.
        float softbox(vec3 d, vec3 c, vec3 up, vec2 hs, float feather) {
          c = normalize(c);
          float w = dot(d, c);
          if (w <= 0.0) return 0.0;
          vec3 u = normalize(cross(up, c));
          vec3 v = cross(c, u);
          vec2 p = vec2(dot(d, u), dot(d, v)) / w;
          vec2 q = abs(p) / hs;
          float edge = (1.0 - smoothstep(1.0 - feather, 1.0 + feather, q.x)) * (1.0 - smoothstep(1.0 - feather, 1.0 + feather, q.y));
          float falloff = 1.0 - 0.35 * dot(q, q) / 2.0;
          return edge * max(falloff, 0.0);
        }
        float disc(vec3 d, vec3 c, float radius, float feather) {
          float a = acos(clamp(dot(d, normalize(c)), -1.0, 1.0));
          return 1.0 - smoothstep(radius - feather, radius + feather, a);
        }
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
        }
        float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * noise(p); p *= 2.03; a *= 0.5; } return s; }
        void main() {
          vec3 d = normalize(vP);
          float h = d.z;
          vec3 Z = vec3(0.0, 0.0, 1.0), X = vec3(1.0, 0.0, 0.0);
          vec3 col;
          if (uPreset == 2) {
            // Outdoor: sky gradient, sun, clouds, horizon haze, ground
            vec3 zen = vec3(0.16, 0.36, 0.78), hor = vec3(0.78, 0.86, 0.95);
            col = mix(hor, zen, pow(max(h, 0.0), 0.55));
            vec2 cp = d.xy / max(h + 0.12, 0.05) * 1.6;
            float cl = smoothstep(0.52, 0.8, fbm(cp + 3.0)) * smoothstep(0.02, 0.25, h);
            col = mix(col, vec3(1.05, 1.05, 1.08), cl * 0.85);
            vec3 sunDir = normalize(vec3(-0.55, -0.45, 0.62));
            col += vec3(60.0, 54.0, 44.0) * disc(d, sunDir, 0.02, 0.006);
            col += vec3(1.2, 1.0, 0.75) * pow(max(dot(d, sunDir), 0.0), 18.0);
            // Pale paving: slabs with fine joints and a little variation
            vec2 gp = d.xy / max(-h, 0.04) * 3.0;
            vec2 cell = fract(gp) - 0.5;
            float joint = smoothstep(0.47, 0.5, max(abs(cell.x), abs(cell.y)));
            float slab = 0.9 + 0.2 * hash(floor(gp)) + 0.08 * fbm(gp * 4.0);
            vec3 ground = vec3(0.42, 0.41, 0.39) * slab * (1.0 - 0.35 * joint * smoothstep(-0.02, -0.3, h));
            col = h < 0.0 ? mix(hor * 0.9, ground, smoothstep(0.0, -0.08, h)) : col;
            col += vec3(0.25, 0.28, 0.32) * exp(-abs(h) * 22.0);
          } else if (uPreset == 1) {
            // Dark studio: near-black room, hard-edged panels
            col = mix(vec3(0.018), vec3(0.035, 0.036, 0.04), smoothstep(-0.3, 0.6, h));
            col += vec3(0.04) * exp(-abs(h) * 16.0);
            col += vec3(5.0) * softbox(d, vec3(0.0, 0.2, 1.0), X, vec2(0.7, 0.35), 0.03);             // overhead panel
            col += vec3(9.0, 8.8, 8.5) * softbox(d, vec3(-1.0, -0.55, 0.25), Z, vec2(0.07, 0.75), 0.05); // tall strip left
            col += vec3(8.0, 8.1, 8.5) * softbox(d, vec3(1.0, -0.35, 0.2), Z, vec2(0.07, 0.75), 0.05);  // tall strip right
            col += vec3(6.0) * softbox(d, vec3(0.3, 1.0, 0.35), Z, vec2(0.5, 0.05), 0.05);               // rim bar behind
            col += vec3(2.4) * softbox(d, vec3(-0.2, -1.0, 0.1), Z, vec2(0.35, 0.12), 0.06);             // low front fill
            col += vec3(14.0) * disc(d, vec3(-0.35, -0.6, 0.72), 0.02, 0.006);
          } else {
            // Light studio (cyclorama)
            vec3 floorC = vec3(0.2, 0.2, 0.21), wall = vec3(0.5, 0.51, 0.53), ceil = vec3(0.72, 0.73, 0.76);
            col = h < 0.0 ? mix(wall * 0.85, floorC, smoothstep(0.0, -0.4, h)) : mix(wall, ceil, smoothstep(0.1, 0.9, h));
            col += vec3(0.08) * exp(-abs(h) * 18.0);                                                     // horizon line
            col += vec3(2.6, 2.6, 2.65) * softbox(d, vec3(0.0, 0.0, 1.0), X, vec2(0.9, 0.9), 0.06);    // big overhead
            col += vec3(1.3, 1.3, 1.35) * softbox(d, vec3(-1.0, 0.1, 0.25), Z, vec2(0.6, 0.45), 0.1);  // side panel
            col += vec3(0.9, 0.95, 1.05) * softbox(d, vec3(0.2, -1.0, 0.3), Z, vec2(0.7, 0.4), 0.1);   // front panel
            col += vec3(8.0, 7.7, 7.2) * softbox(d, vec3(-0.75, -0.9, 0.55), Z, vec2(0.1, 0.6), 0.05);  // key strip
            col += vec3(4.5, 4.4, 4.2) * softbox(d, vec3(-1.0, -0.35, 0.35), Z, vec2(0.06, 0.55), 0.05);
            col += vec3(1.1, 1.2, 1.35) * softbox(d, vec3(1.0, -0.8, 0.25), Z, vec2(0.45, 0.35), 0.1);  // cool fill
            col += vec3(6.5, 6.6, 7.0) * softbox(d, vec3(0.55, 1.0, 0.3), Z, vec2(0.035, 0.65), 0.05);  // rim strips
            col += vec3(5.5, 5.5, 5.8) * softbox(d, vec3(-0.7, 1.0, 0.2), Z, vec2(0.03, 0.6), 0.05);
            col += vec3(2.2, 1.7, 1.2) * softbox(d, vec3(0.2, 1.0, -0.05), Z, vec2(0.18, 0.06), 0.1);  // warm kicker
            // a row of small ceiling lights: tiny sparkling highlights on polished surfaces
            for (int i = 0; i < 5; i++) col += vec3(10.0) * disc(d, vec3(-0.6 + 0.3 * float(i), 0.45, 0.85), 0.012, 0.005);
            col *= 1.0 - 0.7 * softbox(d, vec3(1.0, 0.25, 0.15), Z, vec2(0.25, 0.5), 0.2);               // flags
            col *= 1.0 - 0.5 * softbox(d, vec3(-0.1, -1.0, -0.1), Z, vec2(0.6, 0.15), 0.25);
          }
          gl_FragColor = vec4(col, 1.0);
        }`,
    }),
  );
  env.add(dome);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const tex = pmrem.fromScene(env, 0.0, 0.1, 100, { size: 1024 }).texture;
  pmrem.dispose();
  dome.geometry.dispose();
  (dome.material as THREE.Material).dispose();
  return tex;
}

/**
 * Detailed porous surface (cast resin / fine concrete), generated in the shader from object-space position:
 * no UVs needed, crisp at any zoom, fixed to the part as it moves. Layers (all in millimetres):
 *  - large soft mottling of colour and sheen,
 *  - medium grain,
 *  - cellular pores at two sizes (crisp pits with darker, rougher insides),
 *  - very fine grit for a tactile tooth.
 * Each layer fades out on its own before it gets smaller than a pixel, so nothing shimmers.
 */
function grain(m: THREE.MeshPhysicalMaterial): THREE.MeshPhysicalMaterial {
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vObjPos;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvObjPos = position;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vObjPos;
vec3 gHash3(vec3 p) {
  p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
  return fract(sin(p) * 43758.5453123);
}
float gNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = gHash3(i).x, b = gHash3(i + vec3(1,0,0)).x, c = gHash3(i + vec3(0,1,0)).x, d = gHash3(i + vec3(1,1,0)).x;
  float e = gHash3(i + vec3(0,0,1)).x, f1 = gHash3(i + vec3(1,0,1)).x, g = gHash3(i + vec3(0,1,1)).x, h = gHash3(i + vec3(1,1,1)).x;
  return mix(mix(mix(a, b, u.x), mix(c, d, u.x), u.y), mix(mix(e, f1, u.x), mix(g, h, u.x), u.y), u.z);
}
// Distance to the nearest randomly placed pore centre (cellular / Worley noise), plus that pore's random size.
vec2 gCells(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  float best = 8.0, size = 0.0;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 o = vec3(float(x), float(y), float(z));
    vec3 h = gHash3(i + o);
    vec3 r = o + h - f;
    float d = dot(r, r);
    if (d < best) { best = d; size = h.z; }
  }
  return vec2(sqrt(best), size);
}
float gFade(float freq) { return 1.0 - smoothstep(0.25, 0.9, length(fwidth(vObjPos * freq))); }
// Surface height in mm-ish units (negative = pits). Also returns how "pitted" this point is in .y
vec2 gSurface(vec3 p) {
  float fm = gFade(1.4), fp = gFade(2.2), fs = gFade(5.5), fg = gFade(22.0);
  float h = 0.0;
  h += (gNoise(p * 1.4) - 0.5) * 0.35 * fm;                         // medium grain
  vec2 c1 = gCells(p * 2.2);                                          // pores (~0.2–0.4 mm)
  float pore1 = (1.0 - smoothstep(0.08, 0.14 + c1.y * 0.12, c1.x)) * step(0.45, c1.y);
  vec2 c2 = gCells(p * 5.5 + 17.0);                                   // micro pores
  float pore2 = (1.0 - smoothstep(0.06, 0.12 + c2.y * 0.08, c2.x)) * step(0.35, c2.y);
  h -= pore1 * 0.9 * fp + pore2 * 0.45 * fs;
  h += (gNoise(p * 22.0) - 0.5) * 0.12 * fg + (gNoise(p * 47.0) - 0.5) * 0.05 * gFade(47.0); // fine grit
  return vec2(h, max(pore1 * fp, pore2 * fs * 0.7));
}
vec3 gPerturb(vec3 surf_pos, vec3 surf_norm, vec2 dHdxy, float faceDirection) {
  vec3 vSigmaX = normalize(dFdx(surf_pos)), vSigmaY = normalize(dFdy(surf_pos));
  vec3 vN = surf_norm;
  vec3 R1 = cross(vSigmaY, vN), R2 = cross(vN, vSigmaX);
  float fDet = dot(vSigmaX, R1) * faceDirection;
  vec3 vGrad = sign(fDet) * (dHdxy.x * R1 + dHdxy.y * R2);
  return normalize(abs(fDet) * surf_norm - vGrad);
}`)
      .replace("#include <color_fragment>", `#include <color_fragment>
vec2 gS = gSurface(vObjPos);
{
  float mottle = gNoise(vObjPos * 0.18) * 0.6 + gNoise(vObjPos * 0.5) * 0.4;
  float grit = gNoise(vObjPos * 22.0) * gFade(22.0);
  vec3 base = diffuseColor.rgb * (0.9 + mottle * 0.16) * (0.96 + grit * 0.07);
  diffuseColor.rgb = mix(base, base * 0.42, gS.y);               // darker pore interiors
}`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
roughnessFactor = clamp(roughnessFactor + gS.y * 0.15 - (gNoise(vObjPos * 0.3) - 0.5) * 0.12, 0.35, 1.0);`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
normal = gPerturb(-vViewPosition, normal, vec2(dFdx(gS.x), dFdy(gS.x)) * 0.12, faceDirection);`);
  };
  m.customProgramCacheKey = () => "grain-v2";
  return m;
}

/** Small rendered previews of each material (real PBR on a sphere, in the same studio light). */
/**
 * Sphere previews of each material. Returned at once for generated materials; scanned ones arrive through
 * `onReady` as soon as their small preview textures have loaded.
 */
export function materialThumbnails(ids: MaterialId[], colorFor: (id: MaterialId) => string, size = 96, onReady?: (id: MaterialId, url: string) => void): Record<string, string> {
  const scans = ids.filter((id) => SCANS[id]);
  if (scans.length && onReady) {
    Promise.all(scans.map((id) => loadScan(id, true).ready)).then(() => {
      const late = materialThumbnails(scans, colorFor, size);
      for (const id of scans) onReady(id, late[id]);
    }).catch(() => { /* offline: keep the placeholders */ });
    ids = ids.filter((id) => !SCANS[id]);
  }
  const r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  r.setPixelRatio(2);
  r.setSize(size, size);
  r.toneMapping = THREE.NeutralToneMapping;
  const scene = new THREE.Scene();
  scene.environment = studioEnvironment(r);
  const key = new THREE.DirectionalLight("#ffffff", 1.4);
  key.position.set(-2, -3, 4);
  scene.add(key, new THREE.HemisphereLight("#ffffff", "#8890a0", 0.25));
  const cam = new THREE.PerspectiveCamera(24, 1, 1, 500);
  cam.up.set(0, 0, 1);
  cam.position.set(0, -60, 22);
  cam.lookAt(0, 0, 0);
  const geo = new THREE.SphereGeometry(10, 96, 64);
  const out: Record<string, string> = {};
  for (const id of scans) if (onReady) out[id] = placeholderThumb(colorFor(id));
  for (const id of ids) {
    const mesh = new THREE.Mesh(geo, buildMaterial(id, colorFor(id), true));
    scene.add(mesh);
    r.render(scene, cam);
    out[id] = r.domElement.toDataURL("image/png");
    scene.remove(mesh);
    (mesh.material as THREE.Material).dispose();
  }
  geo.dispose();
  r.dispose();
  r.forceContextLoss();
  return out;
}

// Shared GLSL helpers for the procedural materials (object-space, millimetres).
const PROC_COMMON = `
varying vec3 vObjPos;
vec3 pHash3(vec3 p) {
  p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
  return fract(sin(p) * 43758.5453123);
}
float pNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = pHash3(i).x, b = pHash3(i + vec3(1,0,0)).x, c = pHash3(i + vec3(0,1,0)).x, d = pHash3(i + vec3(1,1,0)).x;
  float e = pHash3(i + vec3(0,0,1)).x, f1 = pHash3(i + vec3(1,0,1)).x, g = pHash3(i + vec3(0,1,1)).x, h = pHash3(i + vec3(1,1,1)).x;
  return mix(mix(mix(a, b, u.x), mix(c, d, u.x), u.y), mix(mix(e, f1, u.x), mix(g, h, u.x), u.y), u.z);
}
float pFbm(vec3 p) { return pNoise(p) * 0.5 + pNoise(p * 2.03 + 11.0) * 0.28 + pNoise(p * 4.1 + 23.0) * 0.14 + pNoise(p * 8.3 + 5.0) * 0.08; }
float pFade(vec3 scale) { return 1.0 - smoothstep(0.3, 1.0, length(fwidth(vObjPos * scale))); }
vec3 pPerturb(vec3 surf_pos, vec3 surf_norm, vec2 dHdxy, float faceDirection) {
  vec3 vSigmaX = normalize(dFdx(surf_pos)), vSigmaY = normalize(dFdy(surf_pos));
  vec3 R1 = cross(vSigmaY, surf_norm), R2 = cross(surf_norm, vSigmaX);
  float fDet = dot(vSigmaX, R1) * faceDirection;
  vec3 vGrad = sign(fDet) * (dHdxy.x * R1 + dHdxy.y * R2);
  return normalize(abs(fDet) * surf_norm - vGrad);
}`;

function withObjPos(shader: THREE.WebGLProgramParametersWithUniforms) {
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", "#include <common>\nvarying vec3 vObjPos;\nvarying vec3 vObjNormal;")
    .replace("#include <begin_vertex>", "#include <begin_vertex>\nvObjPos = position;\nvObjNormal = normal;");
  shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec3 vObjNormal;\n" + PROC_COMMON);
}

/**
 * Pine: grain runs along the part's X axis. Growth rings around a pith line far off to one side (so faces show
 * flowing "cathedral" figure), warped by low-frequency noise; dark latewood bands, fine fibres, rare knots.
 */
function pine(m: THREE.MeshPhysicalMaterial): THREE.MeshPhysicalMaterial {
  m.onBeforeCompile = (shader) => {
    withObjPos(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <color_fragment>", `#include <color_fragment>
vec3 wp = vObjPos;
// Knots: rare, swirl the rings around them
vec3 kc = floor(wp / vec3(90.0, 60.0, 60.0));
vec3 kh = pHash3(kc);
vec3 knot = (kc + vec3(kh.x, 0.5, 0.5)) * vec3(90.0, 60.0, 60.0);
float kd = length((wp - knot) * vec3(0.55, 1.0, 1.0));
float knotAmt = step(0.72, kh.y) * (1.0 - smoothstep(2.0, 9.0, kd));
vec2 q = wp.yz + vec2(140.0, -95.0);                       // pith far away: long flowing figure
float warp = pFbm(vec3(wp.x * 0.012, wp.y * 0.05, wp.z * 0.05)) * 9.0 + pNoise(vec3(wp.x * 0.05, wp.yz * 0.2)) * 1.2;
float r = length(q) + warp - knotAmt * 6.0 / max(kd, 1.0);
float rings = fract(r * 0.42);                             // ~2.4 mm growth rings
float late = smoothstep(0.62, 0.9, rings) * (1.0 - smoothstep(0.93, 1.0, rings));
float fib = pNoise(vec3(wp.x * 0.9, wp.y * 26.0, wp.z * 26.0)) * pFade(vec3(0.9, 26.0, 26.0));
float fine = pNoise(vec3(wp.x * 2.5, wp.y * 70.0, wp.z * 70.0)) * pFade(vec3(2.5, 70.0, 70.0));
float ringFade = pFade(vec3(0.42));
vec3 early = diffuseColor.rgb * vec3(1.0, 0.98, 0.93);         // pale, creamy earlywood
vec3 lateC = diffuseColor.rgb * vec3(0.8, 0.64, 0.47);          // soft honey-brown latewood
vec3 wood = mix(early, lateC, late * ringFade * 0.9);
wood *= 0.93 + fib * 0.1 + fine * 0.05;
wood = mix(wood, diffuseColor.rgb * vec3(0.5, 0.36, 0.26), knotAmt * 0.85);
diffuseColor.rgb = wood;
float woodH = late * ringFade * 0.5 + fib * 0.25 + fine * 0.12 - knotAmt * 0.3;`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
roughnessFactor = clamp(roughnessFactor + late * 0.12 - fine * 0.05, 0.3, 0.9);`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
normal = pPerturb(-vViewPosition, normal, vec2(dFdx(woodH), dFdy(woodH)) * 0.05, faceDirection);`);
  };
  m.customProgramCacheKey = () => "pine-v2";
  return m;
}

/** Brushed metal: fine directional strokes along the part's X axis vary the sheen and catch the light. */
function brushed(m: THREE.MeshPhysicalMaterial): THREE.MeshPhysicalMaterial {
  m.onBeforeCompile = (shader) => {
    withObjPos(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <color_fragment>", `#include <color_fragment>
vec3 bp = vObjPos;
float s1 = pNoise(vec3(bp.x * 0.35, bp.y * 38.0, bp.z * 38.0)) * pFade(vec3(0.35, 38.0, 38.0));
float s2 = pNoise(vec3(bp.x * 0.9, bp.y * 110.0, bp.z * 110.0)) * pFade(vec3(0.9, 110.0, 110.0));
float s3 = pNoise(vec3(bp.x * 0.08, bp.y * 9.0, bp.z * 9.0));
float streak = s1 * 0.55 + s2 * 0.3 + s3 * 0.15;
diffuseColor.rgb *= 0.9 + streak * 0.18;
float brushH = s1 * 0.6 + s2 * 0.4;`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
roughnessFactor = clamp(roughnessFactor + (streak - 0.5) * 0.22, 0.12, 0.6);`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
normal = pPerturb(-vViewPosition, normal, vec2(dFdx(brushH), dFdy(brushH)) * 0.03, faceDirection);`);
  };
  m.customProgramCacheKey = () => "brushed-v1";
  return m;
}

/**
 * Carbon fibre: a 2×2 twill weave of ~1.2 mm tows, projected along whichever axis the surface faces most,
 * with glossy clearcoat on top. Each tow has lengthwise fibre sheen that flips direction with the weave.
 */
function carbon(m: THREE.MeshPhysicalMaterial): THREE.MeshPhysicalMaterial {
  m.onBeforeCompile = (shader) => {
    withObjPos(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <color_fragment>", `#include <color_fragment>
vec3 an = abs(normalize(vObjNormal));
vec2 uv = an.z > an.x && an.z > an.y ? vObjPos.xy : (an.y > an.x ? vObjPos.xz : vObjPos.yz);
float tow = 1.2;
vec2 cell = floor(uv / tow);
vec2 f = fract(uv / tow);
float twill = mod(cell.x + cell.y, 4.0);
float warp = step(2.0, twill);                    // which direction is on top in this cell
float along = warp > 0.5 ? f.y : f.x;              // position across the tow
float fibre = pNoise(vec3((warp > 0.5 ? uv.x : uv.y) * 18.0, (warp > 0.5 ? uv.y : uv.x) * 0.8, 0.0));
float edge = smoothstep(0.0, 0.18, along) * smoothstep(1.0, 0.82, along);
float fw = pFade(vec3(1.0 / tow));
float weave = mix(0.55, 0.85 + fibre * 0.25 + warp * 0.12, edge);
diffuseColor.rgb *= mix(0.75, weave, fw);
float carbonH = edge * fw;`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
roughnessFactor = clamp(roughnessFactor + (1.0 - edge) * 0.15 * fw - warp * 0.08 * fw, 0.15, 0.8);`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
normal = pPerturb(-vViewPosition, normal, vec2(dFdx(carbonH), dFdy(carbonH)) * 0.04, faceDirection);`);
  };
  m.customProgramCacheKey = () => "carbon-v1";
  return m;
}


// ---------------------------------------------------------------------------------------------------------------
// Scanned materials: real-world photo scans (CC0, from Poly Haven and ambientCG): colour, normal and roughness maps.
// CAD parts have no texture coordinates, so the maps are projected from the three axes in the part's own
// millimetre space and blended by the surface direction (triplanar mapping). Wood grain runs along the part's X.

interface Scan {
  tile: number;        // mm covered by one repeat of the texture
  avg: string;         // the scan's average colour: parts coloured with it show the scan exactly, others are tinted
  normal?: number;     // normal-map strength
  rough?: [number, number]; // roughness = map * a + b
  metal?: number;
  clearcoat?: number;  // lacquer / polish
  sheen?: number;      // fabrics
  detail?: number;     // strength of the fine detail layer
  cavity?: number;     // micro-shadowing in pores and grooves
  contrast?: number;   // albedo contrast (gamma)
}

const SCANS: Partial<Record<MaterialId, Scan>> = {
  oak: { tile: 640, avg: "#a17e58", normal: 1.2, rough: [0.8, 0.12], clearcoat: 0.12 },
  walnut: { tile: 600, avg: "#8a6951", normal: 1.2, rough: [0.8, 0.1], clearcoat: 0.15 },
  cherry: { tile: 380, avg: "#e0b084", normal: 1.05, rough: [0.7, 0.1], clearcoat: 0.15 },
  teak: { tile: 380, avg: "#b08257", normal: 1.2, rough: [0.75, 0.12], clearcoat: 0.1 },
  maple: { tile: 380, avg: "#e3d4b9", normal: 0.9, rough: [0.7, 0.1], clearcoat: 0.12 },
  bamboo: { tile: 380, avg: "#d2ad80", normal: 1.05, rough: [0.7, 0.1], clearcoat: 0.12 },
  plywood: { tile: 260, avg: "#7e6141", normal: 1.5, rough: [0.9, 0.08] },
  marble: { tile: 520, avg: "#adaeb6", normal: 0.4, rough: [1, 0.06], clearcoat: 0.8 },
  blackmarble: { tile: 520, avg: "#1c1c1c", normal: 0.4, rough: [1, 0.05], clearcoat: 0.9 },
  granite: { tile: 360, avg: "#a1989a", normal: 0.5, rough: [1, 0.1], clearcoat: 0.6 },
  terrazzo: { tile: 420, avg: "#d6d1cb", normal: 0.6, rough: [1, 0.12], clearcoat: 0.35 },
  concrete: { tile: 600, avg: "#6e6659", normal: 1.8, cavity: 0.8, rough: [0.9, 0.1] },
  rust: { tile: 500, avg: "#ac9164", normal: 1.6, cavity: 0.7, rough: [1, 0.05], metal: 0.45 },
  leather: { tile: 380, avg: "#512d10", normal: 1.6, cavity: 0.75, rough: [0.8, 0.1], clearcoat: 0.12 },
  whiteleather: { tile: 300, avg: "#969380", normal: 1.6, cavity: 0.75, rough: [0.8, 0.1], clearcoat: 0.1 },
  suede: { tile: 280, avg: "#125f6c", normal: 0.8, rough: [0.4, 0.6], sheen: 0.8 },
  velvet: { tile: 280, avg: "#ae2d47", normal: 0.8, rough: [0.4, 0.55], sheen: 1 },
  linen: { tile: 200, avg: "#91abcd", normal: 1.8, rough: [0.4, 0.55], sheen: 0.6 },
  denim: { tile: 240, avg: "#4e728e", normal: 1.8, rough: [0.4, 0.55], sheen: 0.5 },
  tweed: { tile: 300, avg: "#7c7267", normal: 1.95, rough: [0.4, 0.55], sheen: 0.7 },
};

export function isScanned(id: MaterialId): boolean {
  return !!SCANS[id];
}

let onTexture: () => void = () => {};
/** Called whenever a texture finishes loading (so the view can redraw). */
export function setTextureListener(fn: () => void) {
  onTexture = fn;
}

type ScanMaps = { c: THREE.Texture; n: THREE.Texture; r: THREE.Texture; ready: Promise<void> };
const scanCache = new Map<string, ScanMaps>();
let maxAniso = 8;

function loadScan(id: MaterialId, small: boolean): ScanMaps {
  const key = id + (small ? ":s" : "");
  let maps = scanCache.get(key);
  if (maps) return maps;
  const loader = new THREE.TextureLoader();
  const url = (k: string) => new URL(`textures/${id}_${k}${small && k !== "r" ? "_s" : ""}.webp`, document.baseURI).href;
  const pending: Promise<void>[] = [];
  const make = (k: string, srgb: boolean) => {
    let t!: THREE.Texture;
    const p = new Promise<void>((res, rej) => {
      t = loader.load(url(k), () => { t.needsUpdate = true; onTexture(); res(); }, undefined, rej);
    });
    pending.push(p);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = maxAniso;
    return t;
  };
  const c = make("c", true), n = make("n", false), r = make("r", false);
  maps = { c, n, r, ready: Promise.all(pending).then(() => {}) };
  scanCache.set(key, maps);
  return maps;
}

export function setMaxAnisotropy(n: number) {
  maxAniso = Math.max(1, Math.min(16, n));
}

function placeholderThumb(color: string): string {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 64;
  const g = cv.getContext("2d")!;
  const grad = g.createRadialGradient(24, 22, 4, 32, 32, 30);
  grad.addColorStop(0, "#ffffff55");
  grad.addColorStop(1, "#00000055");
  g.fillStyle = color;
  g.beginPath(); g.arc(32, 32, 26, 0, Math.PI * 2); g.fill();
  g.fillStyle = grad;
  g.fill();
  return cv.toDataURL();
}

function scanned(id: MaterialId, sc: Scan, color: THREE.Color, small: boolean): THREE.MeshPhysicalMaterial {
  const maps = loadScan(id, small);
  const m = new THREE.MeshPhysicalMaterial({
    color,
    roughness: 0.6,
    metalness: sc.metal ?? 0,
    clearcoat: sc.clearcoat ?? 0,
    clearcoatRoughness: 0.18,
    sheen: sc.sheen ?? 0,
    sheenRoughness: 0.55,
    sheenColor: color.clone().lerp(new THREE.Color("#ffffff"), 0.35),
    specularIntensity: sc.sheen ? 0.35 : 0.5,
  });
  const avg = new THREE.Color(sc.avg);
  const rough = sc.rough ?? [1, 0];
  m.onBeforeCompile = (shader) => {
    shader.uniforms.tScanC = { value: maps.c };
    shader.uniforms.tScanN = { value: maps.n };
    shader.uniforms.tScanR = { value: maps.r };
    shader.uniforms.uScanScale = { value: 1 / sc.tile };
    shader.uniforms.uScanAvg = { value: new THREE.Vector3(Math.max(avg.r, 0.004), Math.max(avg.g, 0.004), Math.max(avg.b, 0.004)) };
    shader.uniforms.uScanNormal = { value: sc.normal ?? 1 };
    shader.uniforms.uScanRough = { value: new THREE.Vector2(rough[0], rough[1]) };
    shader.uniforms.uScanDetail = { value: sc.detail ?? 0.35 };
    shader.uniforms.uScanCavity = { value: sc.cavity ?? 0.6 };
    shader.uniforms.uScanContrast = { value: sc.contrast ?? 1.12 };
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
uniform sampler2D tScanC, tScanN, tScanR;
uniform float uScanScale, uScanNormal, uScanDetail, uScanCavity, uScanContrast;
uniform vec3 uScanAvg;
uniform vec2 uScanRough;
uniform mat3 normalMatrix;
// Projection per axis: u and v in the part's own space (v runs along X on the top and sides, like wood grain).
struct Tri { vec2 ux; vec2 uy; vec2 uz; vec3 w; vec3 s; };
Tri scanTri() {
  vec3 N = normalize(vObjNormal);
  vec3 P = vObjPos * uScanScale;
  vec3 w = pow(abs(N), vec3(6.0));
  w /= (w.x + w.y + w.z);
  vec3 s = sign(N + 1e-5);
  Tri t;
  t.ux = vec2(P.y * s.x, P.z) + vec2(0.37, 0.11);
  t.uy = vec2(-P.z * s.y, P.x) + vec2(0.73, 0.29);
  t.uz = vec2(P.y * s.z, P.x);
  t.w = w; t.s = s;
  return t;
}
vec4 scanSample(sampler2D tex, Tri t) {
  return texture2D(tex, t.ux) * t.w.x + texture2D(tex, t.uy) * t.w.y + texture2D(tex, t.uz) * t.w.z;
}`)
      .replace("#include <color_fragment>", `#include <color_fragment>
Tri scanT = scanTri();
// Surface relief: the scan's normal map, plus the same map at a finer scale as a detail layer, so pores,
// weave and grain stay crisp close up. Each projection's u/v directions in part space match scanTri.
vec3 scanN = normalize(vObjNormal);
vec3 scanD;
{
  vec2 nx = texture2D(tScanN, scanT.ux).xy * 2.0 - 1.0;
  vec2 ny = texture2D(tScanN, scanT.uy).xy * 2.0 - 1.0;
  vec2 nz = texture2D(tScanN, scanT.uz).xy * 2.0 - 1.0;
  vec2 dx = texture2D(tScanN, scanT.ux * 4.7 + 0.31).xy * 2.0 - 1.0;
  vec2 dy = texture2D(tScanN, scanT.uy * 4.7 + 0.53).xy * 2.0 - 1.0;
  vec2 dz = texture2D(tScanN, scanT.uz * 4.7 + 0.17).xy * 2.0 - 1.0;
  nx += dx * uScanDetail; ny += dy * uScanDetail; nz += dz * uScanDetail;
  scanD = scanT.w.x * (nx.x * vec3(0.0, scanT.s.x, 0.0) + nx.y * vec3(0.0, 0.0, 1.0))
        + scanT.w.y * (ny.x * vec3(0.0, 0.0, -scanT.s.y) + ny.y * vec3(1.0, 0.0, 0.0))
        + scanT.w.z * (nz.x * vec3(0.0, scanT.s.z, 0.0) + nz.y * vec3(1.0, 0.0, 0.0));
}
vec3 scanNObj = normalize(scanN + scanD * uScanNormal);
// Cavities (pores, weave, grain grooves) catch less light: darken them like real micro-shadowing.
float scanCav = mix(1.0, smoothstep(0.55, 1.0, dot(scanNObj, scanN)), uScanCavity);
vec3 scanAlbedo = scanSample(tScanC, scanT).rgb / uScanAvg;
// A touch more contrast in the albedo brings out figure and grain under soft studio light.
scanAlbedo = mix(vec3(dot(scanAlbedo, vec3(0.333))), scanAlbedo, 1.08);
scanAlbedo = pow(max(scanAlbedo, vec3(0.0)), vec3(uScanContrast));
diffuseColor.rgb *= scanAlbedo * scanCav;`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
roughnessFactor = clamp(scanSample(tScanR, scanT).r * uScanRough.x + uScanRough.y + (1.0 - scanCav) * 0.25, 0.04, 1.0);`)
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
normal = normalize(normalMatrix * scanNObj) * faceDirection;`)
      .replace("#include <aomap_fragment>", `#include <aomap_fragment>
// Micro-shadowing also dims reflections from inside cavities.
reflectedLight.indirectDiffuse *= scanCav;
reflectedLight.indirectSpecular *= mix(1.0, scanCav, 0.7);`);
    withObjPos(shader); // declares vObjPos / vObjNormal directly after <common>, above the code that uses them
  };
  m.customProgramCacheKey = () => "scan-v3";
  return m;
}
