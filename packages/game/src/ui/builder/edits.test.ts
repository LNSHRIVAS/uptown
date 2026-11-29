// Build mode's edits on plain designs: placing, connecting, deleting,
// undo/redo, and the map the data center view draws.
import { describe, expect, it } from "vitest";
import { DOOR, type Design } from "../../worker-api";
import {
  addPiece,
  BUILD_ROOM,
  buildRoom,
  commit,
  connect,
  designMap,
  DOOR_TILE,
  historyOf,
  isFree,
  movePiece,
  nearestFree,
  nextId,
  redo,
  removeCable,
  removePiece,
  setCableMode,
  setInstances,
  setSize,
  undo,
  type EditResult,
} from "./edits";

const empty: Design = {
  name: "test",
  service: "bakery-orders",
  pieces: [],
  cables: [],
  clients: [{ to: null, client: { id: "bakery" } }],
};

function done(r: EditResult): Design {
  if (!r.ok) throw new Error(r.reason);
  return r.design;
}

/** door → lb → app → db, placed left to right. */
function built(): Design {
  let d = done(addPiece(empty, "load-balancer", "small", { u: 2, v: 0 }));
  d = done(addPiece(d, "server", "small", { u: 6, v: 0 }));
  d = done(addPiece(d, "database", "small", { u: 10, v: 0 }));
  d = done(connect(d, DOOR, "lb"));
  d = done(connect(d, "lb", "app"));
  return done(connect(d, "app", "db"));
}

describe("placing pieces", () => {
  it("names them as the shipped scenarios do, numbering repeats", () => {
    let d = done(addPiece(empty, "server", "small", { u: 4, v: 0 }));
    expect(nextId(d, "server")).toBe("app2");
    d = done(addPiece(d, "server", "medium", { u: 4, v: 4 }));
    expect(d.pieces.map((p) => [p.id, p.size])).toEqual([
      ["app", "small"],
      ["app2", "medium"],
    ]);
    expect(nextId(d, "database")).toBe("db");
  });

  it("snaps to the nearest free tile corner: off the walls, clear of the door and other pieces", () => {
    const d = done(addPiece(empty, "server", "small", { u: 4.4, v: 0.6 }));
    expect(d.pieces[0]!.tile).toEqual({ u: 4, v: 1 });
    // Too close to it: moved aside.
    const two = done(addPiece(d, "database", "small", { u: 4, v: 1 }));
    const t = two.pieces[1]!.tile;
    expect(
      Math.max(Math.abs(t.u - 4), Math.abs(t.v - 1)),
    ).toBeGreaterThanOrEqual(BUILD_ROOM.spacing);
    expect(isFree(empty, DOOR_TILE)).toBe(false);
    expect(isFree(empty, { u: 100, v: 0 })).toBe(false);
    expect(nearestFree(empty, { u: 100, v: 0 })!.u).toBe(
      BUILD_ROOM.smallest.maxU - BUILD_ROOM.margin,
    );
  });

  it("sizes the room to what stands in it: small when empty, growing as pieces near its edges", () => {
    expect(buildRoom(empty)).toEqual({ minU: -1, maxU: 7, minV: -3, maxV: 3 });
    // A piece by the far edge grows the room past it.
    const far = done(addPiece(empty, "server", "small", { u: 6, v: 2 }));
    expect(buildRoom(far)).toEqual({ minU: -1, maxU: 9, minV: -3, maxV: 5 });
    // So the next piece can go further, and the room grows again.
    const further = done(addPiece(far, "database", "small", { u: 8, v: 0 }));
    expect(further.pieces[1]!.tile).toEqual({ u: 8, v: 0 });
    expect(buildRoom(further).maxU).toBe(11);
    // Never past the largest room.
    let d = empty;
    for (let i = 0; i < 12; i++)
      d = done(addPiece(d, "server", "small", { u: 100, v: 0 }));
    expect(buildRoom(d).maxU).toBe(BUILD_ROOM.largest.maxU);
    // A piece being moved does not hold the room open for itself.
    expect(buildRoom(far, "app")).toEqual(buildRoom(empty));
  });

  it("moves a piece, keeping its spacing", () => {
    const d = built();
    const moved = done(movePiece(d, "app", { u: 6, v: 2 }));
    expect(moved.pieces.find((p) => p.id === "app")!.tile).toEqual({
      u: 6,
      v: 2,
    });
    // Onto the database: next to it instead.
    const db = d.pieces.find((p) => p.id === "db")!.tile;
    const blocked = done(movePiece(d, "app", db));
    expect(blocked.pieces.find((p) => p.id === "app")!.tile).not.toEqual(db);
  });
});

