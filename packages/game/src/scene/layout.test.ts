// Scenario → scene layout: columns by depth, rows by callers, scenario
// positions, cables, instance units and the camera fit.
import { describe, expect, it } from "vitest";
import type { DataCenterMap, MapEdge, MapNode } from "../worker-api";
import {
  autoCells,
  cableRoute,
  clampTarget,
  fitZoom,
  instanceUnits,
  layoutScene,
} from "./layout";
import { theme } from "./theme";

function node(
  id: string,
  kind: string,
  position: MapNode["position"] = null,
): MapNode {
  return { id, kind, name: kind, position };
}
function edge(from: string, to: string, extra: Partial<MapEdge> = {}): MapEdge {
  return { from, to, mode: "sync", filter: null, ...extra };
}

/** database-cascade-cache.json's shape: lb → 3 apps → cache → db. */
const cascade: DataCenterMap = {
  nodes: [
    node("lb", "load-balancer"),
    node("app1", "server"),
    node("app2", "server"),
    node("app3", "server"),
    node("cache", "cache"),
    node("db", "database"),
  ],
  edges: [
    edge("lb", "app1"),
    edge("lb", "app2"),
    edge("lb", "app3"),
    edge("app1", "cache"),
    edge("app2", "cache"),
    edge("app3", "cache"),
    edge("cache", "db"),
  ],
  entries: ["lb"],
};

describe("automatic layout", () => {
  it("puts the entry on the left and each node one column past its deepest caller", () => {
    const cells = autoCells(cascade);
    expect(cells.get("lb")).toEqual({ x: 0, y: 0 });
    expect(["app1", "app2", "app3"].map((id) => cells.get(id)!.x)).toEqual([
      1, 1, 1,
    ]);
    expect(cells.get("cache")!.x).toBe(2);
    expect(cells.get("db")!.x).toBe(3);
  });

  it("centres each column on row 0, in scenario order", () => {
    const cells = autoCells(cascade);
    expect(["app1", "app2", "app3"].map((id) => cells.get(id)!.y)).toEqual([
      -1, 0, 1,
    ]);
    expect(cells.get("cache")!.y).toBe(0);
  });

  it("moves a data store that calls nothing to the rightmost column", () => {
    // uploads with a database: lb → app → db, app → queue → resizer.
    const cells = autoCells({
      nodes: [
        node("lb", "load-balancer"),
        node("app", "server"),
        node("db", "database"),
        node("photos", "queue"),
        node("resizer", "server"),
      ],
      edges: [
        edge("lb", "app"),
        edge("app", "db"),
        edge("app", "photos", { mode: "async" }),
        edge("photos", "resizer"),
      ],
      entries: ["lb"],
    });
    expect(cells.get("resizer")!.x).toBe(3);
    expect(cells.get("db")!.x).toBe(3);
    expect(cells.get("photos")!.x).toBe(2);
  });

  it("orders a column by its callers' rows, so cables do not cross", () => {
    // Two lanes: a → c, b → d, but c and d are listed the other way round.
    const cells = autoCells({
      nodes: [
        node("a", "server"),
        node("b", "server"),
        node("d", "database"),
        node("c", "database"),
      ],
      edges: [edge("a", "c"), edge("b", "d")],
      entries: ["a", "b"],
    });
    expect(cells.get("a")!.y).toBeLessThan(cells.get("b")!.y);
    expect(cells.get("c")!.y).toBeLessThan(cells.get("d")!.y);
  });

  it("lists the entries first in column 0, in the clients' order", () => {
    const cells = autoCells({
      nodes: [
        node("spare", "server"),
        node("cdn", "cdn"),
        node("lb", "load-balancer"),
      ],
      edges: [],
      entries: ["lb", "cdn"],
    });
    expect(cells.get("lb")!.y).toBe(-1);
    expect(cells.get("cdn")!.y).toBe(0);
    expect(cells.get("spare")!.y).toBe(1);
  });

  it("places a single node at the origin", () => {
    const cells = autoCells({
      nodes: [node("app", "server")],
      edges: [],
      entries: ["app"],
    });
    expect(cells.get("app")).toEqual({ x: 0, y: 0 });
  });
});

