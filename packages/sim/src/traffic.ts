// The load offered to the data center: an input to step(), separate from the
// topology. Pure functions over plain data.

import type { Topology, Traffic } from "./types";

/** Thrown when a tick's traffic cannot be applied to the topology. */
export class TrafficError extends Error {
  override name = "TrafficError";
}

/** Checks that every ingress points at a real node and every rate is finite and ≥ 0. */
export function validateTraffic(topology: Topology, traffic: Traffic): void {
  const ids = new Set(topology.nodes.map((n) => n.id));
  for (const ingress of traffic) {
    if (!ids.has(ingress.to)) {
      throw new TrafficError(`Ingress refers to unknown node "${ingress.to}"`);
    }
    for (const [type, rate] of Object.entries(ingress.rates)) {
      if (!Number.isFinite(rate) || rate < 0) {
        throw new TrafficError(
          `Ingress to "${ingress.to}" has an invalid ${type} rate ${rate}; rates must be finite and ≥ 0 req/s`,
        );
      }
    }
  }
}
