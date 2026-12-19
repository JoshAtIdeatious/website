// Imported meshes are stored in the document as base64 of a Float32 triangle soup (xyz per vertex).

export function encodeMesh(positions: Float32Array): string {
  const bytes = new Uint8Array(positions.buffer, positions.byteOffset, positions.byteLength);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(bin);
}

const decoded = new Map<string, Float32Array>();

export function decodeMesh(data: string): Float32Array {
  const hit = decoded.get(data);
  if (hit) return hit.slice();
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const out = new Float32Array(bytes.buffer);
  if (decoded.size > 8) decoded.clear();
  decoded.set(data, out);
  return out.slice();
}