describe("layoutScene", () => {
  it("maps cells to world units, so x grows downstream", () => {
    const layout = layoutScene(cascade);
    const at = (id: string) => layout.nodes.find((n) => n.id === id)!;
    expect(at("lb")).toMatchObject({ x: 0, z: 0, placedBy: "auto" });
    expect(at("db").x).toBe(3 * theme.layout.cell.x);
    expect(at("app1").z).toBe(-theme.layout.cell.z);
    for (const c of layout.cables) {
      expect(at(c.to).x).toBeGreaterThan(at(c.from).x);
    }
  });

  it("uses a scenario position where a node has one, and the automatic layout elsewhere", () => {
    const layout = layoutScene({
      ...cascade,
      nodes: cascade.nodes.map((n) =>
        n.id === "db" ? { ...n, position: { x: 5, y: 2.5 } } : n,
      ),
    });
    const db = layout.nodes.find((n) => n.id === "db")!;
    expect(db).toMatchObject({
      cell: { x: 5, y: 2.5 },
      x: 5 * theme.layout.cell.x,
      z: 2.5 * theme.layout.cell.z,
      placedBy: "scenario",
    });
    expect(layout.nodes.find((n) => n.id === "cache")!.placedBy).toBe("auto");
  });

  it("draws one cable per edge, marking the async ones", () => {
    const layout = layoutScene({
      nodes: [node("app", "server"), node("q", "queue")],
      edges: [edge("app", "q", { mode: "async", filter: "write" })],
      entries: ["app"],
    });
    expect(layout.cables).toHaveLength(1);
    expect(layout.cables[0]).toMatchObject({ async: true, filter: "write" });
  });

  it("lays parallel cables between the same two nodes side by side", () => {
    const layout = layoutScene({
      nodes: [node("app", "server"), node("db", "database")],
      edges: [
        edge("app", "db", { filter: "read" }),
        edge("app", "db", { filter: "write" }),
      ],
      entries: ["app"],
    });
    const [a, b] = layout.cables.map((c) => c.points[0]!.z);
    expect(Math.abs(a! - b!)).toBeCloseTo(theme.cable.parallelGap);
    expect(a! + b!).toBeCloseTo(0);
  });

  it("spans the ground past the outermost nodes by the margin", () => {
    const layout = layoutScene(cascade);
    expect(layout.bounds).toEqual({
      minX: 0,
      maxX: 3 * theme.layout.cell.x,
      minZ: -theme.layout.cell.z,
      maxZ: theme.layout.cell.z,
    });
    expect(layout.ground.minX).toBe(-theme.layout.groundMargin);
    expect(layout.ground.maxZ).toBe(
      theme.layout.cell.z + theme.layout.groundMargin,
    );
  });

  it("skips an edge to a node it does not know", () => {
    const layout = layoutScene({
      nodes: [node("app", "server")],
      edges: [edge("app", "ghost")],
      entries: ["app"],
    });
    expect(layout.cables).toEqual([]);
  });
});

describe("cableRoute", () => {
  it("turns at the midpoint between the columns, along the floor", () => {
    const points = cableRoute({ x: 0, z: 0 }, { x: 4, z: 2 }, 0.1);
    expect(points).toEqual([
      { x: 0, y: 0.1, z: 0 },
      { x: 2, y: 0.1, z: 0 },
      { x: 2, y: 0.1, z: 2 },
      { x: 4, y: 0.1, z: 2 },
    ]);
  });

  it("runs straight between two nodes on one row or one column", () => {
    expect(cableRoute({ x: 0, z: 1 }, { x: 4, z: 1 }, 0)).toHaveLength(2);
    expect(cableRoute({ x: 2, z: 0 }, { x: 2, z: 3 }, 0)).toHaveLength(2);
  });
});

describe("instanceUnits", () => {
  it("puts servers side by side along z, centred on the node", () => {
    const u = instanceUnits("server", 3);
    expect(u.offsets).toHaveLength(3);
    expect(u.offsets.map((o) => o.z)[1]).toBe(0);
    expect(u.offsets[0]!.z).toBeCloseTo(-u.offsets[2]!.z);
    expect(new Set(u.offsets.map((o) => o.y)).size).toBe(1);
    expect(u.badge).toBeNull();
  });

  it("stacks database instances upwards", () => {
    const u = instanceUnits("database", 2);
    expect(u.offsets[1]!.y).toBeGreaterThan(u.offsets[0]!.y);
    expect(u.offsets.every((o) => o.z === 0)).toBe(true);
    expect(u.top).toBeCloseTo(
      2 * theme.kinds.database.unit[1] + theme.kinds.database.gap,
    );
  });

  it("draws up to the cap and shows a ×N badge beyond it", () => {
    const cap = theme.layout.maxUnitsShown;
    expect(instanceUnits("server", cap).badge).toBeNull();
    const many = instanceUnits("server", cap + 3);
    expect(many.offsets).toHaveLength(cap);
    expect(many.badge).toBe(cap + 3);
  });

  it("shows one ghost unit for a node with no instances", () => {
    const none = instanceUnits("server", 0);
    expect(none.offsets).toHaveLength(1);
    expect(none.ghost).toBe(true);
  });

  it("gives every kind a distinct silhouette and colour, and unknown kinds a fallback", () => {
    const styles = Object.values(theme.kinds);
    expect(new Set(styles.map((s) => s.silhouette)).size).toBe(styles.length);
    expect(new Set(styles.map((s) => s.color)).size).toBe(styles.length);
    expect(instanceUnits("mystery", 1).size).toEqual(theme.fallbackKind.unit);
  });
});

describe("camera", () => {
  it("zooms in on a small data center and out on a big one, within the range", () => {
    const viewport = { width: 1000, height: 700 };
    const small = layoutScene({
      nodes: [node("app", "server")],
      edges: [],
      entries: ["app"],
    });
    const big = layoutScene(cascade);
    expect(fitZoom(small.ground, viewport)).toBeGreaterThan(
      fitZoom(big.ground, viewport),
    );
    const huge = { minX: -1e4, maxX: 1e4, minZ: -1e4, maxZ: 1e4 };
    expect(fitZoom(huge, viewport)).toBe(theme.camera.minZoom);
    const tiny = { minX: 0, maxX: 0.01, minZ: 0, maxZ: 0.01 };
    expect(fitZoom(tiny, viewport)).toBe(theme.camera.maxZoom);
  });

  it("keeps the pan target over the data center", () => {
    const bounds = { minX: 0, maxX: 10, minZ: -2, maxZ: 2 };
    const m = theme.camera.panMargin;
    expect(clampTarget({ x: 5, z: 0 }, bounds)).toEqual({ x: 5, z: 0 });
    expect(clampTarget({ x: -100, z: 100 }, bounds)).toEqual({
      x: -m,
      z: 2 + m,
    });
  });
});
