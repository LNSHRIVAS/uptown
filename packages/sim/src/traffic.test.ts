import { describe, expect, it } from "vitest";
import { createSim, step } from "./engine";
import { TrafficError, validateTraffic } from "./traffic";
import type { ComponentSpec, Topology } from "./types";

const spec: ComponentSpec = {
  id: "web",
  name: "Web server",
  concurrencyPerInstance: 1,
  serviceTimeMs: 10,
  costPerInstanceHour: 1,
  queueCapacity: 100,
  timeoutMs: 1_000,
};
const topology: Topology = {
  nodes: [{ id: "a", spec, instances: 1 }],
  edges: [],
};

describe("validateTraffic", () => {
  it("accepts ingress to known nodes with finite, non-negative rates", () => {
    expect(() =>
      validateTraffic(topology, [{ to: "a", rates: { read: 5, write: 0 } }]),
    ).not.toThrow();
    expect(() => validateTraffic(topology, [])).not.toThrow();
  });

  it("rejects ingress that points at an unknown node", () => {
    expect(() =>
      validateTraffic(topology, [{ to: "ghost", rates: { read: 1 } }]),
    ).toThrow(/unknown node "ghost"/);
  });

  it("rejects negative or non-finite rates", () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        validateTraffic(topology, [{ to: "a", rates: { read: bad } }]),
      ).toThrow(TrafficError);
    }
  });

  it("is checked by step(), since traffic arrives every tick", () => {
    const sim = createSim(topology, { seed: 1 });
    expect(() => step(sim, [{ to: "ghost", rates: { read: 1 } }])).toThrow(
      TrafficError,
    );
  });
});
