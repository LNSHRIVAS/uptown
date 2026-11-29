// The town's cottages, built in code from boxes and a gabled roof: each
// cottage is a few parts (walls, roof, door, windows, chimney), placed on
// its tile facing the street (+z). Pure data, so the instancing component
// (Cottages.tsx) only copies it into instanced meshes, and the tests can
// check that every cottage fits its tile and faces its street.
import { tileCentre, type TownLayout } from "./townLayout";
import { townTheme as defaultTheme, type TownTheme } from "./townTheme";

/** The bakery's door, west of centre (by its width), towards the waiting line. */
export const BAKERY_DOOR = 0.28;

export type CottagePartKind = "walls" | "roof" | "door" | "window" | "chimney";

/** One part: a unit shape (box, or the roof's prism) moved and scaled into place. */
export interface CottagePart {
  readonly kind: CottagePartKind;
  /** Centre of a box; the middle of the roof's base. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Size along x, y and z. */
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  readonly color: string;
}

export interface CottageStyle {
  readonly walls: string;
  readonly roof: string;
  readonly width: number;
  readonly depth: number;
  readonly wall: number;
  readonly roofHeight: number;
  readonly chimney: boolean;
}

/** A cottage of a style on tile (i, j), front to +z. `shopWindow` for the bakery. */
export function cottageParts(
  i: number,
  j: number,
  style: CottageStyle,
  shopWindow = false,
  t: TownTheme = defaultTheme,
): CottagePart[] {
  const c = t.cottages;
  const centre = tileCentre(i, j);
  const { width: w, depth: d, wall: h } = style;
  // The walls stand back from the street a little, leaving a front step.
  const z = centre.z - 0.5 + c.setback + 0.5 - (1 - d) / 2 + 0.06;
  const x = centre.x;
  const front = z + d / 2;
  const parts: CottagePart[] = [
    { kind: "walls", x, y: h / 2, z, sx: w, sy: h, sz: d, color: style.walls },
    {
      kind: "roof",
      x,
      y: h,
      z,
      sx: w + 2 * c.overhang,
      sy: style.roofHeight,
      sz: d + 2 * c.overhang,
      color: style.roof,
    },
    {
      kind: "door",
      x: shopWindow ? x - w * BAKERY_DOOR : x,
      y: 0.11,
      z: front + 0.006,
      sx: 0.11,
      sy: 0.22,
      sz: 0.02,
      color: c.door,
    },
  ];
  if (shopWindow) {
    parts.push({
      kind: "window",
      x: x + w * 0.14,
      y: 0.17,
      z: front + 0.006,
      sx: w * 0.46,
      sy: 0.16,
      sz: 0.02,
      color: c.window,
    });
  } else {
    for (const side of [-1, 1])
      parts.push({
        kind: "window",
        x: x + side * w * 0.3,
        y: h * 0.55,
        z: front + 0.006,
        sx: 0.1,
        sy: 0.1,
        sz: 0.02,
        color: c.window,
      });
  }
  // A side window, on the east wall the camera sees.
  parts.push({
    kind: "window",
    x: x + w / 2 + 0.006,
    y: h * 0.55,
    z,
    sx: 0.02,
    sy: 0.1,
    sz: 0.12,
    color: c.window,
  });
  if (style.chimney)
    parts.push({
      kind: "chimney",
      x: x - w * 0.28,
      y: h + style.roofHeight * 0.55,
      z: z - d * 0.18,
      sx: 0.07,
      sy: style.roofHeight * 0.9,
      sz: 0.07,
      color: c.chimney,
    });
  return parts;
}

/** Every cottage in the town: the houses and the service buildings. */
export function townCottages(
  layout: TownLayout,
  t: TownTheme = defaultTheme,
): CottagePart[] {
  const styles = t.cottages.styles;
  return [
    ...layout.houses.flatMap((h) =>
      cottageParts(h.i, h.j, styles[h.style % styles.length]!, false, t),
    ),
    ...layout.services.flatMap((s) =>
      cottageParts(s.i, s.j, t.cottages.bakery, true, t),
    ),
  ];
}
