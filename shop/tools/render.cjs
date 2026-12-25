// Renders saved Trail Map Studio configurations: web previews, or 300 dpi print masters.
// Serve trail-maps/ on :8765 first, then:
//   node shop/tools/render.cjs preview <config.tmap.json> <out.jpg> [dpi=60]
//   node shop/tools/render.cjs detail  <config.tmap.json> <out.jpg>   (160 x 110 mm patch at true print size, 200 dpi)
//   node shop/tools/render.cjs master  <config.tmap.json> <out.pdf> [dpi=300]  (env PAPER=A0 for the big one)
// Masters carry 3 mm of extra map on every side, for the printer to trim off. The map builder's do too.
const { chromium } = require('playwright');
const [mode, config, out, dpiArg] = process.argv.slice(2);
if (!['preview', 'detail', 'master'].includes(mode) || !config || !out) { console.error('usage: render.cjs preview|detail|master <config> <out> [dpi]'); process.exit(1); }
const shop = JSON.parse(require('fs').readFileSync(config, 'utf8')).shop;
// Shop maps are just the map and its trails, with one small title. The credits stay, small and see-through: the data licences need them.
const CLEAN = { title: 'Adventure Trails', titleStyle: 'small', showTitle: true, showLegend: false, showScale: false, showNorth: false,
  showAttribution: true, shortCredits: true, creditsEdited: false, creditsPlacement: 'clear', legendScale: '0.5' };
const A1_TO_A0 = Math.SQRT2, BLEED = 3; // mm
(async () => {
  const t0 = Date.now();
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: 1000, height: 800 } });
  p.on('pageerror', e => console.log('pageerror:', e.message));
  await p.goto(process.env.STUDIO || 'http://localhost:8765/');
  await p.waitForFunction(() => window.__tm && window.__map?.loaded(), null, { timeout: 120000 });
  await p.setInputFiles('#proj-open', config);
  await p.waitForFunction(() => __tm.state.print.title && __tm.state.print.scaleMode === 'fixed', null, { timeout: 30000 });
  await p.evaluate(async ([mode, dpi, limit, detail, a0, bleed, clean]) => {
    const pr = __tm.state.print;
    Object.assign(pr, clean, { bleed: mode === 'master' ? bleed : 0, showCropMarks: false });
    // A0 shows the same area as A1, so the scale shrinks with the paper growing.
    if (a0) Object.assign(pr, { paper: 'A0', scale: Math.round(pr.scale / a0) });
    if (mode === 'detail') {
      Object.assign(pr, { paper: 'custom', customW: 160, customH: 110, orientation: 'landscape', dpi: 200, format: 'jpg', quality: '0.9', showTitle: false, showAttribution: false });
      __map.jumpTo({ center: detail });
    }
    // One look for every shop map: walking, biking and 4WD lines side by side, and white roads over them.
    const { TRAIL_STYLE, ROAD_STYLE } = await import('./js/trail-lines.js');
    const layers = __tm.state.layers;
    for (const L of layers) if (L.kind === 'line' && L.source === 'osm') L.style = { ...L.style, ...TRAIL_STYLE, width: L.style.width };
    layers.unshift({ id: 'roads', name: 'Roads', source: 'osm', kind: 'roads', mode: 'tiles', visible: true, status: 'ok', attribution: '', style: ROAD_STYLE });
    __tm.syncMap();
    window.__tmPartLimit = limit;                     // software GPUs draw huge frames blank
    if (mode === 'preview') Object.assign(pr, { dpi: dpi || 60, format: 'jpg', quality: '0.9' });
    if (mode === 'master') Object.assign(pr, { dpi: dpi || 300, format: 'pdf' });
  }, [mode, +(dpiArg || 0), +(process.env.TM_PART_LIMIT || 2048), shop?.detail, process.env.PAPER === 'A0' ? A1_TO_A0 : 0, BLEED, CLEAN]);
  // Write "4WD access" beside a few of the longest 4WD roads. That needs the whole sheet's roads loaded, so look at all of it once.
  await p.setViewportSize({ width: 1700, height: 1300 });
  const words = await p.evaluate(async () => {
    const { fourwdWords } = await import('./js/trail-lines.js');
    const pr = __tm.state.print, A = { A1: [841, 594], A0: [1189, 841] }[pr.paper] || [pr.customW, pr.customH];
    const [w, h] = pr.orientation === 'portrait' ? [A[1], A[0]] : A, mm = pr.scale / 1000 / 111200;   // degrees of latitude per mm
    const map = __map, view = { center: map.getCenter(), zoom: map.getZoom() }, { lng, lat } = view.center;
    const dy = h / 2 * mm, dx = w / 2 * mm / Math.cos(lat * Math.PI / 180);
    map.resize();
    map.fitBounds([[lng - dx, lat - dy], [lng + dx, lat + dy]], { animate: false, padding: 0 });
    await Promise.race([map.once('idle'), new Promise(r => setTimeout(r, 45000))]);
    // Keep clear of the edges, where the title and credits are.
    const inside = c => Math.abs(c[0] - lng) < dx * 0.9 && Math.abs(c[1] - lat) < dy * 0.88;
    const roads = map.querySourceFeatures('nzt', { sourceLayer: 'trails', filter: ['has', '_4wd'] })
      .map(f => ({ properties: f.properties, geometry: f.geometry }))
      .filter(f => (f.geometry.type === 'LineString' ? f.geometry.coordinates : f.geometry.coordinates.flat()).every(inside));
    const data = fourwdWords(roads, { mm });
    __tm.state.layers.unshift({ id: '4wd-words', name: '4WD access', source: 'file', kind: 'line', visible: true, data, status: 'ok', attribution: '',
      style: { color: '#000000', width: 0, opacity: 1, dash: 'solid', casing: false, casingColor: '#ffffff', casingWidth: 0, colorBy: 'single', bike: 'none', show: 'all', labels: true, labelSize: 10, labelColor: '#8f2a63', labelFont: 'Open Sans Bold' } });
    map.jumpTo(view);
    __tm.syncMap();
    return `${roads.length} 4WD pieces, ${data.features.length} labels`;
  });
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
