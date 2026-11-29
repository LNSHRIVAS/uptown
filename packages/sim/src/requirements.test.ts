// Requirement checks: the one kind of rule-based check the game allows
// (CLAUDE.md, principle 2). A service states what it needs (transactions,
// joins, strong consistency); the data stores its writes end at must
// provide it, or the check names each gap and why.

import { componentDefaults } from "@uptown/content";
import { describe, expect, it } from "vitest";
import { componentSpecFromContent } from "./content";
import { checkRequirements, writePathStores } from "./requirements";
import type { Edge, NodeInstance, Topology } from "./types";

const database = componentSpecFromContent(componentDefaults.database);
const cache = componentSpecFromContent(componentDefaults.cache);
const server = componentSpecFromContent(componentDefaults.server);
const lb = componentSpecFromContent(componentDefaults["load-balancer"]);

const node = (id: string, spec = server): NodeInstance => ({
  id,
  spec,
  instances: 1,
});

const topo = (nodes: NodeInstance[], edges: Edge[]): Topology => ({
  nodes,
  edges,
});

/** lb → app → cache → db: the cache-aside setup of database-cascade-cache. */
const cachedBank = topo(
  [node("lb", lb), node("app"), node("cache", cache), node("db", database)],
  [
    { from: "lb", to: "app" },
    { from: "app", to: "cache" },
    { from: "cache", to: "db" },
  ],
);

const bank = {
  needsTransactions: true,
  needsJoins: true,
  needsStrongConsistency: true,
};

describe("writePathStores", () => {
  it("finds where writes end, past balancers, servers and a cache that forwards them", () => {
    expect(writePathStores(cachedBank, "lb").map((n) => n.id)).toEqual(["db"]);
  });

  it("follows only edges that carry writes", () => {
    const t = topo(
      [node("app"), node("cache", cache), node("db", database)],
      [
        { from: "app", to: "cache", filter: "read" },
        { from: "app", to: "db", filter: "write" },
        { from: "cache", to: "db" },
      ],
    );
    expect(writePathStores(t, "app").map((n) => n.id)).toEqual(["db"]);
  });

  it("lists every store a write can reach, once", () => {
    const t = topo(
      [
        node("lb", lb),
        node("a"),
        node("b"),
        node("db1", database),
        node("db2", database),
      ],
      [
        { from: "lb", to: "a" },
        { from: "lb", to: "b" },
        { from: "a", to: "db1" },
        { from: "b", to: "db1" },
        { from: "b", to: "db2" },
      ],
    );
    expect(
      writePathStores(t, "lb")
        .map((n) => n.id)
        .sort(),
    ).toEqual(["db1", "db2"]);
  });

  it("is the entry node itself when nothing behind it takes writes", () => {
    const t = topo([node("app")], []);
    expect(writePathStores(t, "app").map((n) => n.id)).toEqual(["app"]);
  });

  it("throws for an unknown entry node", () => {
    expect(() => writePathStores(cachedBank, "nope")).toThrow(/nope/);
  });
});

describe("checkRequirements", () => {
  it("is met when the writes end at a database", () => {
    expect(checkRequirements(bank, writePathStores(cachedBank, "lb"))).toEqual(
      [],
    );
  });

  it("a service that needs nothing is met anywhere", () => {
    expect(checkRequirements({}, [node("app")])).toEqual([]);
  });

  it("reports each unmet requirement when the writes end at a cache", () => {
    // The cache's edge to the database carries reads only, so writes stop
    // at the cache: Redis has no rollback, no joins, and is eventually
    // consistent.
    const t = topo(
      [node("app"), node("cache", cache), node("db", database)],
      [
        { from: "app", to: "cache" },
        { from: "cache", to: "db", filter: "read" },
      ],
    );
    const unmet = checkRequirements(bank, writePathStores(t, "app"));
    expect(unmet.map((u) => u.requirement)).toEqual([
      "needsTransactions",
      "needsJoins",
      "needsStrongConsistency",
    ]);
    for (const u of unmet) {
      expect(u.nodeId).toBe("cache");
      expect(u.reason).toContain("cache");
      expect(u.reason).toContain(cache.name);
    }
    expect(unmet[0]!.reason).toMatch(/transactions/);
    expect(unmet[1]!.reason).toMatch(/joins/);
    expect(unmet[2]!.reason).toMatch(/eventual/);
  });

  it("reports only what is missing", () => {
    expect(
      checkRequirements({ needsStrongConsistency: true }, [
        node("c", cache),
      ]).map((u) => u.requirement),
    ).toEqual(["needsStrongConsistency"]);
    expect(
      checkRequirements({ needsTransactions: false }, [node("c", cache)]),
    ).toEqual([]);
  });

  it("writes that end at a component that stores nothing meet no requirement", () => {
    const unmet = checkRequirements({ needsTransactions: true }, [node("app")]);
    expect(unmet).toHaveLength(1);
    expect(unmet[0]!.reason).toMatch(/does not store data/);
    expect(unmet[0]!.reason).toContain("app");
  });

  it("every store on the write path must meet it: one cache among databases fails", () => {
    const unmet = checkRequirements({ needsTransactions: true }, [
      node("db1", database),
      node("c", cache),
      node("db2", database),
    ]);
    expect(unmet.map((u) => u.nodeId)).toEqual(["c"]);
  });

  it("reads the capabilities from the component content, not from ids", () => {
    // A node called "db" that is really a cache still fails.
    expect(
      checkRequirements({ needsJoins: true }, [node("db", cache)]),
    ).toHaveLength(1);
    expect(
      checkRequirements({ needsJoins: true }, [node("cache", database)]),
    ).toEqual([]);
  });
});
