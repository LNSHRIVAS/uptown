// Scenarios: a topology, its clients and how long to run, loaded from plain
// JSON (already parsed). Pure: the CLI does the file reading and printing.

import { componentDefaults, type ComponentDefaults } from "@uptown/content";
import { clientTraffic, validateClients, type Client } from "./clients";
import { componentSpecFromContent } from "./content";
import { createSim, step } from "./engine";
import { validateTopology } from "./topology";
import type { Edge, NodeInstance, Snapshot, Topology } from "./types";

/** A scenario ready to run. */
export interface Scenario {
  readonly name: string;
  readonly description: string;
  readonly seed: number;
  /** Simulated seconds to run. */
  readonly durationSeconds: number;
  readonly topology: Topology;
  readonly clients: readonly Client[];
}

/** Thrown for a scenario file that cannot be run. The message names the field. */
export class ScenarioError extends Error {
  override name = "ScenarioError";
}

const components: Readonly<Record<string, ComponentDefaults>> =
  componentDefaults;

/**
 * Builds a Scenario from parsed JSON. Nodes name a component kind from
 * @uptown/content ("component": "server"), so every number they use is
 * sourced there. Throws ScenarioError (or the topology/client error) with
 * what to fix.
 */
export function parseScenario(json: unknown): Scenario {
  const root = record(json, "scenario");
  const nodes = array(root["nodes"], "nodes").map((raw, i): NodeInstance => {
    const n = record(raw, `nodes[${i}]`);
    const component = string(n["component"], `nodes[${i}].component`);
    const defaults = components[component];
    if (defaults === undefined) {
      throw new ScenarioError(
        `nodes[${i}].component "${component}" is not a known component; expected one of ${Object.keys(components).join(", ")}`,
      );
    }
    return {
      id: string(n["id"], `nodes[${i}].id`),
      spec: componentSpecFromContent(defaults),
      instances: number(n["instances"] ?? 1, `nodes[${i}].instances`),
    };
  });
  const edges = array(root["edges"] ?? [], "edges").map((raw, i): Edge => {
    const e = record(raw, `edges[${i}]`);
    const filter = e["filter"];
    const mode = e["mode"];
    return {
      from: string(e["from"], `edges[${i}].from`),
      to: string(e["to"], `edges[${i}].to`),
      ...(filter === undefined
        ? {}
        : { filter: string(filter, `edges[${i}].filter`) as Edge["filter"] }),
      ...(mode === undefined
        ? {}
        : { mode: string(mode, `edges[${i}].mode`) as Edge["mode"] }),
    };
  });
  const clients = array(root["clients"], "clients").map((raw, i): Client => {
    const c = record(raw, `clients[${i}]`);
    return {
      id: string(c["id"], `clients[${i}].id`),
      to: string(c["to"], `clients[${i}].to`),
      rate: record(
        c["rate"],
        `clients[${i}].rate`,
      ) as unknown as Client["rate"],
      mix: record(c["mix"], `clients[${i}].mix`) as Client["mix"],
    };
  });

  const durationSeconds = number(root["durationSeconds"], "durationSeconds");
  if (!Number.isInteger(durationSeconds) || durationSeconds < 1) {
    throw new ScenarioError(
      `durationSeconds must be a positive whole number, got ${durationSeconds}`,
    );
  }
  const topology: Topology = { nodes, edges };
  validateTopology(topology);
  validateClients(clients);
  const ids = new Set(nodes.map((n) => n.id));
  for (const client of clients) {
    if (!ids.has(client.to)) {
      throw new ScenarioError(
        `Client "${client.id}" sends to unknown node "${client.to}"`,
      );
    }
  }
  return {
    name: string(root["name"] ?? "Untitled scenario", "name"),
    description: string(root["description"] ?? "", "description"),
    seed: number(root["seed"] ?? 1, "seed"),
    durationSeconds,
    topology,
    clients,
  };
}

/**
 * Runs a scenario and calls `onSecond` with the snapshot at the end of every
 * simulated second. Clients are evaluated at the start of each tick.
 */
export function runScenario(
  scenario: Scenario,
  onSecond: (snapshot: Snapshot) => void,
): void {
  let sim = createSim(scenario.topology, { seed: scenario.seed });
  const { ticksPerSecond } = sim.config;
  const ticks = scenario.durationSeconds * ticksPerSecond;
  for (let i = 0; i < ticks; i++) {
    const result = step(
      sim,
      clientTraffic(scenario.clients, sim.tick / ticksPerSecond),
    );
    sim = result.sim;
    if (result.snapshot.tick % ticksPerSecond === 0) onSecond(result.snapshot);
  }
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ScenarioError(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

function array(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw new ScenarioError(`${path} must be a list`);
  return value;
}

function string(value: unknown, path: string): string {
  if (typeof value !== "string") {
    throw new ScenarioError(`${path} must be a string`);
  }
  return value;
}

function number(value: unknown, path: string): number {
  if (typeof value !== "number") {
    throw new ScenarioError(`${path} must be a number`);
  }
  return value;
}
