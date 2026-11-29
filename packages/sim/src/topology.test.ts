import { describe, expect, it } from "vitest";
import { TopologyError, topologicalOrder, validateTopology } from "./topology";
import type { ComponentSpec, Edge, NodeInstance, Topology } from "./types";

const spec: ComponentSpec = {
  id: "web",
  name: "Web server",
  concurrencyPerInstance: 1,
  serviceTimeMs: 10,
  costPerInstanceHour: 1,
  queueCapacity: 100,
  timeoutMs: 1_000,
};

function node(id: string, instances = 1): NodeInstance {
  return { id, spec, instances };
}

function topo(ids: string[], edges: [string, string][]): Topology {
  return {
    nodes: ids.map((id) => node(id)),
    edges: edges.map(([from, to]): Edge => ({ from, to })),
  };
}

describe("topologicalOrder", () => {
  it("puts every node after all of its upstreams", () => {
    // lb -> app1, app2 -> db, declared in a scrambled order.
    const t = topo(
      ["db", "app2", "lb", "app1"],
      [
        ["lb", "app1"],
        ["lb", "app2"],
        ["app1", "db"],
        ["app2", "db"],
      ],
    );
    const order = topologicalOrder(t);
    expect(order).toHaveLength(4);
    for (const e of t.edges) {
      expect(order.indexOf(e.from)).toBeLessThan(order.indexOf(e.to));
    }
  });

  it("is deterministic: ties keep declaration order", () => {
    const t = topo(["c", "a", "b"], []);
    expect(topologicalOrder(t)).toEqual(["c", "a", "b"]);
    const diamond = topo(
      ["root", "right", "left", "sink"],
      [
        ["root", "left"],
        ["root", "right"],
        ["left", "sink"],
        ["right", "sink"],
      ],
    );
    expect(topologicalOrder(diamond)).toEqual([
      "root",
      "right",
      "left",
      "sink",
    ]);
  });

  it("rejects a cycle with an error that names the nodes in it", () => {
    const t = topo(
      ["lb", "app", "cache", "db"],
      [
        ["lb", "app"],
        ["app", "cache"],
        ["cache", "db"],
        ["db", "app"],
      ],
    );
    expect(() => topologicalOrder(t)).toThrow(TopologyError);
    expect(() => topologicalOrder(t)).toThrow(/cycle.*app → cache → db → app/);
  });

  it("rejects a self-loop as a cycle", () => {
    expect(() => topologicalOrder(topo(["a"], [["a", "a"]]))).toThrow(
      /cycle.*a → a/,
    );
  });
});

describe("validateTopology", () => {
  it("accepts a well-formed topology", () => {
    expect(() =>
      validateTopology(topo(["lb", "app"], [["lb", "app"]])),
    ).not.toThrow();
  });

  it("rejects duplicate node ids", () => {
    expect(() => validateTopology(topo(["a", "a"], []))).toThrow(
      /duplicate node id "a"/i,
    );
  });

  it("rejects edges that point at unknown nodes", () => {
    expect(() => validateTopology(topo(["a"], [["a", "ghost"]]))).toThrow(
      /unknown node "ghost"/,
    );
    expect(() => validateTopology(topo(["a"], [["ghost", "a"]]))).toThrow(
      /unknown node "ghost"/,
    );
  });

  it("rejects an unknown edge filter", () => {
    const t: Topology = {
      nodes: [node("a"), node("b")],
      edges: [{ from: "a", to: "b", filter: "delete" as never }],
    };
    expect(() => validateTopology(t)).toThrow(/filter "delete"/);
  });

  it("rejects an unknown edge mode", () => {
    const t: Topology = {
      nodes: [node("a"), node("b")],
      edges: [{ from: "a", to: "b", mode: "later" as never }],
    };
    expect(() => validateTopology(t)).toThrow(/mode "later"/);
    expect(() =>
      validateTopology({
        ...t,
        edges: [{ from: "a", to: "b", mode: "async" }],
      }),
    ).not.toThrow();
  });

  it("rejects instance counts that are not whole numbers ≥ 0", () => {
    for (const bad of [-1, 1.5, Number.NaN]) {
      const t: Topology = { nodes: [node("a", bad)], edges: [] };
      expect(() => validateTopology(t)).toThrow(/instances/);
    }
    // 0 instances is allowed: the node is down (nothing runs it).
    expect(() =>
      validateTopology({ nodes: [node("a", 0)], edges: [] }),
    ).not.toThrow();
  });

  it("rejects a down flag that is not a boolean", () => {
    const t: Topology = {
      nodes: [{ ...node("a"), down: "yes" as never }],
      edges: [],
    };
    expect(() => validateTopology(t)).toThrow(/down/);
  });

  it("rejects edge weights that are not positive and finite", () => {
    for (const weight of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const t: Topology = {
        nodes: [node("a"), node("b")],
        edges: [{ from: "a", to: "b", weight }],
      };
      expect(() => validateTopology(t)).toThrow(/weight/);
    }
    expect(() =>
      validateTopology({
        nodes: [node("a"), node("b")],
        edges: [{ from: "a", to: "b", weight: 2.5 }],
      }),
    ).not.toThrow();
  });

  it("rejects specs with bad concurrency, service time, cost, queue capacity or timeout", () => {
    const bad: Partial<ComponentSpec>[] = [
      { concurrencyPerInstance: 0 },
      { concurrencyPerInstance: 1.5 },
      { concurrencyPerInstance: Number.POSITIVE_INFINITY },
      { serviceTimeMs: 0 },
      { serviceTimeMs: -1 },
      { costPerInstanceHour: -1 },
      { queueCapacity: 0 },
      { queueCapacity: -1 },
      { queueCapacity: 2.5 },
      { queueCapacity: Number.POSITIVE_INFINITY },
      { timeoutMs: 0 },
      { timeoutMs: Number.NaN },
    ];
    for (const override of bad) {
      const t: Topology = {
        nodes: [{ id: "a", spec: { ...spec, ...override }, instances: 1 }],
        edges: [],
      };
      expect(() => validateTopology(t)).toThrow(TopologyError);
    }
  });
});
