import { describe, expect, it } from "vitest";
import {
  along,
  assignServices,
  bakeryDistrict,
  occupied,
  pathLength,
  tileCentre,
} from "./townLayout";
import { townTheme } from "./townTheme";

const town = bakeryDistrict();
const tileAt = (i: number, j: number) =>
  town.tiles.find((t) => t.i === i && t.j === j)!;
const isRoad = (i: number, j: number) => tileAt(i, j).model.startsWith("road");

describe("the bakery district", () => {
  it("fills its grid with exactly one tile per cell", () => {
    expect(town.tiles).toHaveLength(town.width * town.depth);
    const keys = new Set(town.tiles.map((t) => `${t.i},${t.j}`));
    expect(keys.size).toBe(town.width * town.depth);
  });

  it("has 8–12 houses of several kinds, a two-tile bakery, a plaza and the data center", () => {
    expect(town.houses.length).toBeGreaterThanOrEqual(8);
    expect(town.houses.length).toBeLessThanOrEqual(12);
    expect(
      new Set(town.houses.map((h) => h.model)).size,
    ).toBeGreaterThanOrEqual(5);
    for (const h of town.houses)
      expect(townTheme.houses.models[h.model], h.model).toBeDefined();
    expect(town.services.map((s) => s.id)).toEqual(["bakery"]);
    expect(town.services[0]!.w).toBe(2);
    expect(town.tiles.some((t) => t.model === "pavement-fountain")).toBe(true);
    // The data center stands at the edge of town.
    const dc = town.dataCenter;
    expect(dc.i + dc.w).toBe(town.width);
  });

  it("puts no two buildings on one tile, and none on a road", () => {
    for (const [key, what] of occupied(town)) {
      expect(what, key).not.toContain("+");
      const [i, j] = key.split(",").map(Number);
      expect(isRoad(i!, j!), `${what} on a road`).toBe(false);
    }
  });

  it("faces every building onto a street", () => {
    for (const b of [...town.houses, ...town.services]) {
      expect(isRoad(b.i, b.j + 1), b.id).toBe(true);
      if ("w" in b) expect(isRoad(b.i + b.w - 1, b.j + 1), b.id).toBe(true);
      // The door is just in front, towards the street.
      expect(b.door.z).toBeGreaterThan(tileCentre(b.i, b.j).z);
    }
  });
});

describe("routes", () => {
  it("lead from every house's door to the bakery's door", () => {
    const bakery = town.services[0]!;
    for (const h of town.houses) {
      const r = town.routes.get(`${h.id}->bakery`)!;
      expect(r[0]).toEqual(h.door);
      expect(r.at(-1)).toEqual(bakery.door);
      expect(pathLength(r)).toBeGreaterThan(1);
    }
  });

  it("stay on sidewalks and doorsteps: every segment runs along x or z", () => {
    for (const r of town.routes.values()) {
      for (let k = 1; k < r.length; k++) {
        const a = r[k - 1]!;
        const b = r[k]!;
        expect(a.x === b.x || a.z === b.z).toBe(true);
      }
    }
  });

  it("walk a polyline by distance, with the heading of each leg", () => {
    const path = [
      { x: 0, z: 0 },
      { x: 2, z: 0 },
      { x: 2, z: 3 },
    ];
    expect(pathLength(path)).toBe(5);
    expect(along(path, 1)).toMatchObject({ x: 1, z: 0 });
    expect(along(path, 1).heading).toBeCloseTo(Math.PI / 2);
    expect(along(path, 3)).toMatchObject({ x: 2, z: 1 });
    expect(along(path, 3).heading).toBeCloseTo(0);
    expect(along(path, 99)).toMatchObject({ x: 2, z: 3 });
    expect(along(path, -1)).toMatchObject({ x: 0, z: 0 });
  });
});

describe("the crowd's place", () => {
  it("lines up from the bakery's door along the sidewalk, then clusters beside it", () => {
    const bakery = town.services[0]!;
    const slots = bakery.crowdSlots;
    expect(slots.length).toBeGreaterThanOrEqual(22);
    // Nearest the door first.
    const dist = slots.map((p) =>
      Math.hypot(p.x - bakery.door.x, p.z - bakery.door.z),
    );
    for (let k = 1; k < townTheme.crowd.lineSlots; k++)
      expect(dist[k]!).toBeGreaterThan(dist[k - 1]!);
    // No two citizens on one spot.
    const keys = new Set(
      slots.map((p) => `${p.x.toFixed(3)},${p.z.toFixed(3)}`),
    );
    expect(keys.size).toBe(slots.length);
  });
});

describe("assignServices", () => {
  it("gives the scenario's entries to the town's service buildings in order", () => {
    expect(
      assignServices(town, ["lb"]).map((s) => [s.building.id, s.entry]),
    ).toEqual([["bakery", "lb"]]);
    // More entries than buildings: the extra services have no building yet.
    expect(assignServices(town, ["lb", "cdn"])).toHaveLength(1);
    expect(assignServices(town, [])).toHaveLength(0);
  });
});
