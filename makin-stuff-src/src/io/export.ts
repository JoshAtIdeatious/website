import { zipSync, strToU8 } from "fflate";

export interface ExportMesh {
  name: string;
  color: string;
  /** Indexed mesh in world space (mm). */
  vertices: Float32Array;
  triangles: Uint32Array | null; // null = triangle soup
}

function triCount(m: ExportMesh) {
  return m.triangles ? m.triangles.length / 3 : m.vertices.length / 9;
}

export function writeBinarySTL(meshes: ExportMesh[]): Blob {
  const total = meshes.reduce((a, m) => a + triCount(m), 0);
  const buf = new ArrayBuffer(84 + total * 50);
  const dv = new DataView(buf);
  const header = "Makin Stuff binary STL (mm)";
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, total, true);
  let o = 84;
  const a = [0, 0, 0], b = [0, 0, 0], c = [0, 0, 0];
  for (const m of meshes) {
    const v = m.vertices;
    const n = triCount(m);
    for (let t = 0; t < n; t++) {
      const ia = m.triangles ? m.triangles[t * 3] : t * 3;
      const ib = m.triangles ? m.triangles[t * 3 + 1] : t * 3 + 1;
      const ic = m.triangles ? m.triangles[t * 3 + 2] : t * 3 + 2;
      for (let k = 0; k < 3; k++) { a[k] = v[ia * 3 + k]; b[k] = v[ib * 3 + k]; c[k] = v[ic * 3 + k]; }
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      dv.setFloat32(o, nx, true); dv.setFloat32(o + 4, ny, true); dv.setFloat32(o + 8, nz, true);
      o += 12;
      for (const p of [a, b, c]) {
        dv.setFloat32(o, p[0], true); dv.setFloat32(o + 4, p[1], true); dv.setFloat32(o + 8, p[2], true);
        o += 12;
      }
      dv.setUint16(o, 0, true);
      o += 2;
    }
  }
  return new Blob([buf], { type: "model/stl" });
}

/** Welds a triangle soup into indexed form so 3MF files are compact and manifold-friendly. */
function weld(m: ExportMesh): { vertices: Float32Array; triangles: Uint32Array } {
  if (m.triangles) {
    // Kernel meshes duplicate vertices along face seams; weld those too.
    const soup = new Float32Array(m.triangles.length * 3);
    for (let i = 0; i < m.triangles.length; i++) {
      const vi = m.triangles[i];
      soup[i * 3] = m.vertices[vi * 3]; soup[i * 3 + 1] = m.vertices[vi * 3 + 1]; soup[i * 3 + 2] = m.vertices[vi * 3 + 2];
    }
    return weldSoup(soup);
  }
  return weldSoup(m.vertices);
}

function weldSoup(soup: Float32Array) {
  const map = new Map<string, number>();
  const verts: number[] = [];
  const tris = new Uint32Array(soup.length / 3);
  const q = (x: number) => Math.round(x * 1e4);
  for (let i = 0; i < soup.length / 3; i++) {
    const x = soup[i * 3], y = soup[i * 3 + 1], z = soup[i * 3 + 2];
    const k = `${q(x)},${q(y)},${q(z)}`;
    let idx = map.get(k);
    if (idx === undefined) {
      idx = verts.length / 3;
      verts.push(x, y, z);
      map.set(k, idx);
    }
    tris[i] = idx;
  }
  // Drop triangles that collapsed during welding.
  const kept: number[] = [];
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t], b = tris[t + 1], c = tris[t + 2];
    if (a !== b && b !== c && a !== c) kept.push(a, b, c);
  }
  return { vertices: Float32Array.from(verts), triangles: Uint32Array.from(kept) };
}

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);

export function write3MF(meshes: ExportMesh[], title: string): Blob {
  const colors = [...new Set(meshes.map((m) => m.color.toUpperCase()))];
  const parts: string[] = [];
  parts.push(`<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <metadata name="Title">${esc(title)}</metadata>
 <metadata name="Application">Makin' Stuff</metadata>
 <resources>
  <basematerials id="1">
${colors.map((c, i) => `   <base name="Color ${i + 1}" displaycolor="${c}FF" />`).join("\n")}
  </basematerials>`);
  meshes.forEach((m, i) => {
    const w = weld(m);
    const v: string[] = [];
    for (let k = 0; k < w.vertices.length; k += 3) {
      v.push(`<vertex x="${fx(w.vertices[k])}" y="${fx(w.vertices[k + 1])}" z="${fx(w.vertices[k + 2])}"/>`);
    }
    const t: string[] = [];
    for (let k = 0; k < w.triangles.length; k += 3) {
      t.push(`<triangle v1="${w.triangles[k]}" v2="${w.triangles[k + 1]}" v3="${w.triangles[k + 2]}"/>`);
    }
    parts.push(`  <object id="${i + 2}" name="${esc(m.name)}" type="model" pid="1" pindex="${colors.indexOf(m.color.toUpperCase())}">
   <mesh>
    <vertices>${v.join("")}</vertices>
    <triangles>${t.join("")}</triangles>
   </mesh>
  </object>`);
  });
  parts.push(` </resources>
 <build>
${meshes.map((_, i) => `  <item objectid="${i + 2}" />`).join("\n")}
 </build>
</model>`);
  const files = {
    "[Content_Types].xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`),
    "3D/3dmodel.model": strToU8(parts.join("\n")),
  };
  const zipped = zipSync(files, { level: 6 });
  return new Blob([zipped as BlobPart], { type: "model/3mf" });
}

function fx(v: number) {
  return (Math.round(v * 1e5) / 1e5).toString();
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function safeFilename(name: string) {
  return (name || "design").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "design";
}
