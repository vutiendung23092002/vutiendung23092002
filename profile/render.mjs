// Draws every card (light and dark) into profile/cards/ and writes README.md.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const here = (p) => new URL(p, import.meta.url);
const require = createRequire(import.meta.url);
const cfg = JSON.parse(await readFile(here('config.json'), 'utf8'));

// ---------- helpers ----------
const LOOP = 14; // seconds: build, hold, clear
const FULL = 1280;
const HALF = 630;
const PAD = 28;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const n2 = (v) => +v.toFixed(2);
const clip = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const fmt = (v) => v.toLocaleString('en-US');

function rng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mix(a, b, t) {
  const ch = (hex, i) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2].map((i) => Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * t).toString(16).padStart(2, '0')).join('')}`;
}

function wrap(text, max) {
  const lines = [''];
  for (const word of text.split(' ')) {
    const line = lines.at(-1);
    if (line && line.length + 1 + word.length > max) lines.push(word);
    else lines[lines.length - 1] = line ? `${line} ${word}` : word;
  }
  return lines;
}

const fonts = Object.fromEntries(
  await Promise.all(
    [400, 700].map(async (w) => [
      w,
      await readFile(require.resolve(`@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${w}-normal.woff2`)),
    ]),
  ),
);

const KEYFRAMES = {
  pop: '0%{opacity:0;transform:scale(.2)}2.5%{opacity:1;transform:scale(1.15)}4%,90%{opacity:1;transform:none}93%,100%{opacity:0;transform:scale(.2)}',
  fade: '0%{opacity:0}4%,90%{opacity:1}94%,100%{opacity:0}',
  rise: '0%{opacity:0;transform:translateX(-14px)}4%,90%{opacity:1;transform:none}94%,100%{opacity:0;transform:none}',
  flip: '0%{opacity:0;transform:scaleX(0)}4%,90%{opacity:1;transform:none}94%,100%{opacity:0;transform:scaleX(0)}',
  drop: '0%{opacity:0;transform:translateY(-90px)}1%{opacity:1}4%{transform:translateY(0)}5%{transform:translateY(-4px)}6%,90%{opacity:1;transform:none}94%,100%{opacity:0;transform:none}',
  draw: '0%{transform:scaleY(0)}10%,90%{transform:none}94%,100%{transform:scaleY(0)}',
  noise: '0%{opacity:0}3%,11%{opacity:1}16%,100%{opacity:0}',
  sweep: '0%{opacity:0}2%{opacity:.6}6%,100%{opacity:0}',
};
// Elements whose finished state is "not there".
const TRANSIENT = new Set(['noise', 'sweep']);

/** One card: `body(ctx)` returns SVG markup. ctx collects text and the animations in use. */
async function card(name, w, h, body) {
  for (const mode of ['light', 'dark']) {
    const c = cfg.colors[mode];
    const used = { 400: new Set(), 700: new Set() };
    const anims = new Set();
    const delays = new Set();
    const ctx = {
      mode,
      c,
      sq: c.squares,
      accent: c.squares[3],
      /** class attribute for an animation that starts after `delay` seconds */
      a(kind, delay = 0) {
        const d = Math.round(delay * 20); // 50 ms steps keep the CSS small
        anims.add(kind);
        delays.add(d);
        return `class="${kind} d${d}"`;
      },
      text(x, y, str, { size = 20, weight = 400, fill = c.text, anchor = 'start' } = {}) {
        for (const ch of String(str)) used[weight].add(ch);
        const extra = `${weight === 700 ? ' font-weight="700"' : ''}${anchor === 'start' ? '' : ` text-anchor="${anchor}"`}`;
        return `<text x="${n2(x)}" y="${n2(y)}" font-size="${size}" fill="${fill}"${extra}>${esc(str)}</text>`;
      },
      rect(x, y, s, fill, { h: rh = s, r = s * 0.2, attr = '' } = {}) {
        return `<rect x="${n2(x)}" y="${n2(y)}" width="${n2(s)}" height="${n2(rh)}" rx="${n2(r)}" fill="${fill}" ${attr}/>`;
      },
      title(str) {
        return ctx.text(PAD, 46, `$ ${str}`, { size: 24, weight: 700 });
      },
      sample() {
        if (!sample) return '';
        return `<rect x="${w - PAD - 122}" y="24" width="122" height="28" rx="6" fill="${c.squares[0]}"/>${ctx.text(w - PAD - 61, 43, 'Sample data', { size: 15, fill: c.muted, anchor: 'middle' })}`;
      },
    };
    const inner = body(ctx);
    let css = 'text{font-family:JBM,ui-monospace,monospace;font-variant-ligatures:none;white-space:pre}';
    for (const weight of [400, 700]) {
      if (!used[weight].size) continue;
      const font = await subsetFont(fonts[weight], [...used[weight]].sort().join(''), { targetFormat: 'woff2' });
      css = `@font-face{font-family:JBM;font-weight:${weight};src:url(data:font/woff2;base64,${font.toString('base64')}) format("woff2")}${css}`;
    }
    for (const kind of anims) {
      css += `@keyframes ${kind}{${KEYFRAMES[kind]}}.${kind}{animation:${kind} ${LOOP}s ease-out infinite backwards;transform-box:fill-box;transform-origin:${kind === 'draw' ? '50% 0' : '50% 50%'}${TRANSIENT.has(kind) ? ';opacity:0' : ''}}`;
    }
    for (const d of [...delays].sort((a, b) => a - b)) css += `.d${d}{animation-delay:${d / 20}s}`;
    css += '@media (prefers-reduced-motion:reduce){*{animation:none!important}}';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><style>${css}</style><rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="16" fill="${c.card}" stroke="${c.border}" stroke-width="2"/>${inner}</svg>\n`;
    await sharp(Buffer.from(svg)).metadata(); // throws if the SVG is not valid
    await writeFile(here(`cards/${name}-${mode}.svg`), svg);
  }
}

