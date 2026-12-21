// Renders saved Trail Map Studio configurations: web previews, or 300 dpi print masters.
// Serve trail-maps/ on :8765 first, then:
//   node shop/tools/render.cjs preview <config.tmap.json> <out.jpg> [dpi=60]
//   node shop/tools/render.cjs detail  <config.tmap.json> <out.jpg>   (160 x 110 mm patch at true print size, 200 dpi)
//   node shop/tools/render.cjs master  <config.tmap.json> <out.pdf>  (env PAPER=A0 for the big one)
const { chromium } = require('playwright');
const [mode, config, out, dpiArg] = process.argv.slice(2);
if (!['preview', 'detail', 'master'].includes(mode) || !config || !out) { console.error('usage: render.cjs preview|detail|master <config> <out> [dpi]'); process.exit(1); }
const shop = JSON.parse(require('fs').readFileSync(config, 'utf8')).shop;
const A1_TO_A0 = Math.SQRT2;
(async () => {
  const t0 = Date.now();
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: 1000, height: 800 } });
  p.on('pageerror', e => console.log('pageerror:', e.message));
  await p.goto(process.env.STUDIO || 'http://localhost:8765/');
  await p.waitForFunction(() => window.__tm && window.__map?.loaded(), null, { timeout: 120000 });
  await p.setInputFiles('#proj-open', config);
  await p.waitForFunction(() => __tm.state.print.title && __tm.state.print.scaleMode === 'fixed', null, { timeout: 30000 });
  await p.evaluate(([mode, dpi, limit, detail, a0]) => {
    const pr = __tm.state.print;
    // A0 shows the same area as A1, so the scale shrinks with the paper growing.
    if (a0) Object.assign(pr, { paper: 'A0', scale: Math.round(pr.scale / a0) });
    if (mode === 'detail') {
      Object.assign(pr, { paper: 'custom', customW: 160, customH: 110, orientation: 'landscape', dpi: 200, format: 'jpg', quality: '0.9',
        showTitle: false, showLegend: false, showScale: false, showNorth: false, showAttribution: false, showFinePrint: false });
      __map.jumpTo({ center: detail });
    }
    window.__tmPartLimit = limit;                     // software GPUs draw huge frames blank
    if (mode === 'preview') Object.assign(__tm.state.print, { dpi, format: 'jpg', quality: '0.9' });
  }, [mode, +(dpiArg || 60), +(process.env.TM_PART_LIMIT || 2048), shop?.detail, process.env.PAPER === 'A0' ? A1_TO_A0 : 0]);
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
