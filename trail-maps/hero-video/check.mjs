// node check.mjs <region>: every trail label must sit on that trail, and its tag must match the trail data.
import { readFile } from 'node:fs/promises';
import { readArea, metres } from './trails.mjs';
const R = JSON.parse(await readFile(new URL(`regions/${process.argv[2]}.json`, import.meta.url)));
const lon = R.trails.map(t => t.at[0]), lat = R.trails.map(t => t.at[1]);
const feats = await readArea([Math.min(...lon) - .1, Math.min(...lat) - .1, Math.max(...lon) + .1, Math.max(...lat) + .1], ['trails'], 12);
let bad = 0;
for (const t of R.trails) {
  let best = [Infinity], km = 0, bike = 0;
  if (t.file) {                                  // hand-checked lines: only the label's spot needs testing
    const d = Math.min(...JSON.parse(await readFile(new URL(t.file, import.meta.url))).lines[t.name].flat().map(p => metres(p, t.at)));
    bad += d > 60; console.log(d > 60 ? '✗' : '✓', t.name, `(${t.tag})`, `label ${Math.round(d)} m from the line`); continue;
  }
  for (const f of feats) {
    if (f.props.name !== t.name && !(f.props._routes || '').includes(t.name)) continue;
    for (const l of f.lines) for (let i = 0; i < l.length; i++) {
      const d = metres(l[i], t.at); if (d < best[0]) best = [d, l[i]];
      if (i) { const k = metres(l[i - 1], l[i]) / 1000; km += k; if (f.props._bike) bike += k; }
    }
  }
  const share = km ? bike / km : 0, issues = [];
  if (!km) issues.push('no such trail here');
  else if (best[0] > 60) issues.push(`label is ${Math.round(best[0])} m off the trail, nearest point ${best[1].map(v => v.toFixed(4))}`);
  if (/bike/i.test(t.tag) && share < .95) issues.push(`only ${Math.round(share * 100)}% is open to bikes`);
  if (/great walk/i.test(t.tag) && !feats.some(f => (f.props._routes || '').match(new RegExp(`GW - \\d+ ${t.name}`)))) issues.push('not tagged as a Great Walk');
  bad += issues.length;
  console.log(issues.length ? '✗' : '✓', t.name, `(${t.tag})`, `${km.toFixed(0)} km here, ${Math.round(share * 100)}% bike`, issues.join('; '));
}
process.exit(bad ? 1 : 0);
