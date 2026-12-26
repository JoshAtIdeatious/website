// Renders saved Trail Map Studio configurations: web previews, or 300 dpi print masters.
// Serve trail-maps/ on :8765 first, then:
//   node shop/tools/render.cjs preview <config.tmap.json> <out.jpg> [dpi=60]
//   node shop/tools/render.cjs wrap    <config.tmap.json> <out.jpg> [dpi=120]  (the sheet plus WRAP mm of map all round, for canvas sides and close-ups)
//   node shop/tools/render.cjs master  <config.tmap.json> <out.pdf> [dpi=300]  (env PAPER=A0 or A2 for the other sizes, SIDES=1 for canvas)
// LOOK=illustrated-summer lays content/looks/illustrated-summer.json over the map first. Without it, the map is drawn as saved: satellite, in summer.
// Masters carry 3 mm of extra map on every side, for the printer to trim off; 40 mm for canvas, to go round its sides. The map builder's do too.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { chromium } = require('playwright');
const [mode, config, out, dpiArg] = process.argv.slice(2);
if (!['preview', 'wrap', 'master'].includes(mode) || !config || !out) { console.error('usage: render.cjs preview|wrap|master <config> <out> [dpi]'); process.exit(1); }
// Shop maps are just the map and its trails, with one small title and a small key to the line colours. The credits stay, small and see-through: the data licences need them.
const CLEAN = { title: 'Adventure Trails', titleStyle: 'small', showTitle: true, showLegend: false, showKey: true, showScale: false, showNorth: false,
  showAttribution: true, shortCredits: true, creditsEdited: false, creditsPlacement: 'clear', legendScale: '0.5' };
