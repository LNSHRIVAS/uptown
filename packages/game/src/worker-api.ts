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
  /** For a design: how many designs were loaded before it (each edit is a new one). */
  readonly revision?: number;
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
  /** The level being played, if any (null in the sandbox). */
  readonly level: LevelFrame | null;
}

// ---- Levels -------------------------------------------------------------

/** A level as its request card and HUD show it (content's levels.json, read in the worker). */
export interface LevelInfo {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  /** The service it builds for (services.json). */
  readonly service: string;
  readonly serviceName: string;
  /** The unlocks.json level whose cards the drawer offers. */
  readonly cards: string;
  readonly citizen: {
    readonly name: string;
    readonly role: string;
    /** Which portrait to draw ("rosa"). */
    readonly portrait: string;
  };
  readonly request: {
    readonly greeting: string;
    readonly body: readonly string[];
    readonly signoff: string;
  };
  /** Her needs in plain words. */
  readonly needs: readonly {
    readonly id: string;
    readonly text: string;
    readonly detail: string;
  }[];
  readonly budgetPerMonth: number;
  readonly p99GoalMs: number;
  /** Town clock labels: when the shop opens, the rush starts and the level is judged. */
  readonly opensAt: string;
  readonly closesAt: string;
  readonly rushFrom: string;
  readonly until: string;
}

/**
 * Where a level is: the citizen's request is on screen (briefing), the
 * player builds before opening (building: the clock waits at opening time
 * and the morning's first trickle comes in), the day runs (open), or it
 * was judged (won, lost).
 */
export type LevelPhase = "briefing" | "building" | "open" | "won" | "lost";

/** The town clock. */
export interface LevelClock {
  /** "12:24". */
  readonly label: string;
  /** Town minutes after midnight. */
  readonly minute: number;
  /** The routine sending the most traffic now ("Lunch rush"), or null. */
  readonly period: string | null;
  /** How far through the day, 0–1. */
  readonly dayProgress: number;
}

/** How the run stands against the level's goals. */
export interface LevelGoals {
  readonly p99GoalMs: number;
  /** The last second's p99; null: no data. */
  readonly p99Ms: number | null;
  /** Share of the rush's seconds so far within the p99 goal; null before the rush. */
  readonly p99WithinShare: number | null;
  /** Share of the rush's requests so far that failed; null before the rush. */
  readonly errorShare: number | null;
  readonly costPerMonth: number;
  readonly budgetPerMonth: number;
  /** Whether the orders end in a store that keeps them (the requirement checks). */
  readonly ordersSafe: boolean;
}

/** A citizen's grumble over the shop: the first sign of trouble. */
export interface Grumble {
  readonly id: number;
  readonly text: string;
  /** Grumbles combined into this one (1: just this). */
  readonly count: number;
}

/** What a chat message is about. */
export type ChatTone = "slow" | "errors" | "lost" | "recovered" | "phone";

/** A chat message from the level's citizen. */
export interface ChatMessage {
  readonly id: number;
  /** Town clock label when it was sent. */
  readonly at: string;
  readonly tone: ChatTone;
  readonly text: string;
  /** Customer complaints (grumbles) combined into it since the last message. */
  readonly complaints: number;
}

/** The citizen phoning in when errors climb: fix it before the timer runs out. */
export interface PhoneCall {
  readonly id: number;
  readonly state: "ringing" | "resolved" | "missed";
  readonly text: string;
  /** Town clock label it started at, and the deadline. */
  readonly at: string;
  readonly deadline: string;
  /** Simulated seconds left (0 once resolved or missed). */
  readonly secondsLeft: number;
  readonly timerSeconds: number;
}

/** A lesson card: a real concept in plain words. */
export interface Lesson {
  readonly id: string;
  readonly concept: string;
  readonly title: string;
  readonly body: readonly string[];
  readonly source: string;
}

