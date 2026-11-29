import { describe, expect, it } from "vitest";
import { cottageParts, townCottages } from "./cottages";
import { bakeryDistrict } from "./townLayout";
import { townTheme } from "./townTheme";

const town = bakeryDistrict();
const bakery = town.services[0]!;
const parts = cottageParts(bakery.centre, townTheme.cottages.bakery, true);

describe("the bakery's cottage", () => {
  it("builds each service building with walls, a roof, a door and windows", () => {
    const all = townCottages(town);
    const count = (k: string) => all.filter((p) => p.kind === k).length;
    expect(count("walls")).toBe(town.services.length);
    expect(count("roof")).toBe(town.services.length);
    expect(count("door")).toBe(town.services.length);
    expect(count("window")).toBeGreaterThanOrEqual(2 * town.services.length);
  });

  it("is a landmark: wider than a tile, and keeps to its own tiles", () => {
    const walls = parts.find((p) => p.kind === "walls")!;
    expect(walls.sx).toBeGreaterThan(1);
    for (const p of parts) {
      expect(Math.abs(p.x - bakery.centre.x) + p.sx / 2).toBeLessThanOrEqual(
        bakery.w / 2,
      );
      expect(Math.abs(p.z - bakery.centre.z) + p.sz / 2).toBeLessThanOrEqual(
        0.5,
      );
    }
  });

  it("lines its door up with where its citizens walk in, on the street side", () => {
    const walls = parts.find((p) => p.kind === "walls")!;
    const door = parts.find((p) => p.kind === "door")!;
    expect(Math.abs(bakery.door.x - door.x)).toBeLessThan(0.01);
    expect(door.z).toBeGreaterThan(walls.z + walls.sz / 2);
    expect(bakery.door.z).toBeGreaterThan(door.z);
  });

  it("uses only the palette's colours, never the problem red", () => {
    for (const p of townCottages(town))
      expect(p.color).not.toBe(townTheme.palette.problem);
  });
});
