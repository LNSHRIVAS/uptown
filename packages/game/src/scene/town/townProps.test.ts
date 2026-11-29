import { describe, expect, it } from "vitest";
import { bakeryDistrict, occupied } from "./townLayout";
import { hash2, tileOf, townProps } from "./townProps";
import { townTheme } from "./townTheme";

const town = bakeryDistrict();
const props = townProps(town);
const tile = (i: number, j: number) =>
  town.tiles.find((t) => t.i === i && t.j === j)!;
const buildings = occupied(town);
const trees = props.models.filter((p) =>
  (townTheme.props.trees as readonly string[]).includes(p.model),
);

describe("the district's props", () => {
  it("is the same town on every load", () => {
    expect(townProps(town)).toEqual(props);
    expect(hash2(3, 4, 5)).toBe(hash2(3, 4, 5));
    expect(hash2(3, 4, 5)).not.toBe(hash2(4, 3, 5));
  });

  it("keeps everything inside the district", () => {
    for (const p of [
      ...props.models,
      ...props.benches,
      ...props.mailboxes,
      ...props.seated,
    ]) {
      expect(Math.abs(p.x)).toBeLessThan(town.width / 2);
      expect(Math.abs(p.z)).toBeLessThan(town.depth / 2);
    }
  });

  it("grows trees of at least six kinds, on grass, never on a road or a building", () => {
    expect(new Set(trees.map((t) => t.model)).size).toBeGreaterThanOrEqual(6);
    expect(trees.length).toBeGreaterThan(25);
    for (const t of trees) {
      const { i, j } = tileOf(town, t);
      expect(tile(i, j).model, `${t.model} at ${i},${j}`).toBe("grass");
      expect(buildings.has(`${i},${j}`), `${t.model} at ${i},${j}`).toBe(false);
    }
  });

  it("keeps autumn trees as accents", () => {
    const fall = trees.filter((t) => t.model.endsWith("_fall"));
    expect(fall.length).toBeGreaterThan(0);
    expect(fall.length / trees.length).toBeLessThan(0.25);
  });

  it("gives every house a front path to its door, a mailbox and flowers", () => {
    const paths = props.models.filter((p) => p.model === "path-stones-long");
    expect(paths).toHaveLength(town.houses.length);
    expect(props.mailboxes).toHaveLength(town.houses.length);
    for (const h of town.houses) {
      const path = paths.find(
        (p) =>
          Math.abs(p.x - h.door.x) < 1e-9 && Math.abs(p.z - h.door.z) < 0.5,
      );
      expect(path, h.id).toBeDefined();
      // Between the house and the sidewalk, on its own tile.
      expect(tileOf(town, path!)).toEqual({ i: h.i, j: h.j });
    }
    const flowers = props.models.filter((p) => p.model.startsWith("flower_"));
    expect(flowers.length).toBeGreaterThanOrEqual(town.houses.length);
  });

  it("leaves a gap in each picket fence for the path", () => {
    for (const f of props.models.filter((p) => p.model === "fence")) {
      const { i, j } = tileOf(town, f);
      const house = town.houses.find((h) => h.i === i && h.j === j)!;
      expect(house).toBeDefined();
      const half = (0.48 * townTheme.props.fenceScale) / 2;
      expect(Math.abs(f.x - house.door.x)).toBeGreaterThan(half);
    }
  });

  it("turns the square into a plaza: benches facing the fountain, people sitting on them", () => {
    expect(props.benches.length).toBeGreaterThanOrEqual(3);
    expect(props.seated.length).toBeGreaterThanOrEqual(3);
    const fountain = town.tiles.find((t) => t.model === "pavement-fountain")!;
    for (const b of props.benches) {
      const { i, j } = tileOf(town, b);
      expect(tile(i, j).model.startsWith("pavement"), `${i},${j}`).toBe(true);
      // Facing the fountain: its heading points towards it.
      const fx = fountain.i - (town.width - 1) / 2;
      const fz = fountain.j - (town.depth - 1) / 2;
      const towards = Math.atan2(fx - b.x, fz - b.z);
      const diff = Math.atan2(
        Math.sin(towards - b.heading),
        Math.cos(towards - b.heading),
      );
      expect(Math.abs(diff)).toBeLessThan(Math.PI / 3);
    }
    // Everyone sits on a bench.
    for (const s of props.seated)
      expect(
        props.benches.some((b) => Math.hypot(b.x - s.x, b.z - s.z) < 0.15),
      ).toBe(true);
  });

  it("keeps the plaza's benches clear of the bakery's waiting crowd", () => {
    const slots = town.services[0]!.crowdSlots.slice(
      0,
      townTheme.crowd.max.high,
    );
    for (const b of props.benches)
      for (const s of slots)
        expect(Math.hypot(b.x - s.x, b.z - s.z)).toBeGreaterThan(0.25);
  });
});