// ---------- icons ----------
const LINE_ICONS = {
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16',
  email: 'M3 5h18v14H3zM3 6l9 7 9-7',
  linkedin: 'M3 3h18v18H3zM8 11v6M8 7v.5M12 17v-6M12 14c0-4 5-4 5 0v3',
  link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1',
};
function icon(slug, x, y, size, fill) {
  const logo = simpleIcons[`si${slug[0].toUpperCase()}${slug.slice(1)}`];
  const at = `transform="translate(${n2(x)} ${n2(y)}) scale(${n2(size / 24)})"`;
  if (logo) return `<path ${at} fill="${fill}" d="${logo.path}"/>`;
  return `<path ${at} fill="none" stroke="${fill}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="${LINE_ICONS[slug] ?? LINE_ICONS.link}"/>`;
}

// ---------- data ----------
function sampleData() {
  const rand = rng(23);
  const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
  const count = 364 + today.getUTCDay() + 1;
  const days = Array.from({ length: count }, (_, i) => {
    const streak = i > 250 && i < 272;
    const v = streak || rand() > 0.45 ? 1 + Math.floor(rand() * 9) : 0;
    const date = new Date(today - (count - 1 - i) * 864e5).toISOString().slice(0, 10);
    return { date, count: v, level: Math.ceil(v / 2.5) };
  });
  return {
    commits: 420, prs: 24, issues: 9, stars: 57, repos: 12,
    languages: { TypeScript: 46, JavaScript: 24, CSS: 14, HTML: 10, Other: 6 },
    total: days.reduce((s, d) => s + d.count, 0),
    days,
  };
}
let sample = false;
let data;
try {
  data = JSON.parse(await readFile(here('data/github.json'), 'utf8'));
} catch (err) {
  if (err.code !== 'ENOENT') throw err;
  sample = true;
  data = sampleData();
}

function streaks(days) {
  let longest = { length: 0, start: 0 };
  let run = 0;
  const runs = days.map((d, i) => {
    run = d.count ? run + 1 : 0;
    if (run > longest.length) longest = { length: run, start: i - run + 1 };
    return run;
  });
  // Today may still be empty without breaking the streak.
  const end = days.at(-1).count ? days.length - 1 : days.length - 2;
  const length = runs[end] ?? 0;
  return { longest, current: { length, start: end - length + 1 } };
}

