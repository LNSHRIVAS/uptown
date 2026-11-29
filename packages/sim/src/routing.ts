// Routing: where a node's served traffic goes next. Pure functions over plain data.

import {
  REQUEST_TYPES,
  type Edge,
  type RequestType,
  type TrafficMix,
} from "./types";

/** Whether an edge carries a request type. No filter, or "all", carries every type. */
export function carries(edge: Edge, type: RequestType): boolean {
  return (
    edge.filter === undefined || edge.filter === "all" || edge.filter === type
  );
}

/** An edge's routing weight: its own, or 1. */
export function weightOf(edge: Edge): number {
  return edge.weight ?? 1;
}

/** Total weight of the edges that accept a request type (0 if none does). */
function acceptingWeight(edges: readonly Edge[], type: RequestType): number {
  return edges.reduce(
    (sum, e) => (carries(e, type) ? sum + weightOf(e) : sum),
    0,
  );
}

/**
 * Splits one node's served traffic across its outgoing edges, first by
 * outcome, then by type. `answeredHere` gives, per request type, the share
 * the node answers itself (a cache's hit rate for reads): that share
 * completes here. The rest of each request
 * type is split across the edges that accept it (by filter) in proportion
 * to their weights (default 1, so an even split); a type
 * no edge accepts has finished its path at this node and counts as completed.
 * Two edges to the same node each add their share.
 */
export function routeServed(
  served: TrafficMix,
  edges: readonly Edge[],
  answeredHere: Partial<TrafficMix> = {},
): {
  /** Rate forwarded to each downstream node, by request type. */
  forwarded: Map<string, Record<RequestType, number>>;
  /** Rate that finished its path here, by request type. */
  completed: Record<RequestType, number>;
} {
  const { perEdge, completed } = routeEdges(served, edges, answeredHere);
  const forwarded = new Map<string, Record<RequestType, number>>();
  edges.forEach((edge, i) => {
    const rates = perEdge[i]!;
    if (!REQUEST_TYPES.some((t) => rates[t] > 0)) return;
    let target = forwarded.get(edge.to);
    if (target === undefined) {
      target = { read: 0, write: 0, static: 0 };
      forwarded.set(edge.to, target);
    }
    for (const type of REQUEST_TYPES) target[type] += rates[type];
  });
  return { forwarded, completed };
}

/**
 * The same split as routeServed, per edge rather than per target: the rate
 * each edge (in the order given) carries, by type, and what completes
 * here. Lets a caller treat its sync and async edges apart.
 */
export function routeEdges(
  served: TrafficMix,
  edges: readonly Edge[],
  answeredHere: Partial<TrafficMix> = {},
): {
  perEdge: Record<RequestType, number>[];
  completed: Record<RequestType, number>;
} {
  const perEdge = edges.map(() => ({ read: 0, write: 0, static: 0 }));
  const completed: Record<RequestType, number> = {
    read: 0,
    write: 0,
    static: 0,
  };
  for (const type of REQUEST_TYPES) {
    const hits = served[type] * (answeredHere[type] ?? 0);
    completed[type] += hits;
    const rate = served[type] - hits;
    if (rate === 0) continue;
    const total = acceptingWeight(edges, type);
    if (total === 0) {
      completed[type] += rate;
      continue;
    }
    edges.forEach((edge, i) => {
      if (carries(edge, type))
        perEdge[i]![type] += (rate * weightOf(edge)) / total;
    });
  }
  return { perEdge, completed };
}

/**
 * The share of a node's requests that call each of its outgoing edges, in
 * the order given, for requests in the proportions of `mix`. Uses the same
 * outcome and weighted split as routeServed: the share a node answers
 * itself (`answeredHere`) calls nothing, and of the rest a type sends weight / (total weight of the
 * edges accepting it) of its requests down each. A type no edge accepts calls nothing, so the shares
 * sum to the fraction of requests that call any edge. All 0 for an empty mix.
 */
export function callShares(
  mix: TrafficMix,
  edges: readonly Edge[],
  answeredHere: Partial<TrafficMix> = {},
): number[] {
  const total = REQUEST_TYPES.reduce((sum, t) => sum + mix[t], 0);
  const shares = edges.map(() => 0);
  if (total <= 0) return shares;
  for (const type of REQUEST_TYPES) {
    if (mix[type] <= 0) continue;
    const accepting = acceptingWeight(edges, type);
    edges.forEach((edge, i) => {
      if (carries(edge, type))
        shares[i]! +=
          ((mix[type] / total) *
            (1 - (answeredHere[type] ?? 0)) *
            weightOf(edge)) /
          accepting;
    });
  }
  return shares;
}
