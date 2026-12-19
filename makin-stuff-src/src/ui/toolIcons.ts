// Icons for the modelling toolbar and the view buttons, in the same shaded isometric style as the shape
// catalog: a light top, a mid-tone left face and a deep right face, with a soft outline.

const TOP = "#d4e3ff", LEFT = "#7c9cf0", RIGHT = "#3a64dc", LINE = "#1f47c9", ACCENT = "#ff8a1f", CUT = "#ef5b5b";

const svg = (body: string) =>
  `<svg viewBox="0 0 32 32" width="22" height="22" fill="none" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;

/** An isometric box: top, left and right faces. (cx, cy) is the top face's centre; w, d half-widths; h height. */
function box(cx: number, cy: number, w: number, h: number, opacity = 1): string {
  const t = [[cx, cy - w * 0.5], [cx + w, cy], [cx, cy + w * 0.5], [cx - w, cy]];
  const p = (pts: number[][]) => pts.map((q) => q.join(",")).join(" ");
  return `<g opacity="${opacity}" stroke="${LINE}" stroke-width="0.8">
    <polygon points="${p([t[3], t[2], [t[2][0], t[2][1] + h], [t[3][0], t[3][1] + h]])}" fill="${LEFT}"/>
    <polygon points="${p([t[2], t[1], [t[1][0], t[1][1] + h], [t[2][0], t[2][1] + h]])}" fill="${RIGHT}"/>
    <polygon points="${p(t)}" fill="${TOP}"/></g>`;
}

const ICONS: Record<string, string> = {
  // A construction plane: a translucent panel with its normal arrow
  plane: svg(`<polygon points="4,19 16,25 28,19 16,13" fill="${TOP}" fill-opacity="0.55" stroke="${LINE}" stroke-width="1"/>
    <path d="M16 19 V7" stroke="${RIGHT}" stroke-width="1.8"/><path d="M13 10 16 6.5 19 10" stroke="${RIGHT}" stroke-width="1.8"/>`),
  // A 3D curve through points, rising off a ground panel
  curve: svg(`<polygon points="3,22 15,28 29,22 17,16" fill="${TOP}" fill-opacity="0.35" stroke="${LINE}" stroke-width="0.6"/>
    <path d="M6 20 C 9 10, 15 24, 19 13 S 26 6, 27 9" stroke="${ACCENT}" stroke-width="2.2"/>
    <circle cx="6" cy="20" r="1.8" fill="#fff" stroke="${ACCENT}" stroke-width="1.2"/><circle cx="19" cy="13" r="1.8" fill="#fff" stroke="${ACCENT}" stroke-width="1.2"/><circle cx="27" cy="9" r="1.8" fill="#fff" stroke="${ACCENT}" stroke-width="1.2"/>`),
  // A tube swept round a bend, with its round profile showing at the end
  sweep: svg(`<defs><linearGradient id="tg-sw" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${TOP}"/><stop offset="1" stop-color="${RIGHT}"/></linearGradient></defs>
    <path d="M5 25 C 5 12, 12 7, 24 7" stroke="${LINE}" stroke-width="8.4"/>
    <path d="M5 25 C 5 12, 12 7, 24 7" stroke="url(#tg-sw)" stroke-width="7"/>
    <ellipse cx="24.5" cy="7" rx="2" ry="3.5" fill="${TOP}" stroke="${LINE}" stroke-width="0.9"/>
    <ellipse cx="5" cy="25.5" rx="3.5" ry="1.8" fill="${LEFT}" stroke="${LINE}" stroke-width="0.9"/>`),
  // A solid blending from a square base up to a round top
  loft: svg(`<path d="M6 21 L10 9 L22 9 L26 21 Z" fill="${LEFT}" stroke="${LINE}" stroke-width="0.8"/>
    <path d="M16 21 L26 21 L22 9 L16 9 Z" fill="${RIGHT}" stroke="${LINE}" stroke-width="0.8"/>
    <ellipse cx="16" cy="9" rx="6" ry="2.6" fill="${TOP}" stroke="${LINE}" stroke-width="0.9"/>
    <polygon points="6,21 16,26 26,21 16,16" fill="none" stroke="${LINE}" stroke-width="0.9" stroke-dasharray="1.6 1.4"/>`),
  // Two overlapping blocks (join / cut / intersect)
  boolean: svg(`${box(12, 10, 7, 10)}${box(20, 15, 7, 10, 0.72)}`),
  // A block sliced by a red cutting plane, the top part lifted away
  trim: svg(`${box(16, 16, 9, 8)}${box(16, 8.5, 9, 4, 0.35)}
    <polygon points="3,14.5 16,21 29,14.5 16,8" fill="${CUT}" fill-opacity="0.45" stroke="${CUT}" stroke-width="1"/>`),
  // Views: a shaded cube
  views: svg(box(16, 11, 10, 11)),
  // Display & lighting: a glossy sphere with a highlight
  display: svg(`<defs><radialGradient id="tg-sp" cx="0.35" cy="0.3" r="0.8"><stop offset="0" stop-color="#ffffff"/><stop offset="0.3" stop-color="${TOP}"/><stop offset="1" stop-color="${RIGHT}"/></radialGradient></defs>
    <circle cx="16" cy="16" r="11" fill="url(#tg-sp)" stroke="${LINE}" stroke-width="0.9"/>
    <ellipse cx="16" cy="27.5" rx="8" ry="1.6" fill="${LINE}" opacity="0.18"/>`),
  // Fit / recentre: a cube inside focus brackets
  fit: svg(`${box(16, 12.5, 6.5, 7)}
    <path d="M4 10V4h6M22 4h6v6M28 22v6h-6M10 28H4v-6" stroke="${LINE}" stroke-width="2"/>`),
};

export function toolIcon(name: string): string {
  return ICONS[name] ?? ICONS.views;
}
