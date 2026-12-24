// Envies's icons, from the hub's app kit (PWA piece, hub-apps ADR-028): the app's initial in round dots on a rounded
// square of the manifest's theme_color, written with no dependency (each pixel 4x4 supersampled, then deflated by
// zlib). It writes web/icons/icon.svg, icon-192.png, icon-512.png, icon-maskable-512.png (web/manifest.webmanifest
// lists them) and app.ico (a 256 px PNG in an ICO, the icon of the hub's shortcut, which the manifest key `icon` names, ADR-020).
// install.ps1 runs it once (its step icons); run it again after changing theme_color or short_name, or replace the
// drawing (shapes) with the app's own, as Plantes and Radar did.
//   pnpm icons
//   node tools/make-icons.mjs --manifest web/manifest.webmanifest --out web/icons
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { deflateSync } from "node:zlib";

/** The files written, the manifest's icons and the shortcut's. */
export const ICON_FILES = ["icon.svg", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "app.ico"];

// A 5x7 dot font: each glyph is seven rows of five cells, "#" a dot, rows split by "/".
/** @type {Record<string, string>} */
const FONT = Object.fromEntries(Object.entries({
  A: ".###./#...#/#...#/#####/#...#/#...#/#...#", B: "####./#...#/#...#/####./#...#/#...#/####.",
  C: ".###./#...#/#..../#..../#..../#...#/.###.", D: "####./#...#/#...#/#...#/#...#/#...#/####.",
  E: "#####/#..../#..../####./#..../#..../#####", F: "#####/#..../#..../####./#..../#..../#....",
  G: ".###./#...#/#..../#.###/#...#/#...#/.####", H: "#...#/#...#/#...#/#####/#...#/#...#/#...#",
  I: ".###./..#../..#../..#../..#../..#../.###.", J: "..###/...#./...#./...#./...#./#..#./.##..",
  K: "#...#/#..#./#.#../##.../#.#../#..#./#...#", L: "#..../#..../#..../#..../#..../#..../#####",
  M: "#...#/##.##/#.#.#/#.#.#/#...#/#...#/#...#", N: "#...#/#...#/##..#/#.#.#/#..##/#...#/#...#",
  O: ".###./#...#/#...#/#...#/#...#/#...#/.###.", P: "####./#...#/#...#/####./#..../#..../#....",
  Q: ".###./#...#/#...#/#...#/#.#.#/#..#./.##.#", R: "####./#...#/#...#/####./#.#../#..#./#...#",
  S: ".####/#..../#..../.###./....#/....#/####.", T: "#####/..#../..#../..#../..#../..#../..#..",
  U: "#...#/#...#/#...#/#...#/#...#/#...#/.###.", V: "#...#/#...#/#...#/#...#/#...#/.#.#./..#..",
  W: "#...#/#...#/#...#/#.#.#/#.#.#/#.#.#/.#.#.", X: "#...#/#...#/.#.#./..#../.#.#./#...#/#...#",
  Y: "#...#/#...#/.#.#./..#../..#../..#../..#..", Z: "#####/....#/...#./..#../.#.../#..../#####",
  0: ".###./#...#/#..##/#.#.#/##..#/#...#/.###.", 1: "..#../.##../..#../..#../..#../..#../.###.",
  2: ".###./#...#/....#/...#./..#../.#.../#####", 3: "#####/...#./..#../...#./....#/#...#/.###.",
  4: "...#./..##./.#.#./#..#./#####/...#./...#.", 5: "#####/#..../####./....#/....#/#...#/.###.",
  6: "..##./.#.../#..../####./#...#/#...#/.###.", 7: "#####/....#/...#./..#../.#.../.#.../.#...",
  8: ".###./#...#/#...#/.###./#...#/#...#/.###.", 9: ".###./#...#/#...#/.####/....#/...#./.##..",
}).map(([k, rows]) => [k, rows.replaceAll("/", "")]));

/** The glyph's initial: the first letter or digit of the name, its accents removed, in capitals; null when none. */
export function initialOf(/** @type {string} */ name) {
  const plain = name.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();
  const m = plain.match(/[A-Z0-9]/);
  return m ? m[0] : null;
}

/** "#rrggbb" as [r, g, b]; a colour in another form is refused. */
export function rgb(/** @type {string} */ hex) {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) throw new Error(`make-icons: not a #rrggbb colour: ${hex}`);
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

/** White on a dark colour, near-black on a light one. */
export function inkOn(/** @type {string} */ hex) {
  const [r = 0, g = 0, b = 0] = rgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? "#14161a" : "#ffffff";
}

/**
 * The drawing in a 512 box: a rounded square (the whole square when maskable) and the initial's dots.
 * @param {{ letter: string | null, maskable?: boolean }} o
 */
export function shapes({ letter, maskable = false }) {
  const cell = 40, r = 15;
  const x0 = 256 - (5 * cell) / 2, y0 = 256 - (7 * cell) / 2;
  const glyph = letter ? (FONT[letter] ?? "") : "";
  /** @type {{ cx: number, cy: number }[]} */
  const dots = [];
  for (let i = 0; i < glyph.length; i++) if (glyph[i] === "#") dots.push({ cx: x0 + (i % 5) * cell + cell / 2, cy: y0 + Math.floor(i / 5) * cell + cell / 2 });
  return { radius: maskable ? 0 : 112, cell, r, x0, y0, glyph, dots };
}

