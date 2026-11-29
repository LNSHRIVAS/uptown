// Scenarios: a topology, its clients and how long to run, loaded from plain
// JSON (already parsed). Pure: the CLI does the file reading and printing.

import {
  componentDefaults,
  SIZE_IDS,
  type ComponentDefaults,
  type SizeId,
} from "@uptown/content";
import { clientTraffic, validateClients, type Client } from "./clients";
import {
  componentSpecFromContent,
  ContentError,
  queryProfileFromContent,
} from "./content";
import { createSim, setNodeDown, setNodeIndexed, step } from "./engine";
import { validateTopology } from "./topology";
import {
  REQUEST_TYPES,
  type ComponentSpec,
  type Edge,
  type NodeInstance,
  type QueryCount,
  type QueryMix,
  type RequestType,
  type Sim,
  type Snapshot,
  type Topology,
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
  /**
   * Where the data center view draws each node that has a "position", by
   * node id. Presentation only: the simulation never reads it.
   */
  readonly positions: Readonly<Record<string, GridPosition>>;
  /** The size each node runs at, by node id ("small" when it names none). */
  readonly sizes: Readonly<Record<string, SizeId>>;
}

/**
 * A node's place on the data center floor, in grid cells: x grows to the
 * right (downstream, as traffic flows), y grows towards the viewer (the
 * next row). Fractions are allowed.
 */
export interface GridPosition {
  readonly x: number;
  readonly y: number;
}

/**
 * A change to a node at a moment in the run: it goes down or comes back up
 * (`down`), or its indexes are added or dropped (`indexed`).
 */
export type ScenarioEvent = {
  /** Simulated time it happens, in seconds: from the first tick starting then. */
  readonly atSeconds: number;
  readonly node: string;
} & (
  | { readonly down: boolean; readonly indexed?: undefined }
  | { readonly indexed: boolean; readonly down?: undefined }
);