describe("connecting", () => {
  it("adds a sync cable by default, once per pair", () => {
    const d = built();
    expect(d.cables).toEqual([
      { from: "lb", to: "app", mode: "sync" },
      { from: "app", to: "db", mode: "sync" },
    ]);
    expect(connect(d, "lb", "app")).toEqual({
      ok: false,
      reason: "lb already calls app.",
    });
    expect(connect(d, "app", "app").ok).toBe(false);
  });

  it("the door only calls: it sends its townsfolk to one piece", () => {
    const d = built();
    expect(d.clients[0]!.to).toBe("lb");
    const r = connect(d, "app", DOOR);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/Click the door first/);
    expect(done(connect(d, DOOR, "app")).clients[0]!.to).toBe("app");
  });

  it("switches a cable between sync and async", () => {
    const d = done(setCableMode(built(), "app", "db", "async"));
    expect(d.cables[1]!.mode).toBe("async");
    expect(setCableMode(d, DOOR, "lb", "async").ok).toBe(false);
  });
});

describe("deleting", () => {
  it("a piece takes its cables and the door's cable with it", () => {
    const d = done(removePiece(built(), "lb"));
    expect(d.pieces.map((p) => p.id)).toEqual(["app", "db"]);
    expect(d.cables).toEqual([{ from: "app", to: "db", mode: "sync" }]);
    expect(d.clients[0]!.to).toBeNull();
  });

  it("a cable, including the door's", () => {
    expect(done(removeCable(built(), "app", "db")).cables).toHaveLength(1);
    expect(done(removeCable(built(), DOOR, "lb")).clients[0]!.to).toBeNull();
    expect(removeCable(built(), "db", "app").ok).toBe(false);
  });
});

describe("sizes and instances", () => {
  it("only sizes the component comes in, and at least one instance", () => {
    const d = built();
    expect(
      done(setSize(d, "app", "large", ["small", "medium", "large"])).pieces[1]!
        .size,
    ).toBe("large");
    expect(setSize(d, "lb", "large", ["small"]).ok).toBe(false);
    expect(done(setInstances(d, "app", 3)).pieces[1]!.instances).toBe(3);
    expect(setInstances(d, "app", 0).ok).toBe(false);
  });
});

describe("undo and redo", () => {
  it("steps back and forth through edits; a new edit drops the undone ones", () => {
    let h = historyOf(empty);
    const a = done(addPiece(empty, "server", "small", { u: 4, v: 0 }));
    h = commit(h, a);
    const b = done(addPiece(a, "database", "small", { u: 8, v: 0 }));
    h = commit(h, b);
    h = undo(h);
    expect(h.present).toBe(a);
    h = undo(h);
    expect(h.present).toBe(empty);
    expect(undo(h)).toBe(h);
    h = redo(h);
    expect(h.present).toBe(a);
    const c = done(addPiece(a, "cache", "small", { u: 8, v: 4 }));
    h = commit(h, c);
    expect(h.future).toEqual([]);
    expect(redo(h)).toBe(h);
  });
});

describe("designMap", () => {
  it("draws the pieces where placed, the cables in order, then the door and its cable", () => {
    const map = designMap(
      built(),
      { flow: 4, row: 3 },
      { server: "App server" },
      "The bakery's door",
    );
    expect(map.nodes.map((n) => n.id)).toEqual(["lb", "app", "db", DOOR]);
    expect(map.nodes[1]).toMatchObject({
      kind: "server",
      name: "App server",
      position: { x: 1.5, y: 0 },
    });
    expect(map.nodes[3]).toMatchObject({
      kind: "door",
      name: "The bakery's door",
    });
    expect(map.edges.map((e) => `${e.from}>${e.to}`)).toEqual([
      "lb>app",
      "app>db",
      `${DOOR}>lb`,
    ]);
    expect(map.entries).toEqual(["lb"]);
  });
});
