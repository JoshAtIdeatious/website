// A map's framing as one line of text: Josh's framing page (frames.js) writes them, tools/set-frames.mjs reads them.
// joins says whether the photo stops inside the frame, so others have to be blended in.
export const frameLine = f => `${f.name}: ${f.id} at=${f.at.map(v => v.toFixed(5)).join(',')} scale=${Math.round(f.scale)} shape=${f.shape} turn=${f.turn} photo=${f.photo} joins=${f.joins || 'unchecked'}`;

const LINE = /([a-z0-9-]+\/[a-z0-9-]+) at=(-?[\d.]+),(-?[\d.]+) scale=(\d+) shape=(portrait|landscape) turn=(-?[\d.]+) photo=([a-z0-9][a-z0-9.-]*) joins=(yes|no|unchecked)/g;
export function readFrames(text) {
  return [...text.matchAll(LINE)].map(([, id, lng, lat, scale, shape, turn, photo, joins]) => {
    const f = { id, at: [+lng, +lat], scale: +scale, shape, turn: +turn, photo, joins };
    if (!(f.at[0] > 160 && f.at[0] < 180 && f.at[1] > -50 && f.at[1] < -30 && f.scale >= 3000 && f.scale <= 3e6 && Math.abs(f.turn) <= 180)) throw new Error(`Not a usable framing: ${id}`);
    return f;
  });
}
