// A generated ~40-node town for benchmarking: the size a player's build may
// reach, well beyond the 6-node scenarios. Not a teaching scenario, so it
// lives with the tooling, not in packages/content; every number it uses
// comes from the content components, except the traffic, which only needs
// to keep every part of the graph busy: healthy for the first third,
// then ramping into overload, so the timing covers saturated queues too.

/** App groups behind the front load balancer. */
const GROUPS = 3;
/** App server nodes per group. */
const APPS_PER_GROUP = 7;
/** Upload resizers consuming the shared queue. */
const CONSUMERS = 4;

/**
 * A scenario JSON (for parseScenario) with a CDN in front of a load
 * balancer, GROUPS groups of (load balancer → APPS_PER_GROUP app servers →
 * cache-aside cache → database), an upload queue with CONSUMERS resizers
 * writing to a jobs database, and a reporting server with its database:
 * 40 nodes for the defaults above.
 */
export function largeTownScenario(durationSeconds: number): unknown {
  const nodes: { id: string; component: string; instances?: number }[] = [
    { id: "cdn", component: "cdn" },
    { id: "front", component: "load-balancer" },
    { id: "uploads", component: "queue" },
    { id: "jobs-db", component: "database" },
    { id: "reports", component: "server", instances: 2 },
    { id: "reports-db", component: "database" },
  ];
  const edges: {
    from: string;
    to: string;
    filter?: string;
    mode?: string;
  }[] = [
    { from: "cdn", to: "front" },
    { from: "front", to: "reports", filter: "write" },
    { from: "reports", to: "reports-db" },
  ];
  for (let g = 1; g <= GROUPS; g++) {
    const lb = `lb${g}`;
    const cache = `cache${g}`;
    const db = `db${g}`;
    nodes.push(
      { id: lb, component: "load-balancer" },
      { id: cache, component: "cache" },
      { id: db, component: "database" },
    );
    edges.push({ from: "front", to: lb }, { from: cache, to: db });
    for (let a = 1; a <= APPS_PER_GROUP; a++) {
      const app = `app${g}-${a}`;
      nodes.push({ id: app, component: "server", instances: 2 });
      edges.push(
        { from: lb, to: app },
        { from: app, to: cache },
        { from: app, to: "uploads", filter: "write", mode: "async" },
      );
    }
  }
  for (let c = 1; c <= CONSUMERS; c++) {
    const resizer = `resizer${c}`;
    nodes.push({ id: resizer, component: "server", instances: 3 });
    edges.push(
      { from: "uploads", to: resizer },
      { from: resizer, to: "jobs-db" },
    );
  }
  return {
    name: "Large town (generated)",
    description: `${nodes.length} nodes: CDN, load balancers, ${GROUPS} app groups with caches and databases, an upload queue and a reporting database.`,
    seed: 1,
    durationSeconds,
    nodes,
    edges,
    clients: [
      {
        id: "browsers",
        to: "cdn",
        rate: {
          kind: "piecewise",
          points: [
            { atSeconds: 0, rps: 200 },
            { atSeconds: durationSeconds / 3, rps: 600 },
            { atSeconds: (2 * durationSeconds) / 3, rps: 2000 },
            { atSeconds: durationSeconds, rps: 2000 },
          ],
        },
        mix: { read: 40, write: 5, static: 55 },
      },
    ],
  };
}
