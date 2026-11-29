// The main thread's only door to the simulation: the worker's API and the
// messages it posts, as types, and connectSimWorker() to start it. The
// simulation itself runs in sim-worker/; the page only renders what that
// worker sends (CLAUDE.md principle 1). From @uptown/sim the main thread
// may import types only, which the lint rules enforce.
import * as Comlink from "comlink";
import type { Snapshot } from "@uptown/sim";

/** How many times faster than real time the simulation runs. */
export type Speed = 1 | 2 | 5 | 10;
export const SPEEDS: readonly Speed[] = [1, 2, 5, 10];

/** A change the player makes to a node. Each maps to one engine setting. */
export type PlayerAction =
  | { readonly kind: "setDown"; readonly node: string; readonly down: boolean }
  | {
      readonly kind: "setIndexed";
      readonly node: string;
      readonly indexed: boolean;
    }
  | {
      readonly kind: "setDropStale";
      readonly node: string;
      readonly dropStale: boolean;
    }
  | {
      readonly kind: "setInstances";
      readonly node: string;
      readonly instances: number;
    }
  | {
      readonly kind: "setHitRate";
      readonly node: string;
      /** 0–1. */
      readonly hitRate: number;
    };

/**
 * A player action as the worker applied it: between ticks, after `atTick`
 * ticks had run, so it takes effect from tick atTick + 1. Replaying the log
 * on the same scenario gives the same snapshots.
 */
export interface LoggedAction {
  readonly atTick: number;
  readonly action: PlayerAction;
}

/** A scenario the picker can offer. */
export interface ScenarioInfo {
  /** Its file name in packages/content/scenarios, without .json. */
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly durationSeconds: number;
  readonly nodeCount: number;
  /** How many scripted events (outages, index changes) it has. */
  readonly eventCount: number;
  /** What the data center view draws: the scenario's wiring, fixed per scenario. */
  readonly map: DataCenterMap;
}

/** A node as the data center view places it. */
export interface MapNode {
  readonly id: string;
  /** Its component's id: "server", "load-balancer", "cache", "database", "cdn", "queue". */
  readonly kind: string;
  /** Its component's display name. */
  readonly name: string;
  /** Its "position" in the scenario file, in grid cells, if it has one. */
  readonly position: { readonly x: number; readonly y: number } | null;
}

/** An edge as the data center view draws it: a cable. */
export interface MapEdge {
  readonly from: string;
  readonly to: string;
  /** Whether the caller waits for the call ("sync") or not ("async"). */
  readonly mode: "sync" | "async";
  /** The request type it carries, or null for every type. */
  readonly filter: "read" | "write" | "static" | null;
}

/** A scenario's wiring for the data center view. */
export interface DataCenterMap {
  /** In the scenario's order. */
  readonly nodes: readonly MapNode[];
  readonly edges: readonly MapEdge[];
  /** The nodes the town's clients send to, in the scenario's order. */
  readonly entries: readonly string[];
}

/** A node's player-settable state, for the controls. */
export interface NodeState {
  readonly id: string;
  /** Its component's display name. */
  readonly component: string;
  /** Its component's id, as MapNode.kind. */
  readonly kind: string;
  readonly instances: number;
  /** The player's (or an event's) down flag. */
  readonly down: boolean;
  /** Down for the simulation: flagged down, or running no instances. */
  readonly offline: boolean;
  readonly indexed: boolean;
  readonly dropStale: boolean;
  /** Whether any of its queries has an indexed version to switch to. */
  readonly canIndex: boolean;
  /** Whether it runs app code, where rack-timeout can drop stale requests. */
  readonly canDropStale: boolean;
  /**
   * Its hit rate, 0–1, for a node that answers some requests itself (a
   * cache, a CDN); null for every other node.
   */
  readonly hitRate: number | null;
  /** The range its component's source supports for the hit rate, or null. */
  readonly hitRateRange: { readonly min: number; readonly max: number } | null;
  /** The request types its hit rate applies to (reads; a CDN's static files). */
  readonly cachedTypes: readonly ("read" | "write" | "static")[];
  /** Whether callers skip it when it is down (a cache-aside cache). */
  readonly failOpen: boolean;
  /** Whether the work it forwards is its caller's own call (cache-aside). */
  readonly aside: boolean;
  /** Whether it is a message broker (a queue). */
  readonly broker: boolean;
}

