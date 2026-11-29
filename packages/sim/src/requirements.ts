// Requirement checks: the one kind of rule-based check Uptown allows
// (CLAUDE.md, principle 2). Everything else, slowness and failures, must
// emerge from the simulation. A service states what its data needs (a bank
// needs transactions); the data stores its writes end at must provide it.
// Pure functions over plain data; structural, so health and load play no
// part.

import { carries } from "./routing";
import { TopologyError } from "./topology";
import type { Capabilities, NodeInstance, Topology } from "./types";

/** What a service needs from where its data is written. Absent or false: not needed. */
export interface ServiceRequirements {
  /** All-or-nothing groups of writes (a transfer debits and credits, or neither). */
  readonly needsTransactions?: boolean;
  /** Queries across several tables (orders with their customers). */
  readonly needsJoins?: boolean;
  /** Every read sees every write committed before it (a balance). */
  readonly needsStrongConsistency?: boolean;
}

export type Requirement = keyof ServiceRequirements;

/** One requirement a store on the write path does not meet. */
export interface UnmetRequirement {
  readonly requirement: Requirement;
  /** The node where the writes end that cannot meet it. */
  readonly nodeId: string;
  /** Why, for the player. */
  readonly reason: string;
}

/** Requirements in the order they are checked and reported. */
const REQUIREMENTS: readonly {
  readonly requirement: Requirement;
  readonly need: string;
  readonly met: (c: Capabilities) => boolean;
  readonly lacks: (c: Capabilities) => string;
}[] = [
  {
    requirement: "needsTransactions",
    need: "transactions",
    met: (c) => c.supportsTransactions,
    lacks: () => "does not support transactions",
  },
  {
    requirement: "needsJoins",
    need: "joins",
    met: (c) => c.supportsJoins,
    lacks: () => "does not support joins",
  },
  {
    requirement: "needsStrongConsistency",
    need: "strong consistency",
    met: (c) => c.consistency === "strong",
    lacks: (c) => `is only ${c.consistency}ly consistent`,
  },
];

/**
 * The nodes where a service's writes end, starting at its entry node: those
 * reached along edges that carry writes, from which no further edge does.
 * These are the stores that keep the data. Each is listed once, in the
 * order first reached. The entry itself when nothing behind it takes writes.
 * A cache-aside cache forwards writes, so the database behind it is the
 * store, not the cache.
 */
export function writePathStores(
  topology: Topology,
  entry: string,
): NodeInstance[] {
  const byId = new Map(topology.nodes.map((n) => [n.id, n]));
  if (!byId.has(entry)) {
    throw new TopologyError(`Unknown entry node "${entry}" for the write path`);
  }
  const writeEdges = topology.edges.filter((e) => carries(e, "write"));
  const stores: NodeInstance[] = [];
  const seen = new Set<string>();
  const visit = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const next = writeEdges.filter((e) => e.from === id);
    if (next.length === 0) {
      const store = byId.get(id);
      if (store !== undefined) stores.push(store);
      return;
    }
    for (const e of next) visit(e.to);
  };
  visit(entry);
  return stores;
}

/**
 * The requirements of a service that the stores on its write path do not
 * meet (see writePathStores), one entry per requirement and store, with a
 * reason the player can read. Empty when everything is met. A store's
 * capabilities come from its component's content; a node whose component
 * has none stores no data and meets no requirement.
 */
export function checkRequirements(
  requirements: ServiceRequirements,
  stores: readonly NodeInstance[],
): UnmetRequirement[] {
  const unmet: UnmetRequirement[] = [];
  for (const { requirement, need, met, lacks } of REQUIREMENTS) {
    if (requirements[requirement] !== true) continue;
    for (const store of stores) {
      const { capabilities, name } = store.spec;
      if (capabilities !== undefined && met(capabilities)) continue;
      const why =
        capabilities === undefined
          ? "does not store data"
          : lacks(capabilities);
      unmet.push({
        requirement,
        nodeId: store.id,
        reason: `The service needs ${need}, but its writes end at "${store.id}" (${name}), which ${why}.`,
      });
    }
  }
  return unmet;
}
