// Scenario → scene layout: columns by depth, rows by callers, scenario
// positions, cables, instance units and the camera fit.
import { townTheme } from "./town/townTheme";
import { describe, expect, it } from "vitest";
import type { DataCenterMap, MapEdge, MapNode } from "../worker-api";
import {
  autoCells,
  cableRoute,
  clampTarget,
  countCrossings,
  fitView,
  insetsFrom,
  instanceUnits,
  layoutScene,
  pitch,
  screenOffset,
  toPlan,
  toWorld,
  floorTiles,
  groundAt,
  nodeExtent,
  tooltipPlacement,
  type Cable,
  type PlanPoint,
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
  const step = pitch(theme);

  it("maps cells to the plan: u downstream, v to the next row", () => {
    const layout = layoutScene(cascade);
    const at = (id: string) => layout.nodes.find((n) => n.id === id)!;
    expect(at("lb")).toMatchObject({
      u: 0,
      v: 0,
      x: 0,
      z: 0,
      placedBy: "auto",
    });
    expect(at("db").u).toBeCloseTo(3 * step.u);
    expect(at("app1").v).toBeCloseTo(-step.v);
    for (const c of layout.cables) {
      expect(at(c.to).u).toBeGreaterThan(at(c.from).u);
    }
  });

  it("lines up a column perpendicular to the flow, evenly spaced", () => {
    const layout = layoutScene(cascade);
    const apps = layout.nodes.filter((n) => n.kind === "server");
    expect(new Set(apps.map((n) => n.u.toFixed(6))).size).toBe(1);
    const vs = apps.map((n) => n.v).sort((a, b) => a - b);
    expect(vs[1]! - vs[0]!).toBeCloseTo(vs[2]! - vs[1]!);
    // On screen, as in the town's diorama: the flow runs down to the
    // right, a column down to the left.
    const on = (n: { x: number; z: number }) =>
      screenOffset({ x: n.x, y: 0, z: n.z });
    const lb = on(layout.nodes.find((n) => n.id === "lb")!);
    const db = on(layout.nodes.find((n) => n.id === "db")!);
    expect(db.right).toBeGreaterThan(lb.right);
    expect(db.down).toBeGreaterThan(lb.down);
    const [first, , last] = [...apps]
      .sort((a, b) => a.v - b.v)
      .map((n) => on(n));
    expect(last!.right).toBeLessThan(first!.right);
    expect(last!.down).toBeGreaterThan(first!.down);
  });

  it("puts every node on a corner of the floor grid, which runs along the cables", () => {
    const layout = layoutScene(cascade);
    const cell = theme.grid.cellSize;
    const onGrid = (x: number) => {
      expect(x / cell).toBeCloseTo(Math.round(x / cell));
    };
    // The grid's lines are drawn from the floor's centre, along u and v.
    const { centre } = layout.floor;
    onGrid(centre.u);
    onGrid(centre.v);
    for (const n of layout.nodes) {
      onGrid(n.u - centre.u);
      onGrid(n.v - centre.v);
    }
    // Every cable segment runs along u or along v: along a grid line.
    for (const c of layout.cables) {
      for (let i = 1; i < c.plan.length; i++) {
        const du = Math.abs(c.plan[i]!.u - c.plan[i - 1]!.u);
        const dv = Math.abs(c.plan[i]!.v - c.plan[i - 1]!.v);
        expect(Math.min(du, dv)).toBeCloseTo(0);
      }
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
    expect(db).toMatchObject({ cell: { x: 5, y: 2.5 }, placedBy: "scenario" });
    expect(db.u).toBeCloseTo(5 * step.u);
    expect(db.v).toBeCloseTo(2.5 * step.v);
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

  it("fans out as one trunk to a riser past the caller, and fans in on a riser before the callee", () => {
    const layout = layoutScene(cascade);
    const risers = (from: string) =>
      layout.cables
        .filter((c) => c.from === from && c.plan.length > 2)
        .map((c) => c.plan[1]!.u);
    // lb → app1, app3 turn half a column after the lb.
    expect(risers("lb")).toEqual([step.u / 2, step.u / 2]);
    // app1, app3 → cache turn half a column before the cache.
    expect([...risers("app1"), ...risers("app3")]).toEqual([
      1.5 * step.u,
      1.5 * step.u,
    ]);
    // The middle lanes are straight.
    for (const c of layout.cables.filter(
      (c) => c.to === "app2" || c.from === "app2" || c.from === "cache",
    )) {
      expect(c.plan).toHaveLength(2);
    }
    expect(countCrossings(layout.cables)).toBe(0);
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
    const [a, b] = layout.cables.map((c) => c.plan[0]!.v);
    expect(Math.abs(a! - b!)).toBeCloseTo(theme.cable.parallelGap);
    expect(a! + b!).toBeCloseTo(0);
  });

  it("spans the floor past the outermost nodes by the margin", () => {
    const layout = layoutScene(cascade);
    expect(layout.bounds.minU).toBe(0);
    expect(layout.bounds.maxU).toBeCloseTo(3 * step.u);
    expect(layout.bounds.minV).toBeCloseTo(-step.v);
    const { centre, width, depth } = layout.floor;
    const m = theme.layout.groundMargin;
    for (const n of layout.nodes) {
      expect(Math.abs(n.u - centre.u)).toBeLessThanOrEqual(width / 2 - m);
      expect(Math.abs(n.v - centre.v)).toBeLessThanOrEqual(depth / 2 - m);
    }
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

describe("plan and world", () => {
  it("round-trips, and lays the plan along the world's axes", () => {
    const p = { u: 3, v: -2 };
    const back = toPlan(toWorld(p));
    expect(back.u).toBeCloseTo(3);
    expect(back.v).toBeCloseTo(-2);
    expect(toWorld({ u: 2, v: 1 }, 0.5)).toEqual({ x: 2, y: 0.5, z: 1 });
  });

  it("sees the room at the town's angle", () => {
    expect(theme.camera.direction).toEqual(townTheme.camera.direction);
  });

  it("finds the ground point under any screen offset", () => {
    for (const p of [
      { x: 3, y: 0, z: -2 },
      { x: -5, y: 0, z: 7 },
    ]) {
      const s = screenOffset(p);
      const g = groundAt(s.right, s.down);
      expect(g.x).toBeCloseTo(p.x);
      expect(g.z).toBeCloseTo(p.z);
    }
  });
});

describe("floorTiles", () => {
  it("lays one tile per cell in a checker, the same every time", () => {
    const cell = theme.grid.cellSize;
    const tiles = floorTiles(4 * cell, 2 * cell);
    expect(tiles).toHaveLength(8);
    expect(floorTiles(4 * cell, 2 * cell)).toEqual(tiles);
    expect(tiles[0]).toMatchObject({ x: -1.5 * cell, z: -0.5 * cell });
    // Neighbours differ in base colour; every tile is a #rrggbb colour.
    expect(tiles[0]!.color).not.toBe(tiles[1]!.color);
    for (const t of tiles) expect(t.color).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe("cableRoute", () => {
  it("runs along the caller's row, the riser, then the callee's row", () => {
    expect(cableRoute({ u: 0, v: 0 }, { u: 4, v: 2 }, 1)).toEqual([
      { u: 0, v: 0 },
      { u: 1, v: 0 },
      { u: 1, v: 2 },
      { u: 4, v: 2 },
    ]);
  });

  it("runs straight between two nodes on one row or one column", () => {
    expect(cableRoute({ u: 0, v: 1 }, { u: 4, v: 1 }, 2)).toHaveLength(2);
    expect(cableRoute({ u: 2, v: 0 }, { u: 2, v: 3 }, 1)).toHaveLength(2);
  });
});

describe("countCrossings", () => {
  const cable = (plan: PlanPoint[]): Cable => ({
    from: "a",
    to: "b",
    async: false,
    filter: null,
    plan,
    points: [],
  });

  it("counts two cables crossing in an X", () => {
    expect(
      countCrossings([
        cable([
          { u: 0, v: 0 },
          { u: 2, v: 2 },
        ]),
        cable([
          { u: 0, v: 2 },
          { u: 2, v: 0 },
        ]),
      ]),
    ).toBe(1);
  });

  it("does not count a shared trunk or a branch leaving it", () => {
    const trunk = [
      { u: 0, v: 0 },
      { u: 1, v: 0 },
    ];
    expect(
      countCrossings([
        cable([...trunk, { u: 1, v: -1 }, { u: 2, v: -1 }]),
        cable([...trunk, { u: 2, v: 0 }]),
        cable([...trunk, { u: 1, v: 1 }, { u: 2, v: 1 }]),
      ]),
    ).toBe(0);
  });

  it("finds the crossing when a lane jumps over another", () => {
    // a → d on the bottom row and b → c from the bottom to the top: the
    // riser of one cuts the row of the other.
    expect(
      countCrossings([
        cable([
          { u: 0, v: -1 },
          { u: 1, v: -1 },
          { u: 1, v: 1 },
          { u: 2, v: 1 },
        ]),
        cable([
          { u: 0, v: 0 },
          { u: 2, v: 0 },
        ]),
      ]),
    ).toBe(1);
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

  it("keeps red for problems: no component is coloured red", () => {
    for (const style of [...Object.values(theme.kinds), theme.fallbackKind]) {
      const h = hue(style.color);
      expect(h === null || (h > 20 && h < 340), style.color).toBe(true);
    }
    // The "off" sign is the red.
    expect(hue(theme.colors.offBackground)).not.toBeNull();
  });

  it("gives every kind a distinct silhouette and colour, and unknown kinds a fallback", () => {
    const styles = Object.values(theme.kinds);
    expect(new Set(styles.map((s) => s.silhouette)).size).toBe(styles.length);
    expect(new Set(styles.map((s) => s.color)).size).toBe(styles.length);
    expect(instanceUnits("mystery", 1).size).toEqual(theme.fallbackKind.unit);
  });
});

describe("camera", () => {
  const viewport = { width: 1000, height: 700 };

  it("fits the nodes to the viewport, centred, with the padding clear", () => {
    const layout = layoutScene(cascade);
    const view = fitView(layout.nodes, viewport);
    const pad = theme.camera.fitPaddingPx;
    const r = theme.camera.fitNodeRadius;
    const t = screenOffset(view.target);
    const px: { x: number; y: number }[] = [];
    for (const n of layout.nodes)
      for (const du of [-r, r])
        for (const dv of [-r, r])
          for (const y of [0, theme.camera.fitHeight]) {
            const s = screenOffset(toWorld({ u: n.u + du, v: n.v + dv }, y));
            px.push({
              x: viewport.width / 2 + (s.right - t.right) * view.zoom,
              y: viewport.height / 2 + (s.down - t.down) * view.zoom,
            });
          }
    const xs = px.map((p) => p.x);
    const ys = px.map((p) => p.y);
    for (const v of xs) expect(v).toBeGreaterThanOrEqual(pad - 1e-6);
    for (const v of xs)
      expect(v).toBeLessThanOrEqual(viewport.width - pad + 1e-6);
    for (const v of ys) expect(v).toBeGreaterThanOrEqual(pad - 1e-6);
    for (const v of ys)
      expect(v).toBeLessThanOrEqual(viewport.height - pad + 1e-6);
    // Fills the width or the height (whichever binds), not half the canvas.
    const fillsWidth = Math.abs(Math.min(...xs) - pad) < 1e-6;
    const fillsHeight = Math.abs(Math.min(...ys) - pad) < 1e-6;
    expect(fillsWidth || fillsHeight).toBe(true);
    // Centred: the margins left and right match, and top and bottom.
    expect(Math.min(...xs)).toBeCloseTo(viewport.width - Math.max(...xs));
    expect(Math.min(...ys)).toBeCloseTo(viewport.height - Math.max(...ys));
  });

  it("fits the nodes in the space the panels leave free, centred there", () => {
    const layout = layoutScene(cascade);
    const insets = { left: 380, right: 0, top: 60, bottom: 70 };
    const view = fitView(layout.nodes, viewport, theme, insets);
    const free = fitView(layout.nodes, {
      width: viewport.width - 380,
      height: viewport.height - 130,
    });
    // The same zoom as a canvas the size of the free part...
    expect(view.zoom).toBeCloseTo(free.zoom);
    // ...and the nodes' middle lands in the free part's middle.
    const r = theme.camera.fitNodeRadius;
    const t = screenOffset(view.target);
    const xs: number[] = [];
    for (const n of layout.nodes)
      for (const du of [-r, r]) {
        const s = screenOffset(toWorld({ u: n.u + du, v: n.v }));
        xs.push(viewport.width / 2 + (s.right - t.right) * view.zoom);
      }
    const mid = (Math.min(...xs) + Math.max(...xs)) / 2;
    expect(mid).toBeCloseTo(380 + (viewport.width - 380) / 2, 0);
    for (const x of xs) expect(x).toBeGreaterThan(380);
  });

  it("fits the whole room when given its floor", () => {
    const layout = layoutScene(cascade);
    const nodesOnly = fitView(layout.nodes, viewport);
    const room = fitView(
      layout.nodes,
      viewport,
      theme,
      undefined,
      layout.floor,
    );
    expect(room.zoom).toBeLessThan(nodesOnly.zoom);
  });

  it("charges each panel to the edge it sits against", () => {
    const vp = { width: 1440, height: 900 };
    const insets = insetsFrom(vp, [
      // The engineer panel, a tall card on the left.
      { left: 12, top: 54, right: 380, bottom: 580 },
      // The controls panel, the full height on the right.
      { left: 1088, top: 0, right: 1440, bottom: 900 },
      // The HUD, along the top.
      { left: 504, top: 10, right: 935, bottom: 52 },
      // The back-to-town button, at the bottom.
      { left: 646, top: 846, right: 794, bottom: 884 },
      // Something off screen, and something in the middle: ignored.
      { left: -300, top: 0, right: -10, bottom: 900 },
      { left: 600, top: 400, right: 800, bottom: 500 },
    ]);
    expect(insets).toEqual({ left: 380, right: 352, top: 52, bottom: 54 });
    expect(insetsFrom(vp, [])).toEqual({
      left: 0,
      right: 0,
      top: 0,
      bottom: 0,
    });
  });

  it("zooms in on a small data center and out on a big one, within the range", () => {
    const small = layoutScene({
      nodes: [node("app", "server")],
      edges: [],
      entries: ["app"],
    });
    const big = layoutScene(cascade);
    expect(fitView(small.nodes, viewport).zoom).toBeGreaterThan(
      fitView(big.nodes, viewport).zoom,
    );
    expect(fitView(small.nodes, { width: 1e5, height: 1e5 }).zoom).toBe(
      theme.camera.maxZoom,
    );
    expect(fitView(big.nodes, { width: 120, height: 120 }).zoom).toBe(
      theme.camera.minZoom,
    );
  });

  it("keeps the pan target over the nodes", () => {
    const bounds = { minU: 0, maxU: 10, minV: -2, maxV: 2 };
    const m = theme.camera.panMargin;
    const inside = toWorld({ u: 5, v: 0 });
    const kept = clampTarget(inside, bounds);
    expect(kept.x).toBeCloseTo(inside.x);
    expect(kept.z).toBeCloseTo(inside.z);
    const far = toPlan(clampTarget(toWorld({ u: -100, v: 100 }), bounds));
    expect(far.u).toBeCloseTo(-m);
    expect(far.v).toBeCloseTo(2 + m);
  });
});

/** The hue of a #rrggbb colour in degrees, or null for a grey. */
function hue(hex: string): number | null {
  const [r, g, b] = [1, 3, 5].map(
    (i) => parseInt(hex.slice(i, i + 2), 16) / 255,
  );
  const max = Math.max(r!, g!, b!);
  const min = Math.min(r!, g!, b!);
  if (max - min < 0.08) return null;
  const d = max - min;
  const h =
    max === r
      ? ((g! - b!) / d) % 6
      : max === g
        ? (b! - r!) / d + 2
        : (r! - g!) / d + 4;
  return (h * 60 + 360) % 360;
}

describe("tooltipPlacement", () => {
  const viewport = { width: 1000, height: 700 };
  const tip = { width: 200, height: 110 };
  const overlaps = (
    a: { left: number; top: number; right: number; bottom: number },
    b: { left: number; top: number; right: number; bottom: number },
  ) =>
    a.left < b.right &&
    b.left < a.right &&
    a.top < b.bottom &&
    b.top < a.bottom;

  it("never covers the node it describes, wherever the node is", () => {
    for (let x = 0; x <= 960; x += 40) {
      for (let y = 0; y <= 660; y += 60) {
        const node = { left: x, top: y, right: x + 40, bottom: y + 40 };
        const p = tooltipPlacement(node, tip, viewport);
        const rect = {
          left: p.left,
          top: p.top,
          right: p.left + tip.width,
          bottom: p.top + tip.height,
        };
        expect(overlaps(rect, node), `node at ${x}, ${y}`).toBe(false);
      }
    }
  });

  it("prefers the right, then the left, staying on screen", () => {
    const mid = { left: 400, top: 300, right: 460, bottom: 380 };
    expect(tooltipPlacement(mid, tip, viewport)).toMatchObject({
      side: "right",
      left: 472,
    });
    const edge = { left: 880, top: 300, right: 940, bottom: 380 };
    const p = tooltipPlacement(edge, tip, viewport);
    expect(p.side).toBe("left");
    expect(p.left + tip.width).toBeLessThanOrEqual(edge.left);
  });
});

describe("nodeExtent", () => {
  it("covers every drawn unit and the label above them", () => {
    const one = nodeExtent("server", 1);
    const four = nodeExtent("server", 4);
    const span = (e: typeof one) =>
      Math.max(e.max.x - e.min.x, e.max.z - e.min.z);
    expect(span(four)).toBeGreaterThan(span(one));
    expect(one.max.y).toBeGreaterThan(instanceUnits("server", 1).top);
  });
});
