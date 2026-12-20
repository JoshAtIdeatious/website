// Headless render of the "Whole of NZ" template with a chosen imagery base.
// Usage (serve trail-maps/ on :8765 first):
//   node tools/render-nz.cjs <outDir> <name> <base> [dpi=150] [crop lon,lat[,zoom]]  (env: DETAIL=0|1, SEA=0 natural sea off, FORMAT=pdf for the template's PDF)
// base: aerial | eox-s2-2016 | s2:<key> (e.g. s2:2026-sum, a season button on the Imagery tab)
// Full sheet: JPEG at <dpi> with imagery detail +1 (same imagery tiles as a 300 dpi print).
// With crop: a 160×110 mm patch at the same scale and 300 dpi (true print size).
// Renders in parts of TM_PART_LIMIT px (default 2048): headless Chromium draws with a
// software GPU, and one A1-sized frame of thousands of tiles comes back blank.
const { chromium } = require('playwright');
const [out, name, base, dpiArg, crop] = process.argv.slice(2);
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: 1400, height: 1000 } });
  p.on('pageerror', e => console.log('pageerror:', e.message));
  p.on('console', m => { if (m.type() === 'error' && !/GL Driver/.test(m.text())) console.log('console:', m.text().slice(0, 300)); });
  await p.goto('http://localhost:8765/');
  await p.waitForFunction(() => window.__map && window.__map.loaded(), null, { timeout: 90000 });
  await p.waitForTimeout(3000);
  await p.evaluate(() => document.querySelector('#tpl-nz').click());
  await p.waitForTimeout(3000);
  if (base.startsWith('s2:')) {
    // The season grid is only built once the Satellite panel is shown.
    await p.evaluate(() => document.querySelector('#kinds [data-kind="satellite"]').click());
    await p.waitForSelector(`#s2-grid [data-s2key="${base.slice(3)}"]`, { state: 'attached', timeout: 10000 });
    await p.evaluate(k => document.querySelector(`#s2-grid [data-s2key="${k}"]`).click(), base.slice(3));
    await p.waitForFunction(() => __tm.state.imagery.base === 's2' && __tm.state.imagery.s2.searchid, null, { timeout: 120000 });
  } else await p.evaluate(id => __tm.setBase(id), base);
  // BIG=labelFactor,lineFactor (e.g. BIG=1.3,1.7): a bolder variant for wall prints.
  if (process.env.BIG) await p.evaluate(([lf, wf]) => {
    const S = __tm.state;
    for (const L of S.layers) {
      const st = L.style;
      if (st.labelSize) st.labelSize *= lf;
      if (L.kind === 'line' && L.id !== undefined && st.great !== undefined) {
        st.width *= wf; if (st.casingWidth) st.casingWidth *= wf; if (st.bikeWidth) st.bikeWidth *= wf;
      }
      if (L.kind === 'point' && st.size) st.size *= Math.sqrt(lf);
    }
    for (const k of ['island', 'water']) S.places.cats[k].size *= lf;
    __tm.syncMap();
  }, process.env.BIG.split(',').map(Number));
  if (process.env.FOOTER) await p.evaluate(t => { __tm.state.print.legendFooter = t; }, process.env.FOOTER);
  const dpi = crop ? 300 : +(dpiArg || 150);
  await p.evaluate(([dpi, crop, DETAIL, SEA, PDF, TMB]) => {
    if (!SEA) __tm.state.sea.natural = false;
    Object.assign(__tm.state.print, { dpi, imageDetail: crop ? 0 : DETAIL }, PDF ? (TMB ? { targetMB: TMB } : {}) : { format: 'jpg', quality: '0.9' });
    if (crop) {
      const [lon, lat, z = 8.5] = crop.split(',').map(Number);
      Object.assign(__tm.state.print, { paper: 'custom', customW: 160, customH: 110, orientation: 'landscape', title: '', showLegend: false, showNorth: false, showScale: false });
      __map.jumpTo({ center: [lon, lat], zoom: z });
    }
    __tm.syncMap();
  }, [dpi, crop || null, +(process.env.DETAIL ?? 1), process.env.SEA !== '0', !crop && process.env.FORMAT === 'pdf', +(process.env.TARGET_MB || 0)]);
  await p.waitForTimeout(5000);
  await p.evaluate(n => { window.__tmPartLimit = n; }, +(process.env.TM_PART_LIMIT || 2048));
  const t0 = Date.now();
  if (!crop && process.env.FORMAT === 'pdf') {
    // Big PDFs go through a real download: too large to hand back through evaluate().
    const dl = p.waitForEvent('download', { timeout: 0 });
    const ok = await p.evaluate(() => __tm.runExport().then(() => true, e => String(e)));
    if (ok !== true) { console.log('export failed:', ok); process.exit(1); }
    const file = `${out}/${name}.pdf`;
    await (await dl).saveAs(file);
    console.log(`${file} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    await b.close();
    return;
  }
  const data = await p.evaluate(async () => {
    const orig = HTMLAnchorElement.prototype.click;
    window.__dl = null;
    HTMLAnchorElement.prototype.click = function () { if (/\.(jpg|png|pdf)$/.test(this.download || '')) window.__dl = this.href; };
    await __tm.runExport();
    HTMLAnchorElement.prototype.click = orig;
    if (!window.__dl) return null;
    const buf = new Uint8Array(await (await fetch(window.__dl)).arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(s);
  });
  if (!data) { console.log('export failed'); process.exit(1); }
  const file = `${out}/${name}.${!crop && process.env.FORMAT === 'pdf' ? 'pdf' : 'jpg'}`;
  require('fs').writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`${file} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  await b.close();
})();
