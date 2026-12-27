// Print geometry, high-resolution tiled rendering, map furniture and file encoding.
import { isWinter } from './season.js';
import { TRAIL_COLORS, drawMarkedTitle, drawTrailKey, drawCompass, TRAIL_KEY, keyHeight, MARK, MARK_FONT } from './trail-lines.js';
import { buildStyle, attachIcons, DASHES, ROAD_CLASSES, roadLook, effectiveLook, bikeStripe } from './style.js';
import { GRADES } from './sources.js';
import { LEGEND_KEYS } from './looks.js';

const EARTH = 40075016.686;          // equatorial circumference (m)
const CSS_DPI = 96;
const MM_PER_IN = 25.4;

export const PAPERS = {
  A5: [148, 210], A4: [210, 297], A3: [297, 420], A2: [420, 594], A1: [594, 841], A0: [841, 1189],
  Letter: [215.9, 279.4], Tabloid: [279.4, 431.8], 'DL fold': [99, 210],
};

export function paperSize(p) {
  let [w, h] = p.paper === 'custom' ? [p.customW, p.customH] : PAPERS[p.paper];
  if ((p.orientation === 'landscape') !== (w > h)) [w, h] = [h, w];
  return { w, h };
}

const metresPerCssPx = (lat, zoom) => (EARTH * Math.cos(lat * Math.PI / 180)) / (512 * Math.pow(2, zoom));
const zoomFor = (lat, mPerCss) => Math.log2((EARTH * Math.cos(lat * Math.PI / 180)) / (512 * mPerCss));

// Everything the frame overlay and renderer need. Scale is true at the centre latitude.
export function printGeometry(map, p) {
  const { w, h } = paperSize(p);
  const bleed = p.bleed || 0;
  const W = w + bleed * 2, H = h + bleed * 2;          // full sheet incl. bleed (mm)
  const center = map.getCenter();
  const zoom = map.getZoom();
  const el = map.getContainer();
  const vw = el.clientWidth, vh = el.clientHeight;
  const mppScreen = metresPerCssPx(center.lat, zoom);

  let scale;
  if (p.scaleMode === 'fixed') {
    scale = p.scale;
  } else {
    const pad = 56;
    const fit = Math.min((vw - pad * 2) / W, (vh - pad * 2) / H);
    scale = (fit * mppScreen * 1000);                     // ground mm per paper mm
  }
  const groundW = (W / 1000) * scale, groundH = (H / 1000) * scale;  // metres
  const frameW = groundW / mppScreen, frameH = groundH / mppScreen;
  const bleedPx = (bleed / W) * frameW;

  const pr = p.dpi / CSS_DPI;
  const devW = Math.round((W / MM_PER_IN) * p.dpi);
  const devH = Math.round((H / MM_PER_IN) * p.dpi);
  const mPerCss = (scale * MM_PER_IN / 1000) / CSS_DPI;   // metres per CSS px on paper
  const exportZoom = zoomFor(center.lat, mPerCss);

  return {
    paper: { w, h, W, H, bleed }, scale, center, exportZoom, pr, devW, devH,
    bearing: p.turn || 0,                                // which way is up, in degrees clockwise from north
    groundW, groundH,
    frame: { x: (vw - frameW) / 2, y: (vh - frameH) / 2, w: frameW, h: frameH, bleedPx },
  };
}

export function niceScale(s) {
  const steps = [1000, 2000, 2500, 5000, 7500, 10000, 12500, 15000, 20000, 25000, 30000, 40000, 50000, 75000, 100000, 150000, 200000, 250000, 500000, 1000000];
  return steps.reduce((a, b) => Math.abs(b - s) < Math.abs(a - s) ? b : a);
}

export function boundsOf(map, geo) {
  const f = geo.frame;
  const a = map.unproject([f.x, f.y]), b = map.unproject([f.x + f.w, f.y + f.h]);
  return [Math.min(a.lng, b.lng), Math.min(a.lat, b.lat), Math.max(a.lng, b.lng), Math.max(a.lat, b.lat)];
}

// Probe the GPU once, then release the context: browsers only allow ~16 live
// WebGL contexts and kill the oldest (possibly the main map) beyond that.
let glLimitCache = 0;
function glLimit() {
  if (glLimitCache) return glLimitCache;
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const r = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
    const v = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    glLimitCache = Math.min(r, v[0], v[1]);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { glLimitCache = 4096; }
  return glLimitCache;
}

// Waits for a map event. Big sheets can take minutes (thousands of tiles, sea and look
// processing), so this only gives up when nothing has arrived for `stall` ms, not after
// a fixed time. Resolves true on the event, false on a stall.
function waitFor(map, event, signal, stall = 90000, max = 1800000) {
  return new Promise((resolve, reject) => {
    let done = false, t;
    // A timer that fires well after it was due means the page itself was frozen (a huge
    // frame being drawn, e.g. by a software GPU). That's work, not a stall: wait again.
    const arm = () => {
      clearTimeout(t);
      const due = Date.now() + stall;
      t = setTimeout(() => Date.now() - due > 5000 ? arm() : finish(() => resolve(false)), stall);
    };
    const onData = () => arm();
    const finish = fn => {
      if (done) return;
      done = true; clearTimeout(t); clearTimeout(cap);
      map.off('sourcedata', onData); map.off('render', onData); signal?.removeEventListener('abort', onAbort); fn();
    };
    const onAbort = () => finish(() => reject(new DOMException('Cancelled', 'AbortError')));
    const cap = setTimeout(() => finish(() => resolve(false)), max);
    arm();
    map.on('sourcedata', onData); map.on('render', onData);    // tiles arriving or frames drawing = progress
    signal?.addEventListener('abort', onAbort);
    map.once(event, () => finish(() => resolve(true)));
    if (event === 'idle') map.triggerRepaint();
  });
}
const waitIdle = (map, signal) => waitFor(map, 'idle', signal);

