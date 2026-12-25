// What a map can be bought as. No file reading here, so pages in the browser can use it too.
import type { Material } from './pictures.ts'

export type Size = 'A2' | 'A1' | 'A0'
export type { Material }
export const SIZES: Record<Size, { long: number; short: number }> = {
  A2: { long: 59.4, short: 42 },
  A1: { long: 84.1, short: 59.4 },
  A0: { long: 118.9, short: 84.1 },
}
// Worded from what NZ printers offer. No printer is chosen yet, so check these against theirs.
// To add one, give it a line here, prices, its make in pictures.ts and a scene in tools/materials.
export const MATERIALS: Record<Material, { name: string; line: string; order: string; about: string }> = {
  paper: { name: 'Print only', line: 'Matte art paper, rolled in a tube', order: 'print', about: 'Matte fine art paper, about 225 gsm. Comes rolled in a tube, ready to pin, tape or frame.' },
  canvas: { name: 'Canvas', line: 'Stretched over a 32 mm frame', order: 'canvas', about: 'Woven canvas stretched over a 32 mm deep timber frame, with the map carrying on round the sides.' },
  framed: { name: 'Framed', line: 'On board in a black frame, no glass', order: 'framed print', about: 'The print is laminated onto board and set in a slim black frame. No glass, so no reflections.' },
}
export type Orientation = 'portrait' | 'landscape'
/** Width and height in cm. */
export const sizeCm = (size: Size, o: Orientation): [number, number] => o === 'portrait' ? [SIZES[size].short, SIZES[size].long] : [SIZES[size].long, SIZES[size].short]
export type Price = { size: Size; material: Material; cents: number; confirmed: boolean }
