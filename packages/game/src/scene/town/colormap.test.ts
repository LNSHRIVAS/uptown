import { describe, expect, it } from "vitest";
import { hexBytes, houseSwatches, recolour } from "./colormap";
import { townTheme } from "./townTheme";

/** A 512 × 512 map, every texel the same grey but one brighter strip. */
function map(): Uint8ClampedArray {
  const t = new Uint8ClampedArray(512 * 512 * 4);
  for (let y = 0; y < 512; y++)
    for (let x = 0; x < 512; x++) {
      const i = (y * 512 + x) * 4;
      // The roof swatch (x 0–64, y 128–256) runs from green to darker green.
      const roof = x < 64 && y >= 128 && y < 256;
      const v = roof ? 100 + (y - 128) / 2 : 120;
      t[i] = roof ? 60 : v;
      t[i + 1] = roof ? v + 60 : v;
      t[i + 2] = roof ? 80 : v;
      t[i + 3] = 255;
    }
  return t;
}
const at = (t: Uint8ClampedArray, x: number, y: number) => {
  const i = (y * 512 + x) * 4;
  return [t[i]!, t[i + 1]!, t[i + 2]!, t[i + 3]!];
};

describe("repainting Kenney's suburban colormap", () => {
  it("paints the roof swatch in the style's roof colour, keeping its shading", () => {
    const style = townTheme.houses.styles[0]!;
    const out = recolour(map(), 512, 512, houseSwatches(0, townTheme));
    const [r, g, b] = hexBytes(style.roof);
    const top = at(out, 10, 130);
    const bottom = at(out, 10, 250);
    // Hue of the roof colour: terracotta is red > green > blue.
    expect(top[0]!).toBeGreaterThan(top[1]!);
    expect(top[1]!).toBeGreaterThan(top[2]!);
    // The swatch's gradient survives: darker at the top here, lighter below.
    expect(bottom[0]!).toBeGreaterThan(top[0]!);
    // On average it is the roof colour.
    const mid = at(out, 10, 192);
    expect(Math.abs(mid[0]! - r)).toBeLessThan(25);
    expect(Math.abs(mid[1]! - g)).toBeLessThan(25);
    expect(Math.abs(mid[2]! - b)).toBeLessThan(25);
    expect(top[3]).toBe(255);
  });

  it("gives each style its own roof, and the same cream-ish walls", () => {
    const a = recolour(map(), 512, 512, houseSwatches(0, townTheme));
    const b = recolour(map(), 512, 512, houseSwatches(2, townTheme));
    expect(at(a, 10, 192)).not.toEqual(at(b, 10, 192));
    // Walls (x 192–256, y 256–384) take the style's wall colour.
    const [r, g, bl] = hexBytes(townTheme.houses.styles[0]!.walls);
    expect(at(a, 200, 300).slice(0, 3)).toEqual([r, g, bl]);
  });

  it("leaves texels outside the swatches alone, and never uses the problem red", () => {
    const src = map();
    const out = recolour(src, 512, 512, houseSwatches(1, townTheme));
    expect(at(out, 500, 20)).toEqual(at(src, 500, 20));
    for (const s of townTheme.houses.styles.flatMap((_, k) =>
      houseSwatches(k, townTheme),
    ))
      expect(s.color).not.toBe(townTheme.palette.problem);
  });

  it("works on a smaller map at the same proportions", () => {
    const small = new Uint8ClampedArray(64 * 64 * 4).fill(200);
    const out = recolour(small, 64, 64, houseSwatches(0, townTheme));
    const i = (24 * 64 + 2) * 4; // inside the roof swatch
    expect([out[i], out[i + 1], out[i + 2]]).toEqual(
      hexBytes(townTheme.houses.styles[0]!.roof),
    );
  });
});
