// Topology checks and ordering. Pure functions over plain data.

import { REQUEST_TYPES, type EdgeFilter, type Topology } from "./types";

/** Thrown when a topology cannot be simulated. The message says what to fix. */
export class TopologyError extends Error {
  override name = "TopologyError";
}

const EDGE_FILTERS: readonly EdgeFilter[] = [...REQUEST_TYPES, "all"];

function isNonNegativeFinite(x: number): boolean {
  return Number.isFinite(x) && x >= 0;
}

/**
 * Checks that a topology is well formed: unique node ids, edges and ingress
 * that point at real nodes, sane component numbers and rates. Cycles are
 * checked by topologicalOrder.
 */
export function validateTopology(topology: Topology): void {
  const ids = new Set<string>();
  for (const node of topology.nodes) {
    if (ids.has(node.id)) {
      throw new TopologyError(`Duplicate node id "${node.id}"`);
    }
    ids.add(node.id);

    if (!Number.isInteger(node.instances) || node.instances < 1) {
      throw new TopologyError(
        `Node "${node.id}" must have a positive whole number of instances, got ${node.instances}`,
      );
    }
    const { spec } = node;
    if (
      !Number.isInteger(spec.concurrencyPerInstance) ||
      spec.concurrencyPerInstance < 1
    ) {
      throw new TopologyError(
        `Spec "${spec.id}" (node "${node.id}") must have a positive whole-number concurrencyPerInstance, got ${spec.concurrencyPerInstance}`,
      );
    }
    if (!Number.isFinite(spec.serviceTimeMs) || spec.serviceTimeMs <= 0) {
      throw new TopologyError(
        `Spec "${spec.id}" (node "${node.id}") must have a positive, finite serviceTimeMs, got ${spec.serviceTimeMs}`,
      );
    }
    if (!isNonNegativeFinite(spec.costPerInstanceHour)) {
      throw new TopologyError(
        `Spec "${spec.id}" (node "${node.id}") must have a non-negative costPerInstanceHour, got ${spec.costPerInstanceHour}`,
      );
    }
    if (!Number.isInteger(spec.queueCapacity) || spec.queueCapacity < 1) {
      throw new TopologyError(
        `Spec "${spec.id}" (node "${node.id}") must have a whole-number queueCapacity ≥ 1, got ${spec.queueCapacity}`,
      );
    }
    if (!Number.isFinite(spec.timeoutMs) || spec.timeoutMs <= 0) {
      throw new TopologyError(
        `Spec "${spec.id}" (node "${node.id}") must have a positive, finite timeoutMs, got ${spec.timeoutMs}`,
      );
    }
  }

  for (const edge of topology.edges) {
    for (const end of [edge.from, edge.to]) {
      if (!ids.has(end)) {
        throw new TopologyError(
          `Edge ${edge.from} → ${edge.to} refers to unknown node "${end}"`,
        );
      }
    }
    if (edge.filter !== undefined && !EDGE_FILTERS.includes(edge.filter)) {
      throw new TopologyError(
        `Edge ${edge.from} → ${edge.to} has unknown filter "${String(edge.filter)}"; expected one of ${EDGE_FILTERS.join(", ")}`,
      );
    }
  }

  for (const ingress of topology.ingress) {
    if (!ids.has(ingress.to)) {
      throw new TopologyError(`Ingress refers to unknown node "${ingress.to}"`);
    }
    for (const [type, rate] of Object.entries(ingress.rates)) {
      if (!isNonNegativeFinite(rate)) {
        throw new TopologyError(
          `Ingress to "${ingress.to}" has an invalid ${type} rate ${rate}; rates must be finite and ≥ 0 req/s`,
        );
      }
    }
  }
}

/**
 * Orders node ids so that every node comes after all of its upstreams
 * (Kahn's algorithm). Ties are broken by declaration order, so the result is
 * deterministic. Throws a TopologyError naming the cycle if there is one.
 */
export function topologicalOrder(topology: Topology): string[] {
  const ids = topology.nodes.map((n) => n.id);
  const outgoing = new Map<string, string[]>(ids.map((id) => [id, []]));
  const inDegree = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const { from, to } of topology.edges) {
    const targets = outgoing.get(from);
    const degree = inDegree.get(to);
    if (targets === undefined || degree === undefined) {
      throw new TopologyError(`Edge ${from} → ${to} refers to an unknown node`);
    }
    targets.push(to);
    inDegree.set(to, degree + 1);
  }

  const order: string[] = [];
  const done = new Set<string>();
  // O(n²) scan keeps the tie-break simple; topologies are tens of nodes.
  while (order.length < ids.length) {
    const next = ids.find((id) => !done.has(id) && inDegree.get(id) === 0);
    if (next === undefined) {
      throw new TopologyError(
        `Topology has a cycle: ${findCycle(ids, outgoing, done).join(" → ")}. ` +
          "Cycles are not supported yet; remove one of these connections.",
      );
    }
    order.push(next);
    done.add(next);
    for (const to of outgoing.get(next) ?? []) {
      inDegree.set(to, (inDegree.get(to) ?? 0) - 1);
    }
  }
  return order;
}

/** Finds one cycle among the nodes not yet ordered, as a closed path [a, b, ..., a]. */
function findCycle(
  ids: readonly string[],
  outgoing: ReadonlyMap<string, readonly string[]>,
  ordered: ReadonlySet<string>,
): string[] {
  const visited = new Set<string>();
  const path: string[] = [];
  const onPath = new Set<string>();

  const visit = (id: string): string[] | undefined => {
    visited.add(id);
    path.push(id);
    onPath.add(id);
    for (const to of outgoing.get(id) ?? []) {
      if (ordered.has(to)) continue;
      if (onPath.has(to)) return [...path.slice(path.indexOf(to)), to];
      if (!visited.has(to)) {
        const cycle = visit(to);
        if (cycle !== undefined) return cycle;
      }
    }
    path.pop();
    onPath.delete(id);
    return undefined;
  };

  for (const id of ids) {
    if (ordered.has(id) || visited.has(id)) continue;
    const cycle = visit(id);
    if (cycle !== undefined) return cycle;
  }
  // Unreachable: Kahn's algorithm only stalls when a cycle exists.
  return [...ids.filter((id) => !ordered.has(id))];
}