/** Whole percentages that always add up to 100. */
function percentages(languages) {
  const all = Object.entries(languages).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const top = all.slice(0, all.length > 6 ? 5 : 6);
  const rest = all.slice(top.length).reduce((s, [, v]) => s + v, 0);
  if (rest) top.push(['Other', rest]);
  const sum = top.reduce((s, [, v]) => s + v, 0);
  const rows = top.map(([name, v]) => ({ name, exact: (v / sum) * 100, pct: Math.floor((v / sum) * 100) }));
  const left = 100 - rows.reduce((s, r) => s + r.pct, 0);
  [...rows].sort((a, b) => b.exact - b.pct - (a.exact - a.pct)).slice(0, left).forEach((r) => r.pct++);
  return rows;
}

// ---------- photo: 40x40 squares, 0 = background, 1..7 = dark to bright ----------
async function face() {
  const G = 40;
  const S = 6; // samples per square
  const { left, top, size } = cfg.photo.crop;
  const px = await sharp(fileURLToPath(here(cfg.photo.file)))
    .extract({ left, top, width: size, height: size })
    .resize(G * S, G * S)
    .greyscale()
    .raw()
    .toBuffer();
  const W = G * S;
  // Background = bright pixels connected to the top or side edges.
  const bg = new Uint8Array(W * W);
  const queue = [];
  for (let i = 0; i < W; i++) queue.push(i, i * W, i * W + W - 1);
  while (queue.length) {
    const p = queue.pop();
    if (bg[p] || px[p] < 190) continue;
    bg[p] = 1;
    const x = p % W;
    if (x > 0) queue.push(p - 1);
    if (x < W - 1) queue.push(p + 1);
    if (p >= W) queue.push(p - W);
    if (p < W * (W - 1)) queue.push(p + W);
  }
  // The subject's rim catches the background light: leave it out of the tones.
  const nearBg = (x, y) => {
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const [u, v] = [x + dx, y + dy];
      if (u >= 0 && v >= 0 && u < W && v < W && bg[v * W + u]) return true;
    }
    return false;
  };
  const cells = [];
  for (let gy = 0; gy < G; gy++) {
    for (let gx = 0; gx < G; gx++) {
      let sum = 0;
      let n = 0;
      let inner = 0;
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const p = (gy * S + y) * W + gx * S + x;
        if (bg[p]) continue;
        n++;
        if (!nearBg(p % W, Math.floor(p / W))) { sum += px[p]; inner++; }
      }
      cells.push(n < (S * S) / 2 ? -1 : inner ? sum / inner : 0);
    }
  }
  // Rank the tones, so a dark or backlit photo still uses all 7 shades.
  const sorted = cells.filter((v) => v >= 0).sort((a, b) => a - b);
  return cells.map((v) => {
    if (v < 0) return 0;
    const rank = sorted.findIndex((s) => s >= v) / sorted.length;
    return 1 + Math.min(6, Math.floor(rank ** 1.25 * 7));
  });
}

const GLYPHS = {
  A: '01110 10001 10001 11111 10001 10001 10001', B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01110 10001 10000 10000 10000 10001 01110', D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01110 10001 10000 10111 10001 10001 01110', H: '10001 10001 10001 11111 10001 10001 10001',
  I: '11111 00100 00100 00100 00100 00100 11111', J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001', L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001', N: '10001 11001 10101 10101 10011 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110', P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101', R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110', T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110', V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 11011 10001', X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100', Z: '11111 00001 00010 00100 01000 10000 11111',
};

// ---------- cards ----------
await rm(here('cards/'), { recursive: true, force: true });
await mkdir(here('cards/'), { recursive: true });

