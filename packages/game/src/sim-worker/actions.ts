// Player actions → engine settings, and replaying a logged session.
import { componentDefaults, type ComponentDefaults } from "@uptown/content";
import {
  advanceScenario,
  isDown,
  queriesFor,
  REQUEST_TYPES,
  setNodeDown,
  setNodeDropStale,
  setNodeHitRate,
  setNodeIndexed,
  setNodeInstances,
  startScenario,
  type NodeInstance,
  type Scenario,
  type ScenarioRun,
  type Sim,
  type Snapshot,
} from "@uptown/sim";
import type {
  DataCenterMap,
  LoggedAction,
  NodeState,
  PlayerAction,
} from "../worker-api";

/** Applies one player action to a sim. Throws for an unknown node or a bad value. */
export function applyAction(sim: Sim, action: PlayerAction): Sim {
  switch (action.kind) {
    case "setDown":
      return setNodeDown(sim, action.node, action.down);
    case "setIndexed":
      return setNodeIndexed(sim, action.node, action.indexed);
    case "setDropStale":
      return setNodeDropStale(sim, action.node, action.dropStale);
    case "setInstances":
      return setNodeInstances(sim, action.node, action.instances);
    case "setHitRate":
      return setNodeHitRate(sim, action.node, action.hitRate);
  }
}

/** A player action in plain words, for the postmortem: "set app to 3 instances". */
export function actionText(action: PlayerAction): string {
  switch (action.kind) {
    case "setInstances":
      return `set ${action.node} to ${action.instances} instance${action.instances === 1 ? "" : "s"}`;
    case "setDown":
      return `turned ${action.node} ${action.down ? "off" : "back on"}`;
    case "setIndexed":
      return action.indexed
        ? `added an index on ${action.node}`
        : `dropped the index on ${action.node}`;
    case "setDropStale":
      return `${action.dropStale ? "turned on" : "turned off"} dropping stale requests on ${action.node}`;
    case "setHitRate":
      return `set ${action.node}'s hit rate to ${Math.round(action.hitRate * 100)}%`;
  }
}

/**
 * Plays a scenario for `ticks` ticks, applying each logged action before
 * the tick after its atTick, as the worker did. Returns every snapshot.
 */
export function replay(
  scenario: Scenario,
  log: readonly LoggedAction[],
  ticks: number,
): Snapshot[] {
  let run: ScenarioRun = startScenario(scenario);
  let next = 0;
  const snapshots: Snapshot[] = [];
  for (let i = 0; i < ticks; i++) {
    for (; next < log.length && log[next]!.atTick === run.sim.tick; next++) {
      run = { ...run, sim: applyAction(run.sim, log[next]!.action) };
    }
    const result = advanceScenario(run);
    run = result.run;
    snapshots.push(result.snapshot);
  }
  return snapshots;
}

/** A node's player-settable state, for the frame. */
export function nodeState(node: NodeInstance): NodeState {
  return {
    id: node.id,
    component: node.spec.name,
    kind: node.spec.id,
    instances: node.instances,
    down: node.down === true,
    offline: isDown(node),
    indexed: node.indexed === true,
    dropStale: node.spec.dropStaleRequests === true,
    canIndex: REQUEST_TYPES.some((t) =>
      queriesFor(node, t)?.some((q) => q.profile.indexed !== undefined),
    ),
    // rack-timeout is Rack middleware: only the app server runs app code.
    canDropStale: node.spec.id === "server",
    ...hitRateOf(node),
    cachedTypes: node.spec.cachedTypes ?? ["read"],
    failOpen: node.spec.failOpen === true,
    aside: node.spec.aside === true,
    broker: node.spec.broker === true,
  };
}

/**
 * A node's hit rate and the range its component's source supports
 * (content's hitRate min and max), for a component that has one: the
 * cache and the CDN. Other nodes answer nothing early.
 */
function hitRateOf(
  node: NodeInstance,
): Pick<NodeState, "hitRate" | "hitRateRange"> {
  const defaults = (
    componentDefaults as Readonly<Record<string, ComponentDefaults>>
  )[node.spec.id];
  const range = defaults?.hitRate;
  if (range === undefined && node.hitRate === undefined) {
    return { hitRate: null, hitRateRange: null };
  }
  return {
    hitRate: node.hitRate ?? node.spec.hitRate ?? 0,
    hitRateRange:
      range === undefined ? null : { min: range.min, max: range.max },
  };
}

/** A scenario's wiring and positions, for the data center view. */
export function dataCenterMap(scenario: Scenario): DataCenterMap {
  const entries: string[] = [];
  for (const client of scenario.clients) {
    if (!entries.includes(client.to)) entries.push(client.to);
  }
  return {
    nodes: scenario.topology.nodes.map((node) => ({
      id: node.id,
      kind: node.spec.id,
      name: node.spec.name,
      position: scenario.positions[node.id] ?? null,
    })),
    edges: scenario.topology.edges.map((edge) => ({
      from: edge.from,
      to: edge.to,
      mode: edge.mode ?? "sync",
      filter:
        edge.filter === undefined || edge.filter === "all" ? null : edge.filter,
    })),
    entries,
  };
}
