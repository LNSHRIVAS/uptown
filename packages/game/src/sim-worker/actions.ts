// Player actions → engine settings, and replaying a logged session.
import {
  advanceScenario,
  isDown,
  queriesFor,
  REQUEST_TYPES,
  setNodeDown,
  setNodeDropStale,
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