// Renders the sheet in chunks (GPUs cap canvas size) and stitches them into one big canvas.
// Raster tile zoom offset for an export: at least as many imagery pixels as print pixels
// (rounded up), plus the user's "Imagery detail" choice (+1 sharper, −1/−2 smoother:
// lower-zoom tiles blend better across survey boundaries).
export function tileScaleFor(pr, detail = 0) {
  return Math.max(-2, Math.min(5, Math.max(0, Math.ceil(Math.log2(pr) - 0.05)) + (detail || 0)));
}

// Renders the sheet. Normally into one big canvas (returned). With onChunk, each part
// is finished (map + title/legend/credits) and handed over separately instead, so no
// giant canvas is needed: that's how PDFs go beyond the browser's ~250 MP canvas limit.
// `furniture` draws whatever sits on top of the map (title, key, credits); a customer design has its own.
export async function renderPrint({ state, key, topo, geo, onProgress, signal, onChunk, furniture = drawFurniture }) {
  const { devW, devH, pr, exportZoom, center, bearing = 0 } = geo;     // bearing: which way is up, clockwise from north
  if (!onChunk && (devW > 32000 || devH > 32000 || devW * devH > 250e6)) {
    throw new Error(`That’s ${devW}×${devH} px, too big for one image. Lower the DPI or paper size, or export a PDF.`);
  }
  if (onChunk && devW * devH > 1.5e9) throw new Error(`That’s ${devW}×${devH} px. Even as a PDF that’s too much; lower the DPI.`);
  let out = null, ctx = null;
  if (!onChunk) {
    out = document.createElement('canvas');
    out.width = devW; out.height = devH;
    ctx = out.getContext('2d');
    if (!ctx) throw new Error('Couldn’t make an image that big (out of memory?)');
  }

  const tileScale = tileScaleFor(pr, state.print.imageDetail);
  const style = buildStyle(state, { key, topo, tileScale });

  // One pass whenever the GPU allows it (perfectly seamless). Otherwise split into
  // equal-sized parts, each drawn with a wide margin of context around it. Label collision
  // stays on (turning it off piles every label on top of its neighbours); MapLibre places
  // labels per viewport, but with ~300 CSS px of the same surroundings on every side, a
  // label near a join is placed the same way in both parts.
  const limit = Math.min(window.__tmPartLimit || 8192, glLimit());   // override only used by tests
  const single = devW <= limit && devH <= limit;
  const pad = single ? 0 : Math.min(Math.round(300 * pr), Math.floor(limit / 4));
  const inner = single ? Math.max(devW, devH) : limit - pad * 2;
  const cols = Math.ceil(devW / inner), rows = Math.ceil(devH / inner);
  // Every part uses the same size so the renderer (and its tile cache) is reused.
  const partW = Math.min(inner, devW) + pad * 2, partH = Math.min(inner, devH) + pad * 2;

  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-100000px;top:0;pointer-events:none;';
  document.body.appendChild(host);
  const holder = document.createElement('div');
  host.appendChild(holder);

  // World pixel coordinates (in CSS px) at export zoom.
  const worldSize = 512 * Math.pow(2, exportZoom);
  const cx = (center.lng + 180) / 360 * worldSize;
  const sinLat = Math.sin(center.lat * Math.PI / 180);
  const cy = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * worldSize;
  const cos = Math.cos(bearing * Math.PI / 180), sin = Math.sin(bearing * Math.PI / 180);
  const unproj = (x, y) => {
    const lng = x / worldSize * 360 - 180;
    const n = Math.PI - 2 * Math.PI * y / worldSize;
    return [lng, 180 / Math.PI * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)))];
  };

  let map;
  try {
    let n = 0;
    let warned = false;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
        n++;
        onProgress?.(`Rendering part ${n} of ${rows * cols}…`, (n - 1) / (rows * cols));
        const x0 = c * inner, y0 = r * inner;
        const cw = Math.min(inner, devW - x0), ch = Math.min(inner, devH - y0);
        const sx = x0 - pad, sy = y0 - pad, sw = partW, sh = partH;
        const cssW = sw / pr, cssH = sh / pr;
        const px = (sx + sw / 2 - devW / 2) / pr, py = (sy + sh / 2 - devH / 2) / pr;     // the part's middle from the sheet's
        const ctr = unproj(cx + px * cos - py * sin, cy + px * sin + py * cos);

        if (!map || holder.dataset.size !== `${sw}x${sh}`) {
          if (map) map.remove();
          holder.style.width = `${cssW}px`;
          holder.style.height = `${cssH}px`;
          holder.dataset.size = `${sw}x${sh}`;
          map = new maplibregl.Map({
            container: holder, style, center: ctr, zoom: exportZoom, bearing, pixelRatio: pr,
            interactive: false, attributionControl: false, preserveDrawingBuffer: true,
            // World copies on: with them off, MapLibre pulls any viewport that crosses 180°
            // back west, so parts of an NZ sheet near the antimeridian drew the wrong place.
            fadeDuration: 0, maxZoom: 24, renderWorldCopies: true, maxTileCacheSize: 2000,
          });
          attachIcons(map);
          map.on('error', e => console.warn('render error', e?.error));
          if (!await waitFor(map, 'load', signal)) throw new Error('The map didn’t load (no tiles arrived for 90 s). Check your connection and try again.');
        } else {
          map.jumpTo({ center: ctr, zoom: exportZoom });
        }
        const ok = await waitIdle(map, signal);
        if (!ok && !warned) { warned = true; geo.incomplete = true; console.warn('Some tiles timed out; continuing.'); }
        const src = map.getCanvas();
        if (onChunk) {
          // Overlap neighbours by 2 px so PDF viewers never show hairline gaps at joins.
          const ow = Math.min(cw + 2, devW - x0), oh = Math.min(ch + 2, devH - y0);
          const part = document.createElement('canvas');
          part.width = ow; part.height = oh;
          const pc = part.getContext('2d');
          pc.translate(-x0, -y0);
          pc.save(); pc.beginPath(); pc.rect(x0, y0, ow, oh); pc.clip();
          pc.drawImage(src, 0, 0, src.width, src.height, sx, sy, sw, sh);
          pc.restore();
          pc.save(); pc.beginPath(); pc.rect(x0, y0, ow, oh); pc.clip();
          await furniture(pc, state, geo);
          pc.restore();
          await onChunk(part, x0, y0, ow, oh, n, rows * cols);
          part.width = part.height = 0;
        } else {
          ctx.save();
          ctx.beginPath(); ctx.rect(x0, y0, cw, ch); ctx.clip();
          ctx.drawImage(src, 0, 0, src.width, src.height, sx, sy, sw, sh);
          ctx.restore();
        }
      }
    }
  } finally {
    if (map) map.remove();
    host.remove();
  }
  if (onChunk) return null;
  onProgress?.('Adding title, legend and scale bar…', 1);
  await furniture(ctx, state, geo);
  return out;
}