const faceCells = await face();
await card('header', FULL, 420, ({ mode, sq, c, a, rect, text }) => {
  let out = '';
  // Photo
  const ramp = Array.from({ length: 7 }, (_, i) => {
    const t = 0.6 + (i / 6) * 3.4;
    const k = Math.min(3, Math.floor(t));
    return mix(sq[k], sq[k + 1], t - k);
  });
  const rand = rng(7);
  const bands = new Map();
  faceCells.forEach((v, i) => {
    const x = i % 40;
    const y = Math.floor(i / 40);
    const cell = rect(30 + x * 9, 30 + y * 9, 7.6, v ? ramp[mode === 'dark' ? v - 1 : 7 - v] : sq[0], { r: 1.6 });
    if (!v) out += cell;
    else {
      const d = Math.round((((39 - y) * 0.045 + x * 0.012 + rand() * 0.4)) * 20) / 20;
      bands.set(d, (bands.get(d) ?? '') + cell);
    }
  });
  for (const [d, cells] of bands) out += `<g ${a('fade', d)}>${cells}</g>`;

  // Name
  const cols = [];
  for (const ch of cfg.name.toUpperCase()) {
    if (ch === ' ') { cols.push(0, 0, 0); continue; }
    if (!GLYPHS[ch]) throw new Error(`"name" in config.json can only use A-Z and spaces, found "${ch}"`);
    const rows = GLYPHS[ch].split(' ');
    for (let x = 0; x < 5; x++) cols.push(rows.reduce((m, r, y) => m | (+r[x] << y), 0));
    cols.push(0);
  }
  cols.pop();
  const x0 = 424;
  const width = FULL - 30 - x0;
  const gridCols = Math.max(cols.length + 4, 40);
  const pitch = width / gridCols;
  const s = pitch * 0.84;
  const shift = Math.floor((gridCols - cols.length) / 2);
  const gridH = 11 * pitch;
  const y0 = 210 - (gridH + 92) / 2;
  const noise = rng(42);
  let base = '';
  let lit = '';
  for (let x = 0; x < gridCols; x++) {
    let glow = '';
    for (let y = 0; y < 11; y++) {
      const px = x0 + x * pitch;
      const py = y0 + y * pitch;
      base += rect(px, py, s, sq[0]);
      const on = y >= 2 && y < 9 && ((cols[x - shift] ?? 0) >> (y - 2)) & 1;
      if (noise() > 0.55) lit += rect(px, py, s, sq[1 + Math.floor(noise() * 3)], { attr: a('noise', noise() * 0.8) });
      if (on) {
        lit += rect(px, py, s, sq[3], { attr: a('pop', 1.4 + x * 0.025 + y * 0.02) });
        glow += rect(px, py, s, mode === 'dark' ? '#FFFFFF' : sq[1]);
      }
    }
    if (glow) lit += `<g ${a('sweep', 4.5 + x * 0.025)}>${glow}</g>`;
  }
  out += base + lit;
  const mid = x0 + width / 2;
  const ty = y0 + gridH + (cfg.location ? 48 : 60);
  out += `<g ${a('fade', 2.2)}>${text(mid, ty, cfg.role, { size: 27, weight: 700, anchor: 'middle' })}</g>`;
  if (cfg.location) out += `<g ${a('fade', 2.5)}>${text(mid, ty + 36, cfg.location, { size: 22, fill: c.muted, anchor: 'middle' })}</g>`;
  return out;
});

await card('about', FULL, 88 + cfg.about.length * 56, ({ c, sq, accent, a, rect, text, title }) => {
  const step = 56;
  const y0 = 100;
  let out = title('git log --graph');
  out += `<rect x="42" y="${y0}" width="4" height="${step * (cfg.about.length - 1)}" fill="${sq[2]}" ${a('draw', 0.2)}/>`;
  cfg.about.forEach(({ message, date }, i) => {
    const y = y0 + i * step;
    const d = 0.2 + i * 0.4;
    const hash = createHash('sha1').update(message).digest('hex').slice(0, 7);
    const head = i === 0 ? '(HEAD -> main) ' : '';
    const size = 20;
    const x = 80 + 9 * size * 0.6;
    out += rect(35, y - 9, 18, i === 0 ? sq[4] : accent, { r: 4, attr: a('pop', d) });
    out += `<g ${a('rise', d + 0.1)}>${text(80, y + 7, hash, { size, fill: accent })}`;
    if (head) out += text(x, y + 7, head.trim(), { size, fill: accent });
    out += text(x + head.length * size * 0.6, y + 7, clip(message, 82 - head.length - date.length), { size, weight: 700 });
    out += `${text(FULL - PAD, y + 7, date, { size: 18, fill: c.muted, anchor: 'end' })}</g>`;
  });
  return out;
});

const tools = cfg.stack.slice(0, 16);
// 8 per row; when that would leave a ragged second row, split evenly instead.
const perRow = tools.length > 8 ? Math.ceil(tools.length / 2) : tools.length;
const stackRows = Math.ceil(tools.length / perRow);
await card('stack', FULL, 72 + stackRows * 152 + 14, ({ c, sq, a, rect, text, title }) => {
  const gap = 14;
  const w = (FULL - PAD * 2 - gap * (perRow - 1)) / perRow;
  let out = title('ls stack/');
  tools.forEach((tool, i) => {
    const x = PAD + (i % perRow) * (w + gap);
    const y = 72 + Math.floor(i / perRow) * 152;
    out += `<g ${a('flip', 0.2 + i * 0.14)}>${rect(x, y, w, sq[0], { h: 138, r: 14 })}${icon(tool.icon, x + w / 2 - 27, y + 24, 54, c.text)}${text(x + w / 2, y + 113, tool.name, { size: 19, weight: 700, anchor: 'middle' })}</g>`;
  });
  return out;
});

