import { describe, expect, it } from "vitest";
import { cottageParts, townCottages } from "./cottages";
import { bakeryDistrict, tileCentre } from "./townLayout";
import { townTheme } from "./townTheme";

const town = bakeryDistrict();

describe("cottages", () => {
  it("builds every house and the bakery, each with walls, a roof, a door and windows", () => {
    const parts = townCottages(town);
    const count = (k: string) => parts.filter((p) => p.kind === k).length;
    const buildings = town.houses.length + town.services.length;
    expect(count("walls")).toBe(buildings);
    expect(count("roof")).toBe(buildings);
    expect(count("door")).toBe(buildings);
    expect(count("window")).toBeGreaterThanOrEqual(2 * buildings);
  });

  it("keeps every part on its own tile", () => {
    for (const b of [...town.houses, ...town.services]) {
      const c = tileCentre(b.i, b.j);
      const style =
        "style" in b
          ? townTheme.cottages.styles[b.style]!
          : townTheme.cottages.bakery;
      for (const p of cottageParts(b.i, b.j, style, !("style" in b))) {
        expect(Math.abs(p.x - c.x) + p.sx / 2).toBeLessThanOrEqual(0.5);
        expect(Math.abs(p.z - c.z) + p.sz / 2).toBeLessThanOrEqual(0.5);
      }
    }
  });

  it("puts the door on the street side, where citizens step out", () => {
    for (const h of town.houses) {
      const style = townTheme.cottages.styles[h.style]!;
      const parts = cottageParts(h.i, h.j, style);
      const walls = parts.find((p) => p.kind === "walls")!;
      const door = parts.find((p) => p.kind === "door")!;
      expect(door.z).toBeGreaterThan(walls.z + walls.sz / 2);
      expect(h.door.z).toBeGreaterThan(door.z);
      expect(Math.abs(h.door.x - door.x)).toBeLessThan(0.05);
    }
  });

  it("lines the bakery's door up with where its citizens walk in", () => {
    const b = town.services[0]!;
    const door = cottageParts(b.i, b.j, townTheme.cottages.bakery, true).find(
      (p) => p.kind === "door",
    )!;
    expect(Math.abs(b.door.x - door.x)).toBeLessThan(0.01);
  });

  it("uses only the palette's colours, never the problem red", () => {
    for (const p of townCottages(town))
      expect(p.color).not.toBe(townTheme.palette.problem);
  });
});
