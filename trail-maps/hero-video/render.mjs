// node render.mjs <region> [--size 1920x1080] [--layout wide|tall] [--frames 0,90,180] [--scale 2] [--out dir]
import { spawn } from 'node:child_process';
import { mkdir, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startStudio, HERE } from './studio.mjs';
import { buildRoutes } from './routes.mjs';
import { readFile } from 'node:fs/promises';
const [region, ...rest] = process.argv.slice(2), opt = {};
for (let i = 0; i < rest.length; i += 2) opt[rest[i].slice(2)] = rest[i + 1];
const [w, h] = (opt.size || '1920x1080').split('x'), layout = opt.layout || 'wide';
const out = opt.out || join(HERE, 'out', region, `${layout}-frames`);
await mkdir(out, { recursive: true });
await writeFile(join(HERE, '.cache', `routes-${region}.json`), JSON.stringify(await buildRoutes(JSON.parse(await readFile(join(HERE, 'regions', `${region}.json`))))));
const chromePath = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = await mkdtemp(join(tmpdir(), 'hero-'));
let last = Date.now(), n = 0, chrome, studio; const t0 = Date.now(), clashes = new Map();
const finish = async code => { clearInterval(watch); const gone = new Promise(r => chrome.once('exit', r)); chrome.kill(); await gone; studio.close(); await rm(profile, { recursive: true, force: true, maxRetries: 5 }); process.exit(code); };
const watch = setInterval(() => { if (Date.now() - last > 180000) { console.log('No frame for 3 minutes, stopping'); finish(1); } }, 5000);
studio = await startStudio({
  onFrame: (f, b) => writeFile(join(out, `${String(f).padStart(5, '0')}.jpg`), b),
  onMessage: m => {
    last = Date.now();
    if (m.error) console.log('!', m.error);
    if (m.clash) for (const c of m.clash) { const v = clashes.get(c) || [m.t, m.t]; v[1] = m.t; clashes.set(c, v); }
    if (m.frame !== undefined && (++n % 60 === 0)) console.log(`${n} frames, ${((Date.now() - t0) / n / 1000).toFixed(2)} s each`);
    if (m.offset > .5) console.log(`! trails sit ${m.offset.toFixed(1)} px off the imagery`);
    if (m.done) { console.log(`${n} frames in ${((Date.now() - t0) / 1000).toFixed(0)} s -> ${out}`); for (const [c, v] of clashes) console.log(`labels overlap: ${c} (${v[0]} to ${v[1]} s)`); finish(0); }
  },
});
const q = new URLSearchParams({ region, w, h, layout, scale: opt.scale || 2, ...(opt.print ? { print: 1 } : {}), ...(opt.frames ? { frames: opt.frames } : {}) });
chrome = spawn(chromePath, ['--headless=new', `--user-data-dir=${profile}`, '--no-first-run', '--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--window-size=2000,1300', `${studio.url}/render.html?${q}`], { stdio: 'ignore' });