await card('stats', HALF, 360, ({ c, sq, a, rect, text, title, sample: label }) => {
  const items = [['commits', data.commits], ['PRs', data.prs], ['issues', data.issues], ['stars', data.stars], ['repos', data.repos]];
  const most = Math.max(...items.map(([, v]) => v), 10);
  const colW = (HALF - PAD * 2) / items.length;
  let out = title('git stats') + label();
  items.forEach(([name, value], i) => {
    const mid = PAD + colW * (i + 0.5);
    const rows = value ? Math.max(1, Math.round((Math.log10(value + 1) / Math.log10(most + 1)) * 10)) : 0;
    for (let r = 0; r < rows; r++) {
      const fill = sq[Math.min(4, 1 + Math.floor((r / 10) * 4))];
      let row = '';
      for (let k = 0; k < 3; k++) row += rect(mid - 37 + k * 25.5, 296 - r * 19, 23, fill, { h: 16.5, r: 3 });
      out += `<g ${a('drop', 0.2 + i * 0.2 + r * 0.12)}>${row}</g>`;
    }
    out += `<g ${a('fade', 0.4 + i * 0.2 + rows * 0.12)}>${text(mid, 302 - rows * 19, fmt(value), { size: 22, weight: 700, anchor: 'middle' })}</g>`;
    out += text(mid, 338, name, { size: 19, fill: c.muted, anchor: 'middle' });
  });
  return out;
});

await card('languages', HALF, 360, ({ c, sq, a, rect, text, title, sample: label }) => {
  const rows = percentages(data.languages);
  const shades = [sq[4], sq[3], sq[2], sq[1], c.muted, mix(c.muted, c.card, 0.5)];
  const colors = rows.flatMap((r, i) => Array(r.pct).fill(shades[i]));
  let out = title('cloc --languages') + label();
  for (let i = 0; i < 100; i++) {
    const x = PAD + (i % 10) * 27;
    const y = 72 + Math.floor(i / 10) * 27;
    out += rect(x, y, 23.5, sq[0], { r: 4 });
    if (colors[i]) out += rect(x, y, 23.5, colors[i], { r: 4, attr: a('pop', 0.2 + i * 0.025) });
  }
  rows.forEach((r, i) => {
    const y = 92 + i * 45;
    out += `<g ${a('fade', 0.4 + i * 0.35)}>${rect(326, y - 14, 17, shades[i], { r: 4 })}${text(356, y, clip(r.name, 14), { size: 20, weight: 700 })}${text(HALF - PAD, y, `${r.pct}%`, { size: 20, fill: c.muted, anchor: 'end' })}</g>`;
  });
  if (!rows.length) out += text(326, 210, 'No public code yet', { size: 20, fill: c.muted });
  return out;
});