/** A line of a postmortem's timeline. */
export interface TimelineEntry {
  /** Town clock label. */
  readonly at: string;
  readonly text: string;
  readonly tone: "info" | "bad" | "good" | "action";
}

/** How the level ended, and the postmortem generated from the run. */
export interface LevelResult {
  readonly won: boolean;
  readonly headline: string;
  /** Each goal, met or not, with what the run did. */
  readonly goals: readonly {
    readonly label: string;
    readonly met: boolean;
    readonly detail: string;
  }[];
  readonly timeline: readonly TimelineEntry[];
  /** What caused the trouble (or kept it away), in plain words. */
  readonly cause: string;
  readonly helped: readonly string[];
  readonly lesson: Lesson;
}

/** A level's state in a frame. */
export interface LevelFrame {
  readonly id: string;
  readonly phase: LevelPhase;
  readonly clock: LevelClock;
  readonly goals: LevelGoals;
  /** The grumble showing now, if any. */
  readonly grumble: Grumble | null;
  /** Every chat message this day, oldest first. */
  readonly chats: readonly ChatMessage[];
  /** The latest phone call, if any. */
  readonly phone: PhoneCall | null;
  /** Set once judged (won or lost). */
  readonly result: LevelResult | null;
}

/** The sizes a component can come in (content's SizeId). */
export type Size = "small" | "medium" | "large";
export const SIZES: readonly Size[] = ["small", "medium", "large"];

/** The scenario id a running design takes in frames. */
export const DESIGN_SCENARIO_ID = "design";

/** The id the door takes as a cable's caller in a design. */
export const DOOR = "door";

/**
 * A piece the player placed on the data center floor: a component, its
 * size and instances, at a tile corner (u downstream, v across, in floor
 * tiles from the build room's origin, which is just inside the door).
 */
export interface DesignPiece {
  readonly id: string;
  /** Its component's id, as MapNode.kind. */
  readonly kind: string;
  readonly size: Size;
  readonly instances: number;
  readonly tile: { readonly u: number; readonly v: number };
  /**
   * The rest of a scenario node it was loaded from (queries, overrides, a
   * hit rate, indexed...), kept as is and written back on save.
   */
  readonly extra?: Readonly<Record<string, unknown>>;
}

/** A cable between two pieces, or from the door (DOOR) to a piece. */
export interface DesignCable {
  readonly from: string;
  readonly to: string;
  readonly mode: "sync" | "async";
  /** The rest of a scenario edge it was loaded from (filter, weight), kept as is. */
  readonly extra?: Readonly<Record<string, unknown>>;
}

/**
 * Who sends traffic in through the door: a scenario client without its
 * target, or with the piece the door is connected to (null: not yet).
 */
export interface DesignClient {
  readonly to: string | null;
  /** The client as in a scenario file (id, rate, mix, source), without "to". */
  readonly client: Readonly<Record<string, unknown>>;
}

/**
 * What the player builds: plain data the main thread edits and the worker
 * runs (it becomes a scenario). The cables from the door are the clients'
 * targets, so they are not in `cables`.
 */
export interface Design {
  readonly name: string;
  /** The town service it is built for (services.json), whose requirements apply; null for none. */
  readonly service: string | null;
  readonly pieces: readonly DesignPiece[];
  readonly cables: readonly DesignCable[];
  readonly clients: readonly DesignClient[];
}

/** A friendly message about a design, for the player. */
export interface DesignProblem {
  /** "error": the design cannot run yet; "warning": it runs, but look. */
  readonly level: "error" | "warning";
  readonly message: string;
  /** The pieces it is about, to highlight. */
  readonly pieces: readonly string[];
}

/** What the worker found when it loaded a design. */
export interface DesignReport {
  /** Whether traffic flows: the design had no errors and runs from tick 0. */
  readonly runs: boolean;
  readonly problems: readonly DesignProblem[];
  /**
   * Whether it runs and its writes end at stores meeting the service's
   * requirements (the engine's requirement checks): the orders are safe.
   */
  readonly ordersSafe: boolean;
}

