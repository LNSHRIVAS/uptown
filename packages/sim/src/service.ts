// Service time by request type. Pure functions over plain data.
//
// A component may take a different time per request type (a database
// answers a read faster than it commits a write). A node's service time S
// is then the mean over the requests at it, weighted by type:
//
//   S_mix = Σ_t n_t × S_t / Σ_t n_t
//
// and the queue model uses S_mix wherever it uses S (capacity, Sakasegawa,
// latency). See CLAUDE.md, "Service time by request type", for what this
// simplifies.

import {
  REQUEST_TYPES,
  type ComponentSpec,
  type RequestType,
  type TrafficMix,
} from "./types";

/** S for one request type: its own, else the spec's serviceTimeMs. */
export function serviceTimeFor(spec: ComponentSpec, type: RequestType): number {
  const own =
    type === "read"
      ? spec.readServiceTimeMs
      : type === "write"
        ? spec.writeServiceTimeMs
        : undefined;
  return own ?? spec.serviceTimeMs;
}

/**
 * The mean service time of a mix of requests (counts or rates by type), ms:
 * each type's service time weighted by its share. An empty mix gives the
 * spec's serviceTimeMs.
 */
export function mixServiceTimeMs(spec: ComponentSpec, mix: TrafficMix): number {
  let total = 0;
  let weighted = 0;
  for (const type of REQUEST_TYPES) {
    if (mix[type] <= 0) continue;
    total += mix[type];
    weighted += mix[type] * serviceTimeFor(spec, type);
  }
  return total > 0 ? weighted / total : spec.serviceTimeMs;
}