// A look is Studio settings to lay over the map's own, plus "trails": { widen, casingWidth } where lines need help standing out,
// and "outline": the trails' outline, white if not given. The same as the map builder's: white on satellite, black on drawn maps; and black on winter satellite, for the snow.
const LOOK = process.env.LOOK || 'satellite-summer';
const { trails: TRAILS = {}, outline: OUTLINE = '#ffffff', ...over } = LOOK === 'satellite-summer' ? {} : JSON.parse(readFileSync(join(__dirname, '../content/looks', `${LOOK}.json`), 'utf8'));
function project() {
  const saved = JSON.parse(readFileSync(config, 'utf8'));
  for (const [k, v] of Object.entries(over)) saved.state[k] = Array.isArray(v) || typeof v !== 'object' ? v : { ...saved.state[k], ...v };
  return { name: 'map.tmap.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(saved)) };
}
const RESIZE = { A0: ['A0', Math.SQRT2], A2: ['A2', Math.SQRT1_2] }[process.env.PAPER], BLEED = 3, SIDES = 40, WRAP = 50; // mm. WRAP is MARGIN in lib/pictures.ts
(async () => {
  const t0 = Date.now();
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: 1000, height: 800 } });
  p.on('pageerror', e => console.log('pageerror:', e.message));
  await p.goto(process.env.STUDIO || 'http://localhost:8765/');
  await p.waitForFunction(() => window.__tm && window.__map?.loaded(), null, { timeout: 120000 });
  await p.setInputFiles('#proj-open', project());
  await p.waitForFunction(() => __tm.state.print.title && __tm.state.print.scaleMode === 'fixed', null, { timeout: 30000 });
  await p.evaluate(async ([mode, dpi, limit, resize, bleed, wrap, clean, { widen = 1, ...trails }]) => {
    const pr = __tm.state.print;
    Object.assign(pr, clean, { bleed: { master: bleed, wrap }[mode] || 0, showCropMarks: false });
    // Every size shows the same area as the A1, so the scale changes with the paper.
    if (resize) Object.assign(pr, { paper: resize[0], scale: Math.round(pr.scale / resize[1]) });
    // One look for every shop map: walking, biking and 4WD lines side by side, and white roads over them.
    const { TRAIL_STYLE, ROAD_STYLE } = await import('./js/trail-lines.js');
    const layers = __tm.state.layers;
    for (const L of layers) if (L.kind === 'line' && L.source === 'osm') L.style = { ...L.style, ...TRAIL_STYLE, ...trails, width: L.style.width * widen };
    layers.unshift({ id: 'roads', name: 'Roads', source: 'osm', kind: 'roads', mode: 'tiles', visible: true, status: 'ok', attribution: '', style: ROAD_STYLE });
    __tm.syncMap();
    window.__tmPartLimit = limit;                     // software GPUs draw huge frames blank
    if (mode === 'preview') Object.assign(pr, { dpi: dpi || 60, format: 'jpg', quality: '0.9' });
    if (mode === 'wrap') Object.assign(pr, { dpi: dpi || 120, format: 'jpg', quality: '0.92' });
    if (mode === 'master') Object.assign(pr, { dpi: dpi || 300, format: 'pdf' });
  }, [mode, +(dpiArg || 0), +(process.env.TM_PART_LIMIT || 2048), RESIZE, process.env.SIDES ? SIDES : BLEED, WRAP, CLEAN, TRAILS]);
  // Write "4WD access" beside a few of the longest 4WD roads. That needs the whole sheet's roads loaded, so look at all of it once.
  await p.setViewportSize({ width: 1700, height: 1300 });
  const words = await p.evaluate(async outline => {
    const { fourwdWords, crowdedTrails } = await import('./js/trail-lines.js');
    const pr = __tm.state.print, A = { A2: [594, 420], A1: [841, 594], A0: [1189, 841] }[pr.paper] || [pr.customW, pr.customH];
    const [w, h] = pr.orientation === 'portrait' ? [A[1], A[0]] : A, mm = pr.scale / 1000 / 111200;   // degrees of latitude per mm
    const map = __map, view = { center: map.getCenter(), zoom: map.getZoom() }, { lng, lat } = view.center;
    // A turned sheet (print.turn) reaches further: dx and dy go to its furthest corners.
    const turn = (pr.turn || 0) * Math.PI / 180, c = Math.cos(turn), s = Math.sin(turn), wide = Math.cos(lat * Math.PI / 180);
    const dy = (h * Math.abs(c) + w * Math.abs(s)) / 2 * mm, dx = (w * Math.abs(c) + h * Math.abs(s)) / 2 * mm / wide;
    if (__tm.state.season === 'winter') {               // a missing winter tile would print as a hole, so refuse
      const area = await fetch('season/winter/area.json').then(r => r.ok ? r.json() : null).catch(() => null);
      if (!area) throw new Error('No winter imagery here yet. Run: python3 trail-maps/tools/build-season.py');
      const [w0, s0, e0, n0] = area.bbox, room = 60 * mm;   // the sheet and its widest margin
      if (lng - dx - room * 1.5 < w0 || lng + dx + room * 1.5 > e0 || lat - dy - room < s0 || lat + dy + room > n0) throw new Error('This map reaches past the winter imagery. Widen AREA in trail-maps/tools/build-season.py and run it again.');
    }
    map.resize();
    map.fitBounds([[lng - dx, lat - dy], [lng + dx, lat + dy]], { animate: false, padding: 0 });
    await Promise.race([map.once('idle'), new Promise(r => setTimeout(r, 45000))]);
    // Keep clear of the edges, where the title and credits are.
    const inside = p => {
      const x = (p[0] - lng) * wide / mm, y = (p[1] - lat) / mm;
      return Math.abs(x * c - y * s) < w / 2 * 0.9 && Math.abs(x * s + y * c) < h / 2 * 0.88;
    };
    const roads = map.querySourceFeatures('nzt', { sourceLayer: 'trails', filter: ['has', '_4wd'] })
      .map(f => ({ properties: f.properties, geometry: f.geometry }))
      .filter(f => (f.geometry.type === 'LineString' ? f.geometry.coordinates : f.geometry.coordinates.flat()).every(inside));
    // The key only lists the kinds of 4WD track this sheet has.
    pr.keyWithout = [['fourwd', f => f.properties._4wd_public], ['fourwdCheck', f => !f.properties._4wd_public]].filter(([, is]) => !roads.some(is)).map(([k]) => k);
    const data = fourwdWords(roads, { mm });
    // Trails packed into a bike park or a small forest get thinner lines, so they don't run together.
    let fine = 0;
    const every = map.querySourceFeatures('nzt', { sourceLayer: 'trails' }).map(f => ({ properties: f.properties, geometry: f.geometry }));
    for (const L of __tm.state.layers) if (L.style?.bike === 'uses') { L.style.fine = crowdedTrails(every, L.style, { mm }); fine += L.style.fine.length; Object.assign(L.style, outline); }
    __tm.state.layers.unshift({ id: '4wd-words', name: '4WD access', source: 'file', kind: 'line', visible: true, data, status: 'ok', attribution: '',
      style: { color: '#000000', width: 0, opacity: 1, dash: 'solid', casing: false, casingColor: '#ffffff', casingWidth: 0, colorBy: 'single', bike: 'none', show: 'all', labels: true, labelSize: 10, labelColor: '#8f2a63', labelFont: 'Open Sans Bold' } });
    map.jumpTo(view);
    __tm.syncMap();
    return `${roads.length} 4WD pieces, ${data.features.length} labels, ${fine} trails drawn fine`;
  }, { casingColor: process.env.OUTLINE || OUTLINE, casingWidth: 0.85, fineCasing: 0.4 });
  console.log(words);
  await p.waitForTimeout(2500);
  const dl = p.waitForEvent('download', { timeout: 0 });
  await p.evaluate(() => { window.__done = null; __tm.runExport().then(() => { window.__done = document.querySelector('#toast').textContent; }); });
  const watch = setInterval(async () => { try { console.log(((Date.now() - t0) / 1000).toFixed(0) + 's', await p.evaluate(() => window.__done || document.querySelector('#export-progress span').textContent)); } catch {} }, 20000);
  const first = await Promise.race([dl, p.waitForFunction(() => window.__done !== null, null, { timeout: 0 }).then(() => null)]);
  const d = first || await Promise.race([dl, new Promise(r => setTimeout(() => r(null), 5000))]);
  clearInterval(watch);
  if (!d) { console.log('export failed:', await p.evaluate(() => window.__done)); await b.close(); process.exit(1); }
  await d.saveAs(out);
  await p.waitForFunction(() => window.__done !== null);
  console.log(out, '|', await p.evaluate(() => window.__done), '|', ((Date.now() - t0) / 1000).toFixed(0) + 's');
  await b.close();
})().catch(e => { console.error(e.message); process.exit(1); });
