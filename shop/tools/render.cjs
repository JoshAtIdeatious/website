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
// Roads open to 4WDs, each checked against an official page (see the file). Drawn on every shop map they cross.
const roads = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '../../trail-maps/data/4wd.geojson'), 'utf8'));
const FOURWD = '#e23fbf';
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
  await p.evaluate(([mode, dpi, limit, detail, a0, bleed, clean, roads, fourwd]) => {
    const pr = __tm.state.print, step = pr.scale * 0.014 / 111200;   // 14 mm on the A1 sheet
    Object.assign(pr, clean, { bleed: mode === 'master' ? bleed : 0, showCropMarks: false });
    // A0 shows the same area as A1, so the scale shrinks with the paper growing.
    if (a0) Object.assign(pr, { paper: 'A0', scale: Math.round(pr.scale / a0) });
    if (mode === 'detail') {
      Object.assign(pr, { paper: 'custom', customW: 160, customH: 110, orientation: 'landscape', dpi: 200, format: 'jpg', quality: '0.9', showTitle: false, showAttribution: false });
      __map.jumpTo({ center: detail });
    }
    const style = { color: fourwd, width: 2.2, opacity: 1, dash: 'solid', casing: true, casingColor: '#3a1a10', casingWidth: 0.6, colorBy: 'single', bike: 'none', show: 'all',
      labels: false, labelSize: 10, labelColor: '#8a1470', labelFont: 'Open Sans Bold' };
    const layer = (id, data, more) => ({ id, name: '4WD access', source: 'file', kind: 'line', visible: true, data, status: 'ok', attribution: '', style: { ...style, ...more } });
    // The words run along a straightened copy of each road, because the real ones bend too tightly for text.
    const smooth = c => { const out = [c[0]]; for (const q of c) { const l = out[out.length - 1]; if (Math.hypot((q[0] - l[0]) * 0.71, q[1] - l[1]) > step) out.push(q); } return out.length > 1 ? out : c; };
    const words = { ...roads, features: roads.features.map(f => ({ ...f, properties: { name: '4WD access' }, geometry: { ...f.geometry, coordinates: f.geometry.coordinates.map(smooth) } })) };
    __tm.state.layers.unshift(layer('4wd-words', words, { labels: true, width: 0, casing: false }), layer('4wd', roads));
    __tm.syncMap();
    window.__tmPartLimit = limit;                     // software GPUs draw huge frames blank
    if (mode === 'preview') Object.assign(pr, { dpi: dpi || 60, format: 'jpg', quality: '0.9' });
    if (mode === 'master') Object.assign(pr, { dpi: dpi || 300, format: 'pdf' });
  }, [mode, +(dpiArg || 0), +(process.env.TM_PART_LIMIT || 2048), shop?.detail, process.env.PAPER === 'A0' ? A1_TO_A0 : 0, BLEED, CLEAN, roads, FOURWD]);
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