await card('streak', FULL, 300, ({ c, sq, accent, a, rect, text, title, sample: label }) => {
  const { days } = data;
  const { longest, current } = streaks(days);
  const pitch = 16;
  const y0 = 108;
  const lead = new Date(`${days[0].date}T00:00:00Z`).getUTCDay();
  const day = (i, o = {}) => new Date(`${days[i].date}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', ...o });
  const span = (s) => (s.length ? `${day(s.start)} – ${day(s.start + s.length - 1, { year: 'numeric' })}` : 'no days yet');
  const weeks = new Map();
  let out = title('git log --since="1 year ago"') + label();
  let lit = '';
  let lastMonth = -4;
  days.forEach((d, i) => {
    const col = Math.floor((i + lead) / 7);
    const x = PAD + col * pitch;
    const y = y0 + ((i + lead) % 7) * pitch;
    weeks.set(col, (weeks.get(col) ?? '') + rect(x, y, 13, sq[d.level], { r: 3 }));
    if (d.date.endsWith('-01') && col - lastMonth > 2 && col < 51) {
      out += text(x, y0 - 12, day(i).split(' ')[0], { size: 15, fill: c.muted });
      lastMonth = col;
    }
    const n = i - longest.start;
    if (n >= 0 && n < longest.length) {
      const wait = 1.6 + n * Math.min(0.1, 2.5 / longest.length);
      lit += rect(x, y, 13, sq[4], { r: 3, attr: `stroke="${c.text}" stroke-width="1.5" ${a('pop', wait)}` });
    }
  });
  for (const [col, cells] of weeks) out += `<g ${a('fade', col * 0.025)}>${cells}</g>`;
  out += lit;
  if (longest.length) out += text(PAD, 258, 'outlined squares = longest streak', { size: 16, fill: c.muted });
  const plural = (v) => `${v} day${v === 1 ? '' : 's'}`;
  const year = `${day(0, { year: 'numeric' })} – ${day(days.length - 1, { year: 'numeric' })}`;
  [['total contributions', fmt(data.total), year], ['current streak', plural(current.length), span(current)], ['longest streak', plural(longest.length), span(longest)]].forEach(([k, v, when], i) => {
    const y = 78 + i * 74;
    out += `<g ${a('fade', 0.6 + i * 0.4)}>${text(930, y, k, { size: 16, fill: c.muted })}${text(930, y + 27, v, { size: 26, weight: 700, fill: accent })}${text(930, y + 47, when, { size: 15, fill: c.muted })}</g>`;
  });
  return out;
});

const projects = cfg.projects.slice(0, 4);
if (projects.length) {
  await card('projects', FULL, 84, ({ sq, a, rect, text }) => {
    let out = text(PAD, 51, '$ ls projects/', { size: 24, weight: 700 });
    for (let i = 0; i < 24; i++) out += rect(FULL - PAD - (24 - i) * 18 + 4, 35, 14, sq[1 + (i % 4)], { r: 3, attr: a('pop', 0.2 + i * 0.06) });
    return out;
  });
}
const LANG = { TypeScript: '#3178C6', JavaScript: '#F1E05A', Python: '#3572A5', Java: '#B07219', HTML: '#E34C26', CSS: '#663399', 'C#': '#178600', PHP: '#4F5D95', Go: '#00ADD8', Vue: '#41B883', Dart: '#00B4AB' };
for (const [i, p] of projects.entries()) {
  await card(`project-${i + 1}`, HALF, 250, ({ c, sq, accent, a, rect, text }) => {
    const soon = p.comingSoon;
    let out = rect(PAD, 34, 16, soon ? sq[2] : accent, { r: 4, attr: a('pop', 0.2) });
    out += `<g ${a('rise', 0.3)}>${text(56, 50, soon ? 'Coming soon' : clip(p.name, 34), { size: 24, weight: 700 })}</g>`;
    const lines = wrap(soon ? 'Something new is on the way. It will show up here once the repo is public.' : p.description, 46).slice(0, 3);
    out += `<g ${a('fade', 0.6)}>${lines.map((l, k) => text(PAD, 94 + k * 29, l, { size: 20, fill: c.muted })).join('')}</g>`;
    if (soon) {
      // An unfinished row of squares: a build still in progress.
      for (let k = 0; k < 20; k++) out += rect(PAD + k * 28.9, 196, 24, sq[0], { r: 5 });
      for (let k = 0; k < 8; k++) out += rect(PAD + k * 28.9, 196, 24, sq[1 + Math.floor(k / 4)], { r: 5, attr: a('pop', 0.9 + k * 0.1) });
      return out;
    }
    let x = PAD;
    (p.tags ?? []).slice(0, 3).forEach((tag, k) => {
      const w = tag.length * 9.6 + 22;
      out += `<g ${a('pop', 0.9 + k * 0.15)}>${rect(x, 168, w, sq[0], { h: 28, r: 6 })}${text(x + 11, 187, tag, { size: 16, weight: 700 })}</g>`;
      x += w + 10;
    });
    if (p.language) out += `<g ${a('fade', 1.4)}>${rect(PAD, 211, 14, LANG[p.language] ?? accent, { r: 3 })}${text(PAD + 24, 224, p.language, { size: 18 })}</g>`;
    return out;
  });
}

const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
for (const link of cfg.links) {
  await card(`link-${slugify(link.label)}`, 296, 86, ({ accent, a, text }) => {
    const w = 42 + link.label.length * 14.4;
    const x = (296 - w) / 2;
    return `<g ${a('pop', 0.3)}>${icon(link.icon, x, 28, 30, accent)}</g><g ${a('fade', 0.6)}>${text(x + 42, 52, link.label, { size: 24, weight: 700 })}</g>`;
  });
}

await card('footer', FULL, 160, ({ c, sq, a, rect, text, title }) => {
  const n = 60;
  const pitch = (FULL - PAD * 2 + 4) / n;
  let out = title('git push origin main');
  for (let i = 0; i < n; i++) {
    out += rect(PAD + i * pitch, 68, pitch - 4, sq[0], { h: 30, r: 4 });
    out += rect(PAD + i * pitch, 68, pitch - 4, sq[1 + Math.floor((i / n) * 4)], { h: 30, r: 4, attr: a('pop', 0.2 + i * 0.04) });
  }
  return `${out}<g ${a('fade', 2.8)}>${text(PAD, 134, 'Everything up-to-date', { size: 22, fill: c.muted })}</g>`;
});

// ---------- README ----------
const home = `https://github.com/${cfg.username}`;
function picture(name, alt, width, href) {
  const pic = `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><img src="profile/cards/${name}-light.svg" width="${width}" alt="${esc(alt)}"></picture>`;
  return href ? `<a href="${esc(href)}">${pic}</a>` : pic;
}
const block = (...pics) => `<p align="center">\n${pics.map((p) => `  ${p}`).join('\n')}\n</p>`;
const projectPics = projects.map((p, i) =>
  picture(`project-${i + 1}`, p.comingSoon ? 'Project coming soon' : `${p.name}: ${p.description}`, '49%', p.comingSoon ? `${home}?tab=repositories` : p.url),
);
const { longest, current } = streaks(data.days);
const note = sample ? ' (sample data)' : '';
const readme = [
  '<!-- Generated by profile/render.mjs. Edit profile/config.json instead. -->',
  block(picture('header', [cfg.name, cfg.role, cfg.location].filter(Boolean).join(', '), '100%')),
  block(picture('about', `About me: ${cfg.about.map((l) => `${l.message} (${l.date})`).join('; ')}`, '100%')),
  block(picture('stack', `Stack: ${tools.map((t) => t.name).join(', ')}`, '100%')),
  block(
    picture('stats', `Stats${note}: ${data.commits} commits, ${data.prs} pull requests, ${data.issues} issues, ${data.stars} stars, ${data.repos} repos`, '49%'),
    picture('languages', `Languages${note}: ${percentages(data.languages).map((l) => `${l.name} ${l.pct}%`).join(', ') || 'no public code yet'}`, '49%'),
  ),
  block(picture('streak', `Contributions${note}: ${data.total} in the last year, current streak ${current.length} days, longest streak ${longest.length} days`, '100%')),
  ...(projects.length ? [block(picture('projects', 'Projects', '100%'))] : []),
  ...[0, 2].filter((i) => projectPics[i]).map((i) => block(...projectPics.slice(i, i + 2))),
  ...(cfg.links.length ? [block(...cfg.links.map((l) => picture(`link-${slugify(l.label)}`, l.label, '23%', l.url)))] : []),
  block(picture('footer', 'git push origin main: Everything up-to-date', '100%')),
].join('\n\n');
await writeFile(here('../README.md'), `${readme}\n`);

// ---------- local preview (not committed) ----------
const view = (mode) =>
  readme.replaceAll(/<source[^>]*>/g, '').replaceAll('profile/cards/', 'cards/').replaceAll('-light.svg', `-${mode}.svg`);
await writeFile(
  here('preview.html'),
  `<!doctype html><meta charset="utf-8"><title>Profile preview</title><style>body{margin:0;font:14px system-ui}section{padding:32px 16px}section>div{max-width:846px;margin:auto}p{margin:0 0 16px}img{vertical-align:middle;max-width:100%}.dark{background:#0d1117;color:#f0f6fc}.light{background:#fff;color:#1f2328}</style>
<section class="dark"><div><h3>Dark</h3>${view('dark')}</div></section><section class="light"><div><h3>Light</h3>${view('light')}</div></section>`,
);
console.log(`Cards and README.md written${sample ? ' with sample data' : ''}.`);