/** One size a card can come in, with its price. */
export interface CardSize {
  readonly id: Size;
  /** The product's name for it, e.g. "Standard-2X". */
  readonly product: string;
  /** Requests it works on at once per instance (threads, vCPUs). */
  readonly servers: number;
  /** US dollars per month for one instance. */
  readonly monthly: number;
}

/** A requirement of the service and whether a card's component meets it. */
export interface CardRequirement {
  /** In plain words: "Transactions". */
  readonly label: string;
  readonly met: boolean;
  /** Why not, from the engine's requirement check; null when met. */
  readonly reason: string | null;
}

/** A card in the build drawer. */
export interface CatalogCard {
  readonly component: string;
  readonly tabs: readonly string[];
  readonly name: string;
  readonly product: string;
  readonly strength: string;
  readonly weakness: string;
  readonly bestFor: string;
  /** Null: one size (a managed service). Else small, medium and large. */
  readonly sizes: readonly CardSize[] | null;
  /** US dollars per month for one instance at its smallest size. */
  readonly monthly: number;
  /** US dollars per million requests on top, or null. */
  readonly perMillionRequests: number | null;
  /**
   * The service's requirements, for a card that stores data; empty for a
   * card that does not (it passes writes on to whatever is behind it).
   */
  readonly requirements: readonly CardRequirement[];
  /**
   * For a card that passes writes on (a cache-aside cache), what it says
   * instead of the requirements: "Can't store the orders on its own".
   * Null for every other card.
   */
  readonly aloneHint: string | null;
}

/** A town service, as build mode shows it. */
export interface ServiceInfo {
  readonly id: string;
  readonly name: string;
  readonly door: string;
  readonly description: string;
  /** Its requirements in plain words. */
  readonly needs: readonly string[];
}

/** What the build drawer offers for one service at one level. */
export interface Catalog {
  readonly level: string;
  readonly tabs: readonly { readonly id: string; readonly name: string }[];
  /** The unlocked cards, in content order. */
  readonly cards: readonly CatalogCard[];
  readonly service: ServiceInfo | null;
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
  /** Runs `ticks` ticks at once, paused, then posts one frame (stops at the end or a verdict). */
  advance(ticks: number): void;
  /** The current scenario again from tick 0, paused, with an empty log (same options). */
  restart(): void;
  /** Past the end: keeps playing with the clients at their last rate. */
  keepRunning(): void;
  /** Applies a player action at the current tick boundary and logs it. */
  act(action: PlayerAction): void;
  getActionLog(): readonly LoggedAction[];
  /** The build drawer's cards for a service (null: none) at a level (default: content's). */
  getCatalog(service: string | null, level?: string): Catalog;
  /** An empty room for a service: no pieces, its clients at the door. */
  newDesign(service: string): Design;
  /** A shipped scenario as a design, to build on. */
  scenarioDesign(id: string): Design;
  /**
   * Runs a design from tick 0 (playing, at the current speed) when it can
   * run; otherwise shows its pieces idle. Returns what it found.
   */
  loadDesign(design: Design): DesignReport;
  /** A design as scenario JSON, to save. */
  exportDesign(design: Design): unknown;
  /** Scenario JSON (a saved design or any scenario file) as a design. Throws with what is wrong. */
  importDesign(json: unknown): Design;
  /** The level's request card and goals. */
  getLevel(id: string): LevelInfo;
  /**
   * Starts a level: its request shows (briefing) over an empty room for
   * its service, idle. Returns the empty design to build on.
   */
  loadLevel(id: string): Design;
  /**
   * The player starts building: designs now run with the morning's first
   * trickle while the clock waits at opening time.
   */
  startBuilding(): void;
  /** Opens the shop: the running design from opening time, with the town's day. */
  openShop(): void;
  /** The same design from opening time again, with a fresh day. */
  retryDay(): void;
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