/** Simulated seconds of history the worker keeps for sparklines. */
export const HISTORY_SECONDS = 60;

/** One node over one simulated second: the means over its ticks. */
export interface NodeSample {
  readonly utilization: number;
  /** null: no request succeeded there that second. */
  readonly p99Ms: number | null;
  /** Failed at the node, req/s. */
  readonly errorRate: number;
}

/** Every node over one simulated second. */
export interface HistorySample {
  /** The second it ends at, simulated seconds. */
  readonly timeSeconds: number;
  readonly nodes: Readonly<Record<string, NodeSample>>;
}

/** How long the worker's ticks took during one frame, wall-clock ms. */
export interface TickTiming {
  /** Ticks run since the previous frame. */
  readonly ticks: number;
  readonly meanTickMs: number;
  readonly maxTickMs: number;
}

/**
 * What the worker posts after every change: the latest snapshot and the
 * state of the run. Every frame carries its tick and simulated time, so the
 * renderer can interpolate between the last two.
 */
export interface WorkerFrame {
  /** Ticks completed. */
  readonly tick: number;
  /** Simulated seconds elapsed at the end of that tick. */
  readonly timeSeconds: number;
  /** The last tick's snapshot; null before the first tick. */
  readonly snapshot: Snapshot | null;
  readonly scenario: ScenarioInfo;
  readonly playing: boolean;
  readonly speed: Speed;
  /** Played its whole duration and stopped there, waiting for the player. */
  readonly finished: boolean;
  /** Running past the end, with the clients at their last rate. */
  readonly keepRunning: boolean;
  readonly nodes: readonly NodeState[];
  readonly actionCount: number;
  readonly timing: TickTiming;
  /** Whether the scenario's scripted events run (the player may turn them off). */
  readonly scriptedEvents: boolean;
  /** The last HISTORY_SECONDS simulated seconds, oldest first. */
  readonly history: readonly HistorySample[];
}

/** How to load a scenario. */
export interface LoadOptions {
  /** Run its scripted events (default true); off, the player makes the fixes. */
  readonly scriptedEvents?: boolean;
}

/** The worker's API, called through Comlink (every call is async). */
export interface SimWorkerApi {
  listScenarios(): readonly ScenarioInfo[];
  /** Starts a scenario at tick 0, paused, with an empty action log. */
  loadScenario(id: string, options?: LoadOptions): void;
  play(): void;
  pause(): void;
  setSpeed(speed: Speed): void;
  /** Runs exactly one tick, paused. */
  step(): void;
  /** The current scenario again from tick 0, paused, with an empty log (same options). */
  restart(): void;
  /** Past the end: keeps playing with the clients at their last rate. */
  keepRunning(): void;
  /** Applies a player action at the current tick boundary and logs it. */
  act(action: PlayerAction): void;
  getActionLog(): readonly LoggedAction[];
  /** Calls `onFrame` with a frame after every change, until replaced. */
  subscribe(onFrame: (frame: WorkerFrame) => void): void;
}

/** Starts the simulation worker and returns its API. */
export function connectSimWorker(): Comlink.Remote<SimWorkerApi> {
  const worker = new Worker(
    new URL("./sim-worker/sim.worker.ts", import.meta.url),
    { type: "module", name: "uptown-sim" },
  );
  return Comlink.wrap<SimWorkerApi>(worker);
}

/** Wraps a frame callback so it can cross to the worker. */
export function frameListener(
  onFrame: (frame: WorkerFrame) => void,
): (frame: WorkerFrame) => void {
  return Comlink.proxy(onFrame);
}
