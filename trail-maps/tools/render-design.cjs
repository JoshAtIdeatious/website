// Makes the print file for a customer's design, without a screen. Needs playwright.
// Usage: node trail-maps/tools/render-design.cjs <design.json> <out.pdf|png|jpg> [size=A1] [dpi=300] [bleed mm=3, on every side; 40 for a canvas]
// LINZ_KEY (env) is our own LINZ Basemaps key: use it for anything that gets sold.
// It serves trail-maps/ itself. Exits 1 if anything failed or any map tiles never arrived,
// so a gappy sheet can't reach a printer. PART (env) caps each rendered piece in px (default
// 4096): software-drawn Chromium can return blank frames for very large ones.
const { chromium } = require('playwright');
const fs = require('fs'), http = require('http'), path = require('path');
const [file, out, size = 'A1', dpi = '300', bleed = '3'] = process.argv.slice(2);
if (!file || !out) { console.error('usage: render-design.cjs <design.json> <out.pdf|png|jpg> [size] [dpi] [bleed]'); process.exit(1); }
const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.jpg': 'image/jpeg' };

(async () => {
  const design = JSON.parse(fs.readFileSync(file, 'utf8'));
  const server = http.createServer((req, res) => {
    const p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!p.startsWith(ROOT + path.sep) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(res);
  }).listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  let ok = false;
  try {
    const page = await (await browser.newContext({ acceptDownloads: true })).newPage();
    page.on('pageerror', e => console.error('page error:', e.message));
    page.on('console', m => { if (m.text().startsWith('progress ')) console.error(m.text().slice(9)); });
    // Drawn in software, one frame of a big sheet takes most of a second, and MapLibre redraws
    // for every tile that lands. Pace the frames so tiles arrive in batches instead.
    if (process.env.LINZ_KEY) await page.addInitScript(k => { window.TM_CONFIG = { linzKey: k }; }, process.env.LINZ_KEY);
    await page.addInitScript(() => {
      window.requestAnimationFrame = cb => setTimeout(() => cb(performance.now()), 700);
      window.cancelAnimationFrame = id => clearTimeout(id);
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/tools/render-design.html`);
    await page.waitForFunction(() => window.renderDesign, null, { timeout: 60000 });
    const t0 = Date.now(), dl = page.waitForEvent('download', { timeout: 0 });
    dl.catch(() => {});
    const r = await page.evaluate(async ([design, opts, part]) => {
      window.__tmPartLimit = part;
      const { blob, ext, incomplete } = await window.renderDesign(design, { ...opts, onProgress: m => console.log(`progress ${m}`) });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `map.${ext}`; a.click();
      return { mb: blob.size / 1e6, incomplete };
    }, [design, { size, dpi: +dpi, bleed: +bleed, format: path.extname(out).slice(1) }, +(process.env.PART || 4096)]);
    await (await dl).saveAs(out);
    ok = !r.incomplete;
    console.log(`${out}: ${r.mb.toFixed(1)} MB in ${Math.round((Date.now() - t0) / 1000)} s${ok ? '' : '. INCOMPLETE: some map tiles never arrived, run it again'}`);
  } catch (e) { console.error('failed:', e.message); }
  await browser.close(); server.close();
  process.exit(ok ? 0 : 1);
})();