// ---- Map furniture ---------------------------------------------------------------

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

// Subtle watercolour-paper tooth over the whole sheet (multiply, tiled noise).
function paperGrain(ctx, w, h, unit) {
  const S = 256, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d'), im = g.createImageData(S, S);
  for (let i = 0; i < im.data.length; i += 4) {
    const k = i >> 2, h = Math.imul(k ^ (k >>> 7), 2654435761) >>> 0;   // fixed noise: identical in every PDF piece
    const v = 236 + (h % 20);
    im.data[i] = v; im.data[i + 1] = v - 2; im.data[i + 2] = v - 6; im.data[i + 3] = 255;
  }
  g.putImageData(im, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.globalAlpha = 0.55;
  const pat = ctx.createPattern(c, 'repeat');
  const sc = Math.max(1, unit / 12);
  pat.setTransform(new DOMMatrix().scale(sc, sc));
  ctx.fillStyle = pat; ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

// Same shapes as the map's point icons (style.js attachIcons), for the legend.
function drawPointIcon(ctx, shape, cx, cy, S, fill, stroke) {
  const x = cx - S / 2, y = cy - S / 2;
  ctx.save(); ctx.lineJoin = 'round'; ctx.beginPath();
  if (shape === 'peak') { ctx.moveTo(x + S * 0.5, y + S * 0.12); ctx.lineTo(x + S * 0.9, y + S * 0.84); ctx.lineTo(x + S * 0.1, y + S * 0.84); ctx.closePath(); }
  else if (shape === 'hut') {
    ctx.moveTo(x + S * 0.5, y + S * 0.1); ctx.lineTo(x + S * 0.9, y + S * 0.46); ctx.lineTo(x + S * 0.78, y + S * 0.46); ctx.lineTo(x + S * 0.78, y + S * 0.88);
    ctx.lineTo(x + S * 0.22, y + S * 0.88); ctx.lineTo(x + S * 0.22, y + S * 0.46); ctx.lineTo(x + S * 0.1, y + S * 0.46); ctx.closePath();
  } else ctx.arc(cx, cy, S * 0.38, 0, Math.PI * 2);
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = S * 0.12; ctx.stroke(); }
  ctx.fillStyle = fill; ctx.fill(); ctx.restore();
}

function wrap(ctx, text, maxW) {
  const lines = [];
  let cur = '';
  for (const word of text.split(/\s+/)) {
    const t = cur ? `${cur} ${word}` : word;
    if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = word; } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}

function niceLength(maxMetres) {
  const p = Math.pow(10, Math.floor(Math.log10(maxMetres)));
  for (const m of [5, 4, 2.5, 2, 1]) if (m * p <= maxMetres) return m * p;
  return p;
}

export async function drawFurniture(ctx, state, geo) {
  const p = state.print;
  const mm = v => v / MM_PER_IN * p.dpi;
  const bleed = mm(geo.paper.bleed);
  const tw = mm(geo.paper.w), th = mm(geo.paper.h);
  const short = Math.min(geo.paper.w, geo.paper.h);
  const margin = mm(Math.max(6, short * 0.03));
  const unit = mm(short / 100);                     // 1% of the short side, in px
  const wc = effectiveLook(state).mode === 'watercolour';
  const titleFont = wc ? 'Caveat' : (p.titleFont || 'Barlow Condensed');
  const body = wc ? 'Caveat' : 'Barlow';
  if (wc) paperGrain(ctx, geo.devW, geo.devH, unit);
  try { await document.fonts.load(`700 40px "${titleFont}"`); await document.fonts.load(`500 20px "${body}"`); await document.fonts.load(`500 20px "Barlow"`); } catch { /* fallback fonts */ }
  const X = bleed, Y = bleed;
  const ink = wc ? '#3d3428' : '#1b1b1b';
  const panel = wc ? 'rgba(244,236,220,0.9)' : 'rgba(255,255,255,0.9)';
  let topY = Y + margin;                            // next free spot in the top-left stack

  // Text straight on the map: light on photos, dark on drawn maps, with a soft halo.
  const drawn = effectiveLook(state).mode !== 'photo';
  const bare = size => {
    ctx.fillStyle = drawn ? 'rgba(27,27,27,0.8)' : 'rgba(255,255,255,0.85)';
    ctx.shadowColor = drawn ? 'rgba(255,255,255,0.9)' : 'rgba(0,0,0,0.75)'; ctx.shadowBlur = size * 0.4;
  };
  if (p.showTitle && p.title && p.titleStyle === 'small') {
    const ts = unit * 2.2, font = `700 ${ts}px "Barlow Condensed", sans-serif`, title = p.title.toLocaleUpperCase('en-NZ');   // the same as the map builder's bold title
    try { await document.fonts.load(font, title); } catch { /* falls back to a plain sans */ }
    ctx.save(); ctx.font = font; ctx.letterSpacing = `${ts * 0.09}px`; drawMarkedTitle(ctx, title, X + margin, Y + margin, ts, p.titleColor); ctx.restore();
    topY = Y + margin + ts * 1.5;
  } else if (p.showTitle && p.title) {
    const ts = unit * 6, ss = unit * 2.6;
    ctx.font = `700 ${ts}px "${titleFont}", sans-serif`;
    const tW = ctx.measureText(p.title).width;
    ctx.font = `500 ${ss}px "${body}", sans-serif`;
    const sW = p.subtitle ? ctx.measureText(p.subtitle).width : 0;
    const padX = unit * 2.4, padY = unit * 1.8;
    const bw = Math.max(tW, sW) + padX * 2;
    const bh = ts + (p.subtitle ? ss * 1.5 : 0) + padY * 2;
    ctx.fillStyle = panel; roundRect(ctx, X + margin, Y + margin, bw, bh, unit * 0.8); ctx.fill();
    topY = Y + margin + bh + unit;
    ctx.fillStyle = ink; ctx.textBaseline = 'top';
    ctx.font = `700 ${ts}px "${titleFont}", sans-serif`;
    ctx.fillText(p.title, X + margin + padX, Y + margin + padY);
    if (p.subtitle) {
      ctx.font = `500 ${ss}px "${body}", sans-serif`; ctx.fillStyle = '#444';
      ctx.fillText(p.subtitle, X + margin + padX, Y + margin + padY + ts * 1.08);
    }
  }

  // Bottom stack (left): legend above scale bar.
  let bottom = Y + th - margin;
  const ls = Math.max(0.3, Math.min(1.5, parseFloat(p.legendScale) || 1));   // legend + credits size
  const attrSize = unit * 1.25 * ls, fineSize = unit * 1.02 * ls;
  const right = p.legendPos === 'right';             // legend (and scale) stack bottom-right
  // Credits (+ fine print) block, bottom right. Laid out once, used for spacing and drawing.
  const creditsInLegend = p.creditsPlacement === 'legend' && p.showLegend;
  const layoutCredit = maxW => {
    const text = p.showAttribution ? (p.credits || '') : '';
    const fine = p.finePrint || '';
    if (!text && !fine) return null;
    ctx.font = `500 ${attrSize}px "Barlow", sans-serif`;
    const cl = text ? wrap(ctx, text, maxW) : [];
    const cw = cl.map(l => ctx.measureText(l).width);
    ctx.font = `400 ${fineSize}px "Barlow", sans-serif`;
    const fl = fine ? wrap(ctx, fine, maxW) : [];
    const fw = fl.map(l => ctx.measureText(l).width);
    const lh = attrSize * 1.35, flh = fineSize * 1.35;
    const w = Math.max(...cw, ...fw) + unit * 2;
    const h = cl.length * lh + fl.length * flh + (cl.length && fl.length ? unit * 0.4 : 0) + attrSize * 0.6;
    return { cl, fl, lh, flh, w, h };
  };
  const clear = !!p.legendClear;                     // see-through legend: light text straight on the map
  const drawCreditLines = (c, x, y) => {
    ctx.textBaseline = 'middle';
    ctx.fillStyle = clear && creditsInLegend ? 'rgba(255,255,255,0.85)' : '#333'; ctx.font = `500 ${attrSize}px "Barlow", sans-serif`;
    for (const l of c.cl) { ctx.fillText(l, x, y + c.lh / 2); y += c.lh; }
    if (c.cl.length && c.fl.length) y += unit * 0.4;
    ctx.fillStyle = clear && creditsInLegend ? 'rgba(255,255,255,0.7)' : '#5a5a5a'; ctx.font = `400 ${fineSize}px "Barlow", sans-serif`;
    for (const l of c.fl) { ctx.fillText(l, x, y + c.flh / 2); y += c.flh; }
  };
  const credit = creditsInLegend ? null : layoutCredit(Math.min(tw - margin * 2 - unit * 2, mm(260)));
  if (credit) bottom -= credit.h + unit;
  // Legend and scale stack bottom-left (default) or under the title, for maps with land in that corner.
  const stackTop = p.legendPos === 'top';
  const slot = h => {
    if (stackTop) { const y = topY; topY += h + unit; return y; }
    const y = bottom - h; bottom = y - unit; return y;
  };

  const drawScale = () => {
    if (!p.showScale) return;
    const mPerPx = (geo.scale * MM_PER_IN / 1000) / p.dpi;
    const len = niceLength(Math.min(tw * 0.28, mm(120)) * mPerPx);
    const px = len / mPerPx;
    const fs = unit * 1.7, barH = unit * 0.9;
    const padX = unit * 1.6;
    const label = len >= 1000 ? `${len / 1000} km` : `${len} m`;
    const bw = px + padX * 2 + fs * 2.5, bh = barH + fs * 3.2;
    const bx = right ? X + tw - margin - bw : X + margin, by = slot(bh);
    ctx.fillStyle = panel; roundRect(ctx, bx, by, bw, bh, unit * 0.6); ctx.fill();
    const segs = 4;
    for (let i = 0; i < segs; i++) {
      ctx.fillStyle = i % 2 ? '#fff' : ink;
      ctx.fillRect(bx + padX + (px / segs) * i, by + fs * 1.6, px / segs, barH);
    }
    ctx.strokeStyle = ink; ctx.lineWidth = Math.max(1, unit * 0.12);
    ctx.strokeRect(bx + padX, by + fs * 1.6, px, barH);
    ctx.fillStyle = ink; ctx.font = `600 ${fs}px "${body}", sans-serif`; ctx.textBaseline = 'alphabetic';
    ctx.fillText('0', bx + padX - fs * 0.25, by + fs * 1.3);
    ctx.fillText(label, bx + padX + px - fs * 0.3, by + fs * 1.3);
    ctx.font = `500 ${fs * 0.85}px "${body}", sans-serif`; ctx.fillStyle = '#444';
    ctx.fillText(`Scale 1:${Math.round(geo.scale).toLocaleString('en-NZ')}`, bx + padX, by + fs * 1.6 + barH + fs * 1.15);
  };

  const drawLegend = () => {
    if (!p.showLegend) return;
    const items = [];
    const look = effectiveLook(state).mode;
    for (const L of state.layers.filter(l => l.visible && !l.style.legendHide)) {
      if (L.kind === 'roads') {
        const on = ROAD_CLASSES.slice().reverse().filter(c => L.style.classes?.[c.k]);
        if (on.length > 1) items.push({ head: L.name });   // a lone class needs no heading
        for (const c of on) items.push({ label: c.label, L, road: roadLook(L.style, c), indent: on.length > 1 });
        continue;
      }
      if (L.style.colorBy === 'grade' && L.kind !== 'point') {
        items.push({ head: L.name });
        for (const g of GRADES.filter(g => g.id !== 'other')) items.push({ label: g.label, L, color: g.color, indent: true });
      } else items.push({ label: L.name, L, color: L.style.color });
      const bm = (L.source === 'osm' || L.source === 'file') && L.kind !== 'point' ? L.style.bike : 'none';
      if (L.style.great && L.mode === 'tiles' && L.source === 'osm' && L.style.show !== 'bike') items.push({ label: 'Great Walks', L, color: L.style.greatColor || '#2fa8ff' });
      if (bm && bm !== 'none' && L.style.show !== 'walk') items.push({ label: 'Bike-friendly', L, color: bm === 'side' ? L.style.color : L.style.bikeColor, stripe: bm === 'side' });
      if (bm === 'uses' && (L.style.show || 'all') === 'all') items.push({ label: '4WD access', L, color: L.style.fourwdColor || TRAIL_COLORS.fourwd });
    }
    if (state.terrain.contours) items.push({ label: 'Contours (20 m interval)', contour: state.terrain.contourColor });
    const key = look === 'illustrated' ? LEGEND_KEYS.illustrated : look === 'poster' ? LEGEND_KEYS.poster : null;
    if (key) { items.push({ head: 'Land cover' }); for (const [label, color] of key) items.push({ label, fill: color, indent: true }); }

    const cr = creditsInLegend ? true : null;
    if (items.length || cr) {
      const fs = unit * 1.8 * ls, row = fs * 1.75, sw = unit * 6 * ls, padX = unit * 1.6 * ls, padY = unit * 1.2 * ls;
      ctx.font = `600 ${fs}px "${body}", sans-serif`;
      const itemsW = items.length ? Math.max(...items.map(i => ctx.measureText(i.head || i.label).width + (i.indent ? unit * 1.5 : 0))) + padX + sw : 0;
      // With credits inside, give the box a readable width for the small print.
      const innerW = creditsInLegend ? Math.max(itemsW, Math.min(tw * 0.42, mm(110) * Math.min(1, ls * 1.4))) : itemsW;
      const c = creditsInLegend ? layoutCredit(innerW) : null;
      const bw = padX * 2 + innerW;
      const foot = (p.legendFooter || '').trim(), footH = foot ? fs * 1.6 : 0;   // e.g. a maker's line under everything
      const bh = padY * 2 + items.length * row + (c ? c.h + (items.length ? unit : 0) : 0) + footH;
      const bx = right ? X + tw - margin - bw : X + margin, by = slot(bh);
      if (!clear) { ctx.fillStyle = panel; roundRect(ctx, bx, by, bw, bh, unit * 0.6 * ls); ctx.fill(); }
      else { ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = unit * 0.5; }   // a soft shadow keeps text legible
      items.forEach((it, i) => {
        const cy = by + padY + row * i + row / 2;
        ctx.textBaseline = 'middle';
        if (it.head) { ctx.fillStyle = clear ? '#ffffff' : ink; ctx.font = `700 ${fs}px "${body}", sans-serif`; ctx.fillText(it.head, bx + padX, cy); return; }
        const sx = bx + padX + (it.indent ? unit * 1.5 : 0);
        const px = v => mm(v * MM_PER_IN / CSS_DPI);
        if (it.fill) {
          ctx.fillStyle = it.fill; ctx.fillRect(sx, cy - fs * 0.45, sw, fs * 0.9);
          ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = Math.max(1, unit * 0.08); ctx.strokeRect(sx, cy - fs * 0.45, sw, fs * 0.9);
        } else if (it.contour) {
          ctx.strokeStyle = it.contour; ctx.lineWidth = Math.max(1, px(0.8)); ctx.setLineDash([]);
          for (const dy of [-fs * 0.3, 0, fs * 0.3]) {
            ctx.beginPath(); ctx.moveTo(sx, cy + dy);
            ctx.bezierCurveTo(sx + sw * 0.35, cy + dy - fs * 0.25, sx + sw * 0.65, cy + dy + fs * 0.25, sx + sw, cy + dy); ctx.stroke();
          }
        } else if (it.road) {
          const s = it.L.style, r = it.road;
          ctx.lineCap = 'butt';
          if (r.casing) {
            ctx.setLineDash([]); ctx.strokeStyle = s.casingColor; ctx.lineWidth = px(r.width + s.casingWidth * 2);
            ctx.beginPath(); ctx.moveTo(sx, cy); ctx.lineTo(sx + sw, cy); ctx.stroke();
          }
          const rw = Math.max(px(r.width), unit * 0.35);      // hairline styles still need a visible key
          if (!r.casing) {
            ctx.setLineDash([]); ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = rw + unit * 0.2;
            ctx.beginPath(); ctx.moveTo(sx, cy); ctx.lineTo(sx + sw, cy); ctx.stroke();
          }
          ctx.setLineDash(r.dash ? r.dash.map(v => v * rw) : []);
          ctx.strokeStyle = r.color; ctx.lineWidth = rw;
          ctx.beginPath(); ctx.moveTo(sx, cy); ctx.lineTo(sx + sw, cy); ctx.stroke();
          ctx.setLineDash([]);
        } else if (it.L.kind === 'point') {
          const s = it.L.style;
          const size = Math.max(fs * 0.9, px((s.size || 5) * 2.2));
          drawPointIcon(ctx, s.icon || 'circle', sx + sw / 2, cy, size, it.color, s.casing ? s.casingColor : null);
        } else {
          const s = it.L.style;
          const wpx = Math.max(px(s.width || 2), unit * 0.35);
          ctx.lineCap = s.dash === 'dot' || s.dash === 'dashdot' ? 'round' : 'butt';
          if (s.casing) {
            ctx.setLineDash([]); ctx.strokeStyle = s.casingColor;
            ctx.lineWidth = wpx + px(s.casingWidth * 2);
            ctx.beginPath(); ctx.moveTo(sx, cy); ctx.lineTo(sx + sw, cy); ctx.stroke();
          }
          ctx.setLineDash((DASHES[s.dash] || []).map(v => Math.max(0.01, v) * wpx));
          ctx.strokeStyle = it.color; ctx.lineWidth = wpx;
          ctx.beginPath(); ctx.moveTo(sx, cy); ctx.lineTo(sx + sw, cy); ctx.stroke();
          ctx.setLineDash([]);
          if (it.stripe) {
            const st = bikeStripe(s), bw2 = px(st.bw), off = px(st.off);
            ctx.lineCap = 'round';
            if (st.halo) { ctx.strokeStyle = s.casingColor; ctx.lineWidth = bw2 + px(st.halo * 2); ctx.beginPath(); ctx.moveTo(sx, cy + off); ctx.lineTo(sx + sw, cy + off); ctx.stroke(); }
            ctx.strokeStyle = s.bikeColor; ctx.lineWidth = bw2;
            ctx.beginPath(); ctx.moveTo(sx, cy + off); ctx.lineTo(sx + sw, cy + off); ctx.stroke();
          }
        }
        ctx.fillStyle = clear ? '#ffffff' : ink; ctx.font = `600 ${fs}px "${body}", sans-serif`; ctx.textBaseline = 'middle';
        ctx.fillText(it.label, sx + sw + padX, cy);
      });
      if (c) {
        const cyTop = by + padY + items.length * row + (items.length ? unit : 0);
        if (items.length) { ctx.strokeStyle = clear ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.15)'; ctx.lineWidth = Math.max(1, unit * 0.08); ctx.beginPath(); ctx.moveTo(bx + padX, cyTop - unit * 0.5); ctx.lineTo(bx + bw - padX, cyTop - unit * 0.5); ctx.stroke(); }
        drawCreditLines(c, bx + padX, cyTop);
      }
      if (foot) {
        ctx.fillStyle = clear ? '#ffffff' : ink; ctx.font = `italic 600 ${fs * 0.95}px "${body}", sans-serif`; ctx.textBaseline = 'middle';
        ctx.fillText(foot, bx + padX, by + bh - padY - footH / 2);
      }
    }
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0;
  };
  if (stackTop) { drawLegend(); drawScale(); } else { drawScale(); drawLegend(); }

  if (p.showNorth) {
    const s = unit * 4.2;
    const nx = X + tw - margin - s, ny = Y + margin;
    ctx.fillStyle = panel; roundRect(ctx, nx - s * 0.15, ny, s * 1.3, s * 1.75, unit * 0.6); ctx.fill();
    const cx = nx + s * 0.5, top = ny + s * 0.55, base = ny + s * 1.55;
    ctx.fillStyle = ink;
    ctx.beginPath(); ctx.moveTo(cx, top); ctx.lineTo(cx + s * 0.32, base); ctx.lineTo(cx, base - s * 0.25); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = ink; ctx.lineWidth = unit * 0.15;
    ctx.beginPath(); ctx.moveTo(cx, top); ctx.lineTo(cx - s * 0.32, base); ctx.lineTo(cx, base - s * 0.25); ctx.closePath(); ctx.stroke();
    ctx.font = `700 ${s * 0.42}px "${body}", sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillText('N', cx, ny + s * 0.08); ctx.textAlign = 'left';
  }

  if (credit) {
    const bx = X + tw - margin - credit.w, by = Y + th - margin - credit.h;
    if (p.creditsPlacement === 'clear') {
      ctx.save(); bare(attrSize);
      ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
      if (isWinter(state) && !drawn) { ctx.shadowColor = 'rgba(20,28,36,0.95)'; ctx.shadowBlur = attrSize * 0.35; }   // white words on snow
      let y = by + credit.h;
      const lines = [[credit.cl, 500, attrSize, credit.lh], [credit.fl, 400, fineSize, credit.flh]];
      for (const [ls, weight, size, lh] of lines.reverse()) {
        ctx.font = `${weight} ${size}px "Barlow", sans-serif`;
        for (const l of [...ls].reverse()) {
          y -= lh;
          for (let n = isWinter(state) && !drawn ? 3 : 1; n--;) ctx.fillText(l, X + tw - margin, y + lh / 2);
        }
      }
      ctx.restore();
    } else {
      ctx.fillStyle = panel; roundRect(ctx, bx, by, credit.w, credit.h, unit * 0.4); ctx.fill();
      drawCreditLines(credit, bx + unit, by + attrSize * 0.3);
    }
  }

  if (p.showKey) {
    const fs = unit * 1.15, font = `700 ${fs}px "Libre Caslon Text", "Times New Roman", serif`;
    const t = state.layers.find(l => l.visible && l.kind === 'line' && l.style.bike === 'uses')?.style || {};
    try { await document.fonts.load(font); await document.fonts.load(`700 ${fs}px "${MARK_FONT}"`, MARK); } catch { /* falls back to Times */ }
    const rows = TRAIL_KEY.filter(([use]) => !p.keyWithout?.includes(use));
    ctx.save(); ctx.font = font; drawTrailKey(ctx, X + margin, Y + th - margin, fs, { walk: t.color, bike: t.bikeColor, fourwd: t.fourwdColor },
      rows.map(([use, words]) => [use, words, undefined, t.casingColor]));
    if (geo.bearing) drawCompass(ctx, X + margin + fs * 1.6, Y + th - margin - fs * (keyHeight(rows.length) + 2.1), fs, geo.bearing);
    ctx.restore();
  }

  if (p.showCropMarks && geo.paper.bleed > 0) {
    ctx.strokeStyle = '#000'; ctx.lineWidth = Math.max(1, mm(0.15));
    const L = Math.min(bleed * 0.8, mm(5));
    for (const [x, y] of [[X, Y], [X + tw, Y], [X, Y + th], [X + tw, Y + th]]) {
      const dx = x === X ? -1 : 1, dy = y === Y ? -1 : 1;
      ctx.beginPath();
      ctx.moveTo(x + dx * (bleed - L), y); ctx.lineTo(x + dx * bleed, y);
      ctx.moveTo(x, y + dy * (bleed - L)); ctx.lineTo(x, y + dy * bleed);
      ctx.stroke();
    }
  }
}

// ---- Encoding ----------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Insert a pHYs chunk so print software opens the PNG at the right physical size.
function pngWithDpi(buf, dpi) {
  const src = new Uint8Array(buf);
  const ppm = Math.round(dpi / 0.0254);
  const chunk = new Uint8Array(21);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4);           // 'pHYs'
  dv.setUint32(8, ppm); dv.setUint32(12, ppm); chunk[16] = 1;
  dv.setUint32(17, crc32(chunk.subarray(4, 17)));
  const at = 8 + 25;                                // after signature + IHDR
  const out = new Uint8Array(src.length + 21);
  out.set(src.subarray(0, at)); out.set(chunk, at); out.set(src.subarray(at), at + 21);
  return out;
}

function jpegWithDpi(buf, dpi) {
  const b = new Uint8Array(buf);
  if (b[2] === 0xff && b[3] === 0xe0 && String.fromCharCode(b[6], b[7], b[8], b[9]) === 'JFIF') {
    b[13] = 1; b[14] = dpi >> 8; b[15] = dpi & 255; b[16] = dpi >> 8; b[17] = dpi & 255;
  }
  return b;
}

const toBlob = (canvas, type, q) => new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('Encoding failed — image too large for this browser')), type, q));

let jsPDFPromise = null;
function loadJsPDF() {
  if (!jsPDFPromise) jsPDFPromise = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://unpkg.com/jspdf@2.5.1/dist/jspdf.umd.min.js';
    s.onload = () => res(window.jspdf.jsPDF); s.onerror = () => rej(new Error('Could not load PDF library'));
    document.head.appendChild(s);
  });
  return jsPDFPromise;
}

const QUALITIES = [0.92, 0.85, 0.78, 0.7, 0.62, 0.55, 0.48, 0.4];
const jpegBytes = async (canvas, q) => (await toBlob(canvas, 'image/jpeg', q)).size;

// JPEG quality to use. A fixed setting is used as-is. "Aim for a size" test-encodes a
// sample at falling qualities and picks the best whose projected total fits the target.
export async function pickQuality(sample, totalPx, p) {
  if (p.quality !== 'target') return { q: Number(p.quality) || 0.9, fits: true };
  const target = (p.targetMB || 100) * 1e6 * 0.94;          // leave room for PDF overhead
  const scale = totalPx / (sample.width * sample.height);
  for (const q of QUALITIES) {
    if ((await jpegBytes(sample, q)) * scale <= target) return { q, fits: true };
  }
  return { q: QUALITIES[QUALITIES.length - 1], fits: false };
}

// PNG or JPEG from one finished canvas.
export async function encode(canvas, state) {
  const p = state.print;
  if (p.format === 'png') {
    const blob = await toBlob(canvas, 'image/png');
    return { blob: new Blob([pngWithDpi(await blob.arrayBuffer(), p.dpi)], { type: 'image/png' }), ext: 'png', fits: true };
  }
  const { q, fits } = await pickQuality(canvas, canvas.width * canvas.height, p);
  const jpg = jpegWithDpi(await (await toBlob(canvas, 'image/jpeg', q)).arrayBuffer(), p.dpi);
  return { blob: new Blob([jpg], { type: 'image/jpeg' }), ext: 'jpg', q, fits };
}

// PDF built piece by piece, so it can be far larger than any single canvas.
export async function pdfWriter(state, geo) {
  const p = state.print;
  const JsPDF = await loadJsPDF();
  const { W, H } = geo.paper;
  const doc = new JsPDF({ unit: 'mm', format: [W, H], orientation: W > H ? 'landscape' : 'portrait', compress: true });
  doc.setProperties({ title: p.title || 'Map', creator: 'Trail Map Studio' });
  // Tells the printer where to cut.
  const cut = geo.paper.bleed * 72 / 25.4;
  if (cut) doc.getPageInfo(1).pageContext.trimBox = { bottomLeftX: cut, bottomLeftY: cut, topRightX: W * 72 / 25.4 - cut, topRightY: H * 72 / 25.4 - cut };
  let q = null, fits = true;
  return {
    async add(part, x0, y0, w, h) {
      if (q == null) ({ q, fits } = await pickQuality(part, geo.devW * geo.devH, p));
      const jpg = new Uint8Array(await (await toBlob(part, 'image/jpeg', q)).arrayBuffer());
      doc.addImage(jpg, 'JPEG', x0 / geo.devW * W, y0 / geo.devH * H, w / geo.devW * W, h / geo.devH * H, undefined, 'NONE');
    },
    finish() { return { blob: doc.output('blob'), ext: 'pdf', q, fits }; },
  };
}

// ESRI world file (EPSG:3857) so the export drops straight back into QGIS.
export function worldFile(geo) {
  const R = 6378137;
  const mpp = (2 * Math.PI * R) / (512 * Math.pow(2, geo.exportZoom)) / geo.pr;
  const x = geo.center.lng * Math.PI / 180 * R;
  const y = Math.log(Math.tan(Math.PI / 4 + geo.center.lat * Math.PI / 360)) * R;
  const x0 = x - (geo.devW / 2) * mpp + mpp / 2, y0 = y + (geo.devH / 2) * mpp - mpp / 2;
  return [mpp, 0, 0, -mpp, x0, y0].map(v => v.toFixed(6)).join('\n') + '\n';
}

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
