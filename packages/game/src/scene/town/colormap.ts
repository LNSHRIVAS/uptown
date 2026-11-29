// Kenney's City Kit Suburban colours its models from one small colormap:
// vertical gradient swatches, each model's faces mapped onto a few of them.
// Out of the box its houses are bright green, orange or blue, which clashes
// with the town's palette, so the town repaints the swatches its houses
// use: the roof, the walls, the trim (window frames, base, path stones),
// the wood (fences, trunks, planters) and the foliage. Each swatch keeps
// its own shading (every texel's brightness relative to the swatch's mean)
// in the new colour. Pure: texel data in, texel data out, tested without a
// browser; TownModels.tsx runs it on the loaded texture once per style.
import type { TownTheme } from "./townTheme";

/** A rectangle of the colormap, in texels of a 512 × 512 map (scaled to the real size), and its new colour. */
export interface Swatch {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly color: string;
}

/**
 * The swatches Kenney's suburban houses use (City Kit Suburban 2.0's
 * colormap: 32-texel strips in rows of 128, the first row unused), found
 * from the models' UVs. A strip pair is one swatch and its darker twin.
 */
const STRIPS = {
  roof: { row: 1, from: 0 },
  walls: { row: 2, from: 6 },
  trim: { row: 2, from: 0 },
  wood: { row: 2, from: 8 },
  foliage: { row: 3, from: 2 },
} as const;

const strip = (row: number, from: number, color: string): Swatch => ({
  x0: from * 32,
  y0: row * 128,
  x1: (from + 2) * 32,
  y1: (row + 1) * 128,
  color,
});

/** The suburban colormap repainted for one house style (townTheme.houses.styles). */
export function houseSwatches(style: number, t: TownTheme): Swatch[] {
  const h = t.houses;
  const s = h.styles[style % h.styles.length]!;
  return [
    strip(STRIPS.roof.row, STRIPS.roof.from, s.roof),
    strip(STRIPS.walls.row, STRIPS.walls.from, s.walls),
    strip(STRIPS.trim.row, STRIPS.trim.from, h.trim),
    strip(STRIPS.wood.row, STRIPS.wood.from, h.wood),
    strip(STRIPS.foliage.row, STRIPS.foliage.from, h.foliage),
  ];
}

/** "#rrggbb" → its three bytes. */
export function hexBytes(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

const luma = (r: number, g: number, b: number) =>
  0.299 * r + 0.587 * g + 0.114 * b;

/**
 * Repaints RGBA texels (row-major, `width` × `height`) swatch by swatch:
 * each texel becomes the swatch's colour times its brightness relative to
 * the swatch's mean, so gradients and shading survive. Alpha is kept.
 * Returns a new array.
 */
export function recolour(
  texels: Uint8ClampedArray,
  width: number,
  height: number,
  swatches: readonly Swatch[],
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(texels);
  const kx = width / 512;
  const ky = height / 512;
  for (const s of swatches) {
    const x0 = Math.round(s.x0 * kx);
    const x1 = Math.round(s.x1 * kx);
    const y0 = Math.round(s.y0 * ky);
    const y1 = Math.round(s.y1 * ky);
    let sum = 0;
    let n = 0;
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const i = (y * width + x) * 4;
        sum += luma(texels[i]!, texels[i + 1]!, texels[i + 2]!);
        n++;
      }
    const mean = n === 0 ? 0 : sum / n;
    if (!(mean > 0)) continue;
    // The target in sRGB bytes, as the texels are.
    const [r, g, b] = hexBytes(s.color);
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const i = (y * width + x) * 4;
        const k = Math.min(
          1.25,
          Math.max(
            0.7,
            luma(texels[i]!, texels[i + 1]!, texels[i + 2]!) / mean,
          ),
        );
        out[i] = r * k;
        out[i + 1] = g * k;
        out[i + 2] = b * k;
      }
  }
  return out;
}
