// Scenarios: a topology, its clients and how long to run, loaded from plain
// JSON (already parsed). Pure: the CLI does the file reading and printing.

import { componentDefaults, type ComponentDefaults } from "@uptown/content";
import { clientTraffic, validateClients, type Client } from "./clients";
import { componentSpecFromContent } from "./content";
import { createSim, setNodeDown, step } from "./engine";
import { validateTopology } from "./topology";
import type {
  ComponentSpec,
  Edge,
  NodeInstance,
  Snapshot,
  Topology,
} from "./types";

/** A scenario ready to run. */
export interface Scenario {
  readonly name: string;
  readonly description: string;
  readonly seed: number;
  /** Simulated seconds to run. */
  readonly durationSeconds: number;
  readonly topology: Topology;
  readonly clients: readonly Client[];
  /** Changes during the run (outages, recoveries), in time order. */
  readonly events: readonly ScenarioEvent[];
}

/** A node going down, or coming back up, at a moment in the run. */
export interface ScenarioEvent {
  /** Simulated time it happens, in seconds: from the first tick starting then. */
  readonly atSeconds: number;
  readonly node: string;
  readonly down: boolean;
}

/** The component numbers a scenario node may override (see parseScenario). */
const OVERRIDABLE = [
  "serviceTimeMs",
  "readServiceTimeMs",
  "writeServiceTimeMs",
  "concurrencyPerInstance",
  "costPerInstanceHour",
  "queueCapacity",
  "timeoutMs",
] as const satisfies readonly (keyof ComponentSpec)[];

/** Thrown for a scenario file that cannot be run. The message names the field. */
export class ScenarioError extends Error {
  override name = "ScenarioError";
}

const components: Readonly<Record<string, ComponentDefaults>> =
  componentDefaults;

/**
 * Builds a Scenario from parsed JSON. Nodes name a component kind from
 * @uptown/content ("component": "server"), so every number they use is
 * sourced there. A node may override some of its component's numbers
 * ("overrides": { "serviceTimeMs": { "value": 50, "reason": "..." } }) until
 * a real component for it exists; each override must say why, with a
 * "source" or a "reason". A node may set its own hit rate the same way
 * ("hitRate": { "value": 0.9, "reason": "..." }). Edges may carry a routing "weight", nodes a
 * "down" flag, and "events" mark nodes down or up during the run. Throws
 * ScenarioError (or the topology/client error) with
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
    const down = n["down"];
    const hitRate = n["hitRate"];
    return {
      id: string(n["id"], `nodes[${i}].id`),
      spec: withOverrides(
        componentSpecFromContent(defaults),
        n["overrides"],
        `nodes[${i}].overrides`,
      ),
      instances: number(n["instances"] ?? 1, `nodes[${i}].instances`),
      ...(down === undefined
        ? {}
        : { down: boolean(down, `nodes[${i}].down`) }),
      ...(hitRate === undefined
        ? {}
        : { hitRate: explained(hitRate, `nodes[${i}].hitRate`) }),
    };
  });
  const edges = array(root["edges"] ?? [], "edges").map((raw, i): Edge => {
    const e = record(raw, `edges[${i}]`);
    const filter = e["filter"];
    const mode = e["mode"];
    const weight = e["weight"];
    return {
      from: string(e["from"], `edges[${i}].from`),
      to: string(e["to"], `edges[${i}].to`),
      ...(filter === undefined
        ? {}
        : { filter: string(filter, `edges[${i}].filter`) as Edge["filter"] }),
      ...(mode === undefined
        ? {}
        : { mode: string(mode, `edges[${i}].mode`) as Edge["mode"] }),
      ...(weight === undefined
        ? {}
        : { weight: number(weight, `edges[${i}].weight`) }),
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

  const events = array(root["events"] ?? [], "events")
    .map((raw, i): ScenarioEvent => {
      const e = record(raw, `events[${i}]`);
      const atSeconds = number(e["atSeconds"], `events[${i}].atSeconds`);
      if (!Number.isFinite(atSeconds) || atSeconds < 0) {
        throw new ScenarioError(
          `events[${i}].atSeconds must be a time ≥ 0, got ${atSeconds}`,
        );
      }
      return {
        atSeconds,
        node: string(e["node"], `events[${i}].node`),
        down: boolean(e["down"], `events[${i}].down`),
      };
    })
    .sort((a, b) => a.atSeconds - b.atSeconds);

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
  for (const event of events) {
    if (!ids.has(event.node)) {
      throw new ScenarioError(`An event names unknown node "${event.node}"`);
    }
  }
  return {
    name: string(root["name"] ?? "Untitled scenario", "name"),
    description: string(root["description"] ?? "", "description"),
    seed: number(root["seed"] ?? 1, "seed"),
    durationSeconds,
    topology,
    clients,
    events,
  };
}

/**
 * Applies a node's overrides of its component's numbers. Each is
 * { "value": number, "source" | "reason": string }, so no number in a
 * scenario goes unexplained. The resulting spec is checked with the
 * topology.
 */
function withOverrides(
  spec: ComponentSpec,
  raw: unknown,
  path: string,
): ComponentSpec {
  if (raw === undefined) return spec;
  const overrides = record(raw, path);
  const patch: Partial<Record<(typeof OVERRIDABLE)[number], number>> = {};
  for (const [key, value] of Object.entries(overrides)) {
    const field = OVERRIDABLE.find((k) => k === key);
    if (field === undefined) {
      throw new ScenarioError(
        `${path}.${key} cannot be overridden; expected one of ${OVERRIDABLE.join(", ")}`,
      );
    }
    patch[field] = explained(value, `${path}.${key}`);
  }
  return Object.freeze({ ...spec, ...patch });
}

/**
 * Reads a number a scenario sets itself, { "value": number, "source" |
 * "reason": string }, and returns the value: no number goes unexplained.
 */
function explained(raw: unknown, path: string): number {
  const o = record(raw, path);
  const why = o["source"] ?? o["reason"];
  if (typeof why !== "string" || why.trim() === "") {
    throw new ScenarioError(
      `${path} needs a "source" or "reason" saying where its value comes from`,
    );
  }
  return number(o["value"], `${path}.value`);
}

/**
 * Runs a scenario and calls `onSecond` with the snapshot at the end of every
 * simulated second. Clients are evaluated, and events applied, at the start
 * of each tick.
 */
export function runScenario(
  scenario: Scenario,
  onSecond: (snapshot: Snapshot) => void,
): void {
  let sim = createSim(scenario.topology, { seed: scenario.seed });
  const { ticksPerSecond } = sim.config;
  const ticks = scenario.durationSeconds * ticksPerSecond;
  let next = 0; // index of the next event to apply
  for (let i = 0; i < ticks; i++) {
    const t = sim.tick / ticksPerSecond;
    for (; next < scenario.events.length; next++) {
      const event = scenario.events[next]!;
      if (event.atSeconds > t) break;
      sim = setNodeDown(sim, event.node, event.down);
    }
    const result = step(sim, clientTraffic(scenario.clients, t));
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

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") {
    throw new ScenarioError(`${path} must be true or false`);
  }
  return value;
}

function number(value: unknown, path: string): number {
  if (typeof value !== "number") {
    throw new ScenarioError(`${path} must be a number`);
  }
  return value;
}