/** The SVG icon (the same drawing as the PNGs). */
export function svgIcon(/** @type {{ letter: string | null, color: string }} */ { letter, color }) {
  const s = shapes({ letter });
  const ink = inkOn(color);
  const dots = s.dots.map((d) => `  <circle cx="${d.cx}" cy="${d.cy}" r="${s.r}" fill="${ink}"/>`).join("\n");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">\n  <rect width="512" height="512" rx="${s.radius}" fill="${color}"/>\n${dots}${dots ? "\n" : ""}</svg>\n`;
}

/**
 * A PNG of the drawing, size x size, RGBA.
 * @param {{ size: number, letter: string | null, color: string, maskable?: boolean }} o
 */
export function pngIcon({ size, letter, color, maskable = false }) {
  const s = shapes({ letter, maskable });
  const bg = rgb(color), ink = rgb(inkOn(color));
  const R = s.radius;
  const SS = 4, row = size * 4 + 1;
  const px = Buffer.alloc(size * row);
  const inBox = (/** @type {number} */ x, /** @type {number} */ y) => {
    if (R === 0) return true;
    const qx = Math.max(R - x, 0, x - (512 - R)), qy = Math.max(R - y, 0, y - (512 - R));
    return Math.hypot(qx, qy) <= R;
  };
  const inDot = (/** @type {number} */ x, /** @type {number} */ y) => {
    const col = Math.floor((x - s.x0) / s.cell), line = Math.floor((y - s.y0) / s.cell);
    if (col < 0 || col > 4 || line < 0 || line > 6 || s.glyph[line * 5 + col] !== "#") return false;
    return Math.hypot(x - (s.x0 + col * s.cell + s.cell / 2), y - (s.y0 + line * s.cell + s.cell / 2)) <= s.r;
  };
  for (let y = 0; y < size; y++) {
    px[y * row] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++) {
          const X = ((x + (sx + 0.5) / SS) * 512) / size, Y = ((y + (sy + 0.5) / SS) * 512) / size;
          if (!inBox(X, Y)) continue;
          const c = inDot(X, Y) ? ink : bg;
          r += c[0] ?? 0; g += c[1] ?? 0; b += c[2] ?? 0; a++;
        }
      const o = y * row + 1 + x * 4;
      px[o] = a ? Math.round(r / a) : 0;
      px[o + 1] = a ? Math.round(g / a) : 0;
      px[o + 2] = a ? Math.round(b / a) : 0;
      px[o + 3] = Math.round((a / (SS * SS)) * 255);
    }
  }
  return png(size, size, deflateSync(px, { level: 9 }));
}

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(/** @type {Buffer} */ buf) {
  let c = -1;
  for (const byte of buf) c = (CRC[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(/** @type {string} */ type, /** @type {Buffer} */ data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(/** @type {number} */ w, /** @type {number} */ h, /** @type {Buffer} */ idat) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

/** An ICO holding one 256 px PNG, which Windows reads since Vista (the hub's shortcut). */
export function icoOf(/** @type {Buffer} */ png256) {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(0, 0); // reserved
  head.writeUInt16LE(1, 2); // type: icon
  head.writeUInt16LE(1, 4); // one image
  head.set([0, 0, 0, 0], 6); // width and height 256 (0), no palette, reserved
  head.writeUInt16LE(1, 10); // colour planes
  head.writeUInt16LE(32, 12); // bits per pixel
  head.writeUInt32LE(png256.length, 14);
  head.writeUInt32LE(22, 18); // the PNG starts after the 6-byte header and the 16-byte entry
  return Buffer.concat([head, png256]);
}

/**
 * Reads the manifest (short_name, else name; theme_color) and writes the icons into `out`. Answers the paths written.
 * @param {{ manifest: string, out: string }} o
 */
export function makeIcons({ manifest, out }) {
  const m = JSON.parse(readFileSync(manifest, "utf8"));
  const color = String(m.theme_color ?? "#2f5d8a");
  const letter = initialOf(String(m.short_name ?? m.name ?? ""));
  mkdirSync(out, { recursive: true });
  /** @type {[string, string | Buffer][]} */
  const files = [
    ["icon.svg", svgIcon({ letter, color })],
    ["icon-192.png", pngIcon({ size: 192, letter, color })],
    ["icon-512.png", pngIcon({ size: 512, letter, color })],
    ["icon-maskable-512.png", pngIcon({ size: 512, letter, color, maskable: true })],
    ["app.ico", icoOf(pngIcon({ size: 256, letter, color }))],
  ];
  return files.map(([name, data]) => {
    const path = join(out, name);
    writeFileSync(path, data);
    return path;
  });
}

const main = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (main) {
  const arg = (/** @type {string} */ flag, /** @type {string} */ fallback) => {
    const i = process.argv.indexOf(flag);
    return i >= 0 && process.argv[i + 1] ? String(process.argv[i + 1]) : fallback;
  };
  const root = join(import.meta.dirname, "..");
  for (const p of makeIcons({ manifest: arg("--manifest", join(root, "web", "manifest.webmanifest")), out: arg("--out", join(root, "web", "icons")) })) {
    console.log(`wrote ${p}`);
  }
}
