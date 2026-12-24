// node timing.mjs <region>: when each trail's label spot is in the clear on wide screens and phones, to help choose "draw" times.
import { readFile } from 'node:fs/promises';
import { cameraAt, frame, project, toWorld } from './flight.js';
const R = JSON.parse(await readFile(new URL(`regions/${process.argv[2]}.json`, import.meta.url)));
const clear = { wide: (x, y, F) => x < F.w - 60 && y > 130 && y < F.h - 40 && !(x < 850 && y > 380), tall: (x, y, F) => x > 60 && x < F.w - 60 && y > 130 && y < 620 };
for (const l of [...R.trails, ...R.places]) console.log(l.name.padEnd(28), JSON.stringify(l.draw || '').padEnd(12), Object.entries(clear).map(([shape, ok]) => {
  const F = frame(shape, shape === 'wide' ? 16 / 9 : .6), T = [];
  for (let t = 0; t <= (R.wall ? R.wall.pull[0] + 1 : R.seconds); t += .1) if (ok(...project(cameraAt(R, t, F), F, toWorld(l.at)), F)) T.push(t);
  return `${shape} ${T.length ? `${T[0].toFixed(1)} to ${T.at(-1).toFixed(1)} s` : 'never'}`.padEnd(24);
}).join(''));
const step = t => { const F = frame('wide', 16 / 9), a = cameraAt(R, t, F); const [x, y] = project(cameraAt(R, t + 1 / R.fps, F), F, [a.x, a.y]); return Math.hypot(x - F.cx, y - F.cy).toFixed(1); };
console.log('pixels moved per frame, second by second:', Array.from({ length: R.seconds }, (_, t) => step(t)).join(' '));
