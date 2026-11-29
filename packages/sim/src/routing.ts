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

/**
 * Splits one node's served traffic across its outgoing edges. Each request
 * type is split evenly across the edges that accept it (by filter); a type
 * no edge accepts has finished its path at this node and counts as completed.
 * Two edges to the same node each add their share.
 */
export function routeServed(
  served: TrafficMix,
  edges: readonly Edge[],
): {
  /** Rate forwarded to each downstream node, by request type. */
  forwarded: Map<string, Record<RequestType, number>>;
  /** Rate that finished its path here, by request type. */
  completed: Record<RequestType, number>;
} {
  const forwarded = new Map<string, Record<RequestType, number>>();
  const completed: Record<RequestType, number> = {
    read: 0,
    write: 0,
    static: 0,
  };
  for (const type of REQUEST_TYPES) {
    const rate = served[type];
    if (rate === 0) continue;
    const accepting = edges.filter((e) => carries(e, type));
    if (accepting.length === 0) {
      completed[type] += rate;
      continue;
    }
    const share = rate / accepting.length;
    for (const edge of accepting) {
      let target = forwarded.get(edge.to);
      if (target === undefined) {
        target = { read: 0, write: 0, static: 0 };
        forwarded.set(edge.to, target);
      }
      target[type] += share;
    }
  }
  return { forwarded, completed };
}

/**
 * The share of a node's requests that call each of its outgoing edges, in
 * the order given, for requests in the proportions of `mix`. Uses the same
 * even split as routeServed: a type accepted by k edges sends 1/k of its
 * requests down each. A type no edge accepts calls nothing, so the shares
 * sum to the fraction of requests that call any edge. All 0 for an empty mix.
 */
export function callShares(mix: TrafficMix, edges: readonly Edge[]): number[] {
  const total = REQUEST_TYPES.reduce((sum, t) => sum + mix[t], 0);
  const shares = edges.map(() => 0);
  if (total <= 0) return shares;
  for (const type of REQUEST_TYPES) {
    if (mix[type] <= 0) continue;
    const accepting = edges.filter((e) => carries(e, type)).length;
    edges.forEach((edge, i) => {
      if (carries(edge, type)) shares[i]! += mix[type] / total / accepting;
    });
  }
  return shares;
}