/** The component numbers a scenario node may override (see parseScenario). */
const OVERRIDABLE = [
  "serviceTimeMs",
  "concurrencyPerInstance",
  "poolSize",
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
 * ("hitRate": { "value": 0.9, "reason": "..." }). A database node may say
 * what its service's requests cost, queries per request by profile for each
 * type it changes ("queries": { "read": { "counts": { "pk-lookup": 0.6,
 * "unindexed-scan": 0.8 }, "reason": "..." } }), and whether its tables
 * have their indexes ("indexed": true), and a server node whether it drops
 * stale requests ("dropStaleRequests": true, the player's rack-timeout).
 * A node may pick one of its component's sizes ("size": "medium"), which
 * sets its servers per instance and price from the content.
 * A node may say where the data center view draws it ("position":
 * { "x": 0, "y": 1 }, grid cells), which the simulation ignores.
 * Edges may carry a routing "weight",
 * nodes a "down" flag, and "events" mark nodes down or up, or add or drop
 * their indexes, during the run. Throws ScenarioError (or the
 * topology/client error) with what to fix.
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
    const queries = n["queries"];
    const indexed = n["indexed"];
    const dropStale = n["dropStaleRequests"];
    const size = sizeOf(n["size"], defaults, `nodes[${i}].size`);
    const spec = withOverrides(
      componentSpecFromContent(defaults, size),
      n["overrides"],
      `nodes[${i}].overrides`,
    );
    return {
      id: string(n["id"], `nodes[${i}].id`),
      spec:
        dropStale === undefined
          ? spec
          : Object.freeze({
              ...spec,
              dropStaleRequests: boolean(
                dropStale,
                `nodes[${i}].dropStaleRequests`,
              ),
            }),
      instances: number(n["instances"] ?? 1, `nodes[${i}].instances`),
      ...(down === undefined
        ? {}
        : { down: boolean(down, `nodes[${i}].down`) }),
      ...(hitRate === undefined
        ? {}
        : { hitRate: explained(hitRate, `nodes[${i}].hitRate`) }),
      ...(queries === undefined
        ? {}
        : { queries: queryMix(queries, `nodes[${i}].queries`) }),
      ...(indexed === undefined
        ? {}
        : { indexed: boolean(indexed, `nodes[${i}].indexed`) }),
    };
  });
  const positions: Record<string, GridPosition> = {};
  array(root["nodes"], "nodes").forEach((raw, i) => {
    const position = (raw as Record<string, unknown>)["position"];
    if (position === undefined) return;
    positions[nodes[i]!.id] = gridPosition(position, `nodes[${i}].position`);
  });
  const sizes: Record<string, SizeId> = {};
  array(root["nodes"], "nodes").forEach((raw, i) => {
    const n = raw as Record<string, unknown>;
    const defaults = components[n["component"] as string]!;
    sizes[nodes[i]!.id] = sizeOf(n["size"], defaults, `nodes[${i}].size`);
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
      const node = string(e["node"], `events[${i}].node`);
      const hasDown = e["down"] !== undefined;
      const hasIndexed = e["indexed"] !== undefined;
      if (hasDown === hasIndexed) {
        throw new ScenarioError(
          `events[${i}] must set exactly one of "down" and "indexed"`,
        );
      }
      return hasDown
        ? { atSeconds, node, down: boolean(e["down"], `events[${i}].down`) }
        : {
            atSeconds,
            node,
            indexed: boolean(e["indexed"], `events[${i}].indexed`),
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
    positions,
    sizes,
  };
}

/** Reads a node's "size" ("small", "medium", "large"); absent is small. */
function sizeOf(
  raw: unknown,
  defaults: ComponentDefaults,
  path: string,
): SizeId {
  if (raw === undefined) return "small";
  const name = string(raw, path);
  const size = SIZE_IDS.find((s) => s === name);
  if (size === undefined) {
    throw new ScenarioError(
      `${path} "${name}" is not a size; expected one of ${SIZE_IDS.join(", ")}`,
    );
  }
  if (size !== "small" && defaults.sizes?.[size] === undefined) {
    throw new ScenarioError(
      `${path}: ${defaults.name} comes in one size, so it cannot be "${size}"`,
    );
  }
  return size;
}

/** Reads a node's { "x": number, "y": number } grid position. */
function gridPosition(raw: unknown, path: string): GridPosition {
  const o = record(raw, path);
  const x = number(o["x"], `${path}.x`);
  const y = number(o["y"], `${path}.y`);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new ScenarioError(`${path} must have finite x and y, got ${x}, ${y}`);
  }
  return { x, y };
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
 * Reads a node's queries per request: for each request type it names,
 * { "counts": { "<profile id>": number, ... }, "source" | "reason": string }.
 * The profiles come from @uptown/content, so their times are sourced there;
 * the counts are the scenario's own numbers and must say why.
 */
function queryMix(raw: unknown, path: string): QueryMix {
  const byType = record(raw, path);
  const mix: Partial<Record<RequestType, readonly QueryCount[]>> = {};
  for (const [type, value] of Object.entries(byType)) {
    const at = `${path}.${type}`;
    const t = REQUEST_TYPES.find((r) => r === type);
    if (t === undefined) {
      throw new ScenarioError(
        `${at} is not a request type; expected one of ${REQUEST_TYPES.join(", ")}`,
      );
    }
    const o = record(value, at);
    const why = o["source"] ?? o["reason"];
    if (typeof why !== "string" || why.trim() === "") {
      throw new ScenarioError(
        `${at} needs a "source" or "reason" saying where its counts come from`,
      );
    }
    mix[t] = Object.entries(record(o["counts"], `${at}.counts`)).map(
      ([id, count]) => {
        try {
          return {
            profile: queryProfileFromContent(id),
            count: number(count, `${at}.counts.${id}`),
          };
        } catch (error) {
          if (error instanceof ContentError) {
            throw new ScenarioError(`${at}.counts: ${error.message}`);
          }
          throw error;
        }
      },
    );
  }
  return mix;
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
 * A scenario in progress: the sim, and the next of its events to apply.
 * Plain immutable data, like Sim, so a run can be saved, replayed or
 * changed by player actions (any Sim → Sim action applied to `sim`).
 */
export interface ScenarioRun {
  readonly scenario: Scenario;
  readonly sim: Sim;
  /** Index of the next event in scenario.events still to apply. */
  readonly nextEvent: number;
}

/** A scenario at tick 0, ready for advanceScenario. */
export function startScenario(scenario: Scenario): ScenarioRun {
  return Object.freeze({
    scenario,
    sim: createSim(scenario.topology, { seed: scenario.seed }),
    nextEvent: 0,
  });
}

/** Simulated seconds elapsed in a run: at the start of its next tick. */
export function scenarioTimeSeconds(run: ScenarioRun): number {
  return run.sim.tick / run.sim.config.ticksPerSecond;
}

/** Whether a run has played its scenario's whole duration. */
export function scenarioFinished(run: ScenarioRun): boolean {
  return scenarioTimeSeconds(run) >= run.scenario.durationSeconds;
}

/**
 * Advances a run by one tick: applies the events due at the start of the
 * tick, then steps under the clients' traffic at that time. Past the
 * scenario's duration it keeps going, with the clients held at their rate
 * at durationSeconds (the game's "keep running"). Does not modify its input.
 */
export function advanceScenario(run: ScenarioRun): {
  readonly run: ScenarioRun;
  readonly snapshot: Snapshot;
} {
  const { scenario } = run;
  const t = scenarioTimeSeconds(run);
  let { sim, nextEvent } = run;
  for (; nextEvent < scenario.events.length; nextEvent++) {
    const event = scenario.events[nextEvent]!;
    if (event.atSeconds > t) break;
    sim =
      event.down === undefined
        ? setNodeIndexed(sim, event.node, event.indexed)
        : setNodeDown(sim, event.node, event.down);
  }
  const traffic = clientTraffic(
    scenario.clients,
    Math.min(t, scenario.durationSeconds),
  );
  const result = step(sim, traffic);
  return {
    run: Object.freeze({ scenario, sim: result.sim, nextEvent }),
    snapshot: result.snapshot,
  };
}

/**
 * Runs a scenario and calls `onSecond` with the snapshot at the end of every
 * simulated second. Clients are evaluated, and events applied, at the start
 * of each tick (advanceScenario).
 */
export function runScenario(
  scenario: Scenario,
  onSecond: (snapshot: Snapshot) => void,
): void {
  let run = startScenario(scenario);
  const { ticksPerSecond } = run.sim.config;
  const ticks = scenario.durationSeconds * ticksPerSecond;
  for (let i = 0; i < ticks; i++) {
    const next = advanceScenario(run);
    run = next.run;
    if (next.snapshot.tick % ticksPerSecond === 0) onSecond(next.snapshot);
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
