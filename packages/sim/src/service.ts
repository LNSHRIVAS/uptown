// Service time by request type, from the queries each type runs. Pure
// functions over plain data.
//
// A data store's request costs what its queries cost: a request of type t
// runs count_p queries of each profile p (QueryMix), so
//
//   S_t = Σ_p count_p × S_p
//
// with S_p the profile's time (its indexed version's on an indexed node).
// A node's service time S is then the mean over the requests at it,
// weighted by type:
//
//   S_mix = Σ_t n_t × S_t / Σ_t n_t
//
// and the queue model uses S_mix wherever it uses S (capacity, Sakasegawa,
// latency). See CLAUDE.md, "Query profiles" and "Service time by request
// type", for what this simplifies.

import {
  REQUEST_TYPES,
  type NodeInstance,
  type QueryCount,
  type QueryProfile,
  type RequestType,
  type TrafficMix,
} from "./types";

/** What serviceTimeFor needs of a node. */
export type CostedNode = Pick<NodeInstance, "spec" | "queries" | "indexed">;

/**
 * The queries one request of a type runs at a node: the node's own for
 * that type, else its component's. Undefined when neither has any.
 */
export function queriesFor(
  node: CostedNode,
  type: RequestType,
): readonly QueryCount[] | undefined {
  return node.queries?.[type] ?? node.spec.queries?.[type];
}

/** The profile a query runs as: its indexed version on an indexed node. */
export function runsAs(profile: QueryProfile, indexed: boolean): QueryProfile {
  return indexed && profile.indexed !== undefined ? profile.indexed : profile;
}

/**
 * S for one request type, ms: the sum of its queries' times (each count ×
 * its profile's time), else the spec's time for that type
 * (serviceTimeByType), else its serviceTimeMs.
 */
export function serviceTimeFor(node: CostedNode, type: RequestType): number {
  const queries = queriesFor(node, type);
  if (queries === undefined)
    return node.spec.serviceTimeByType?.[type] ?? node.spec.serviceTimeMs;
  const indexed = node.indexed === true;
  return queries.reduce(
    (sum, q) => sum + q.count * runsAs(q.profile, indexed).serviceTimeMs,
    0,
  );
}

/**
 * The mean service time of a mix of requests (counts or rates by type), ms:
 * each type's service time weighted by its share. An empty mix gives the
 * spec's serviceTimeMs.
 */
export function mixServiceTimeMs(node: CostedNode, mix: TrafficMix): number {
  let total = 0;
  let weighted = 0;
  for (const type of REQUEST_TYPES) {
    if (mix[type] <= 0) continue;
    total += mix[type];
    weighted += mix[type] * serviceTimeFor(node, type);
  }
  return total > 0 ? weighted / total : node.spec.serviceTimeMs;
}

/**
 * c: the node's parallel servers, instances × min(concurrencyPerInstance,
 * poolSize). The pool is an admission limit: below the parallelism it
 * leaves servers idle, above it it adds none.
 */
export function serversOf(
  node: Pick<NodeInstance, "spec" | "instances">,
): number {
  const { concurrencyPerInstance, poolSize } = node.spec;
  return (
    node.instances *
    (poolSize === undefined
      ? concurrencyPerInstance
      : Math.min(concurrencyPerInstance, poolSize))
  );
}
