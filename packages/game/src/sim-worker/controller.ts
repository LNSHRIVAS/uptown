// The worker's run loop, as a plain module with its clock, timer and output
// injected, so tests can drive it without a browser. sim.worker.ts wires it
// to performance.now, setTimeout and Comlink.
//
// Time: the sim advances ticksPerSecond (10, @uptown/content sim.json) ×
// speed ticks per wall second. A wall-clock accumulator runs the ticks that
// are due on each wake; if the worker falls behind by more than
// MAX_CATCH_UP_SECONDS of wall time it drops the rest and runs slower than
// real time, instead of spiralling.
//
// Player actions are applied between ticks: the worker is single-threaded
// and a message is handled only between wakes, never inside one. Each is
// logged with the ticks completed when it was applied (LoggedAction).
import {
  advanceScenario,
  parseScenario,
  scenarioFinished,
  startScenario,
  type Scenario,
  type ScenarioRun,
  type Snapshot,
} from "@uptown/sim";
import {
  DESIGN_SCENARIO_ID,
  SPEEDS,
  type LoadOptions,
  type LoggedAction,
  type PlayerAction,
  type Design,
  type DesignReport,
  type ScenarioInfo,
  type SimWorkerApi,
  type Speed,
  type WorkerFrame,
} from "../worker-api";
import { applyAction, dataCenterMap, nodeState } from "./actions";
import {
  catalog,
  designReport,
  designToScenario,
  newDesign,
  scenarioToDesign,
} from "./design";
import { addSnapshot, emptyHistory, type History } from "./history";

/** The scenario id a running design takes in frames. */
export const DESIGN_ID = DESIGN_SCENARIO_ID;

/** Wall ms between wakes while playing: about one 60 fps frame. */
export const WAKE_INTERVAL_MS = 1000 / 60;
/** Wall seconds of ticks one wake may catch up on before dropping the rest. */
export const MAX_CATCH_UP_SECONDS = 0.25;
/** Wall ms between tick-time log lines in dev. */
export const DEV_LOG_INTERVAL_MS = 5_000;

export interface ControllerDeps {
  /** Scenario JSON by id, not yet parsed. */
  readonly scenarios: Readonly<Record<string, unknown>>;
  /** Wall-clock time, ms (performance.now). */
  readonly now: () => number;
  /** Runs `wake` once after `ms` (setTimeout); returns a cancel function. */
  readonly schedule: (wake: () => void, ms: number) => () => void;
  /** In dev, where tick timings are logged; absent in production. */
  readonly log?: (line: string) => void;
}

/** The worker API apart from subscribe, plus the frame listener to set. */
export interface Controller extends SimWorkerApi {
  /** The frame the subscriber would see now (for tests). */
  frame(): WorkerFrame;
}

export function createController(deps: ControllerDeps): Controller {
  const parsed = new Map<string, Scenario>();
  const infos: ScenarioInfo[] = Object.entries(deps.scenarios)
    .map(([id, json]) => {
      const scenario = parseScenario(json);
      parsed.set(id, scenario);
      return {
        id,
        name: scenario.name,
        description: scenario.description,
        durationSeconds: scenario.durationSeconds,
        nodeCount: scenario.topology.nodes.length,
        eventCount: scenario.events.length,
        map: dataCenterMap(scenario),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  let info: ScenarioInfo | null = null;
  let run: ScenarioRun | null = null;
  let snapshot: Snapshot | null = null;
  let log: LoggedAction[] = [];
  let playing = false;
  let speed: Speed = 1;
  let keepRunning = false;
  let scriptedEvents = true;
  let history: History = emptyHistory;
  let onFrame: ((frame: WorkerFrame) => void) | null = null;
  // The design running now, if any (restart runs it again), and how many
  // designs were loaded before it.
  let design: { scenario: Scenario; info: ScenarioInfo } | null = null;
  let revision = 0;

  let cancelWake: (() => void) | null = null;
  let lastWake = 0;
  let dueTicks = 0; // ticks owed to wall time, fractional
  let frameTicks = 0;
  let frameTickMs = 0;
  let frameMaxMs = 0;
  // Dev log window.
  let windowStart = 0;
  let windowTimes: number[] = [];

  const current = (): ScenarioRun => {
    if (run === null) throw new Error("No scenario loaded: call loadScenario");
    return run;
  };
  const finished = () => run !== null && !keepRunning && scenarioFinished(run);

  function frame(): WorkerFrame {
    const r = current();
    const timing = {
      ticks: frameTicks,
      meanTickMs: frameTicks === 0 ? 0 : frameTickMs / frameTicks,
      maxTickMs: frameMaxMs,
    };
    return {
      tick: r.sim.tick,
      timeSeconds: r.sim.tick / r.sim.config.ticksPerSecond,
      snapshot,
      scenario: info!,
      playing,
      speed,
      finished: finished(),
      keepRunning,
      nodes: r.sim.topology.nodes.map(nodeState),
      actionCount: log.length,
      timing,
      scriptedEvents,
      history: history.samples,
    };
  }

  function emit(): void {
    const f = frame();
    frameTicks = 0;
    frameTickMs = 0;
    frameMaxMs = 0;
    onFrame?.(f);
  }

  function tickOnce(): void {
    const t0 = deps.now();
    const result = advanceScenario(current());
    const ms = deps.now() - t0;
    run = result.run;
    snapshot = result.snapshot;
    history = addSnapshot(history, snapshot);
    frameTicks++;
    frameTickMs += ms;
    frameMaxMs = Math.max(frameMaxMs, ms);
    if (deps.log !== undefined) windowTimes.push(ms);
  }

  function devLog(wall: number): void {
    if (deps.log === undefined || wall - windowStart < DEV_LOG_INTERVAL_MS)
      return;
    if (windowTimes.length > 0) {
      const sorted = [...windowTimes].sort((a, b) => a - b);
      const mean = sorted.reduce((a, b) => a + b, 0) / sorted.length;
      const p99 = sorted[Math.floor(0.99 * (sorted.length - 1))]!;
      const seconds = (wall - windowStart) / 1000;
      deps.log(
        `[sim] ${(sorted.length / seconds).toFixed(0)} ticks/s at ${speed}×, ` +
          `${current().sim.topology.nodes.length} nodes: ` +
          `mean ${mean.toFixed(3)} ms, p99 ${p99.toFixed(3)} ms, ` +
          `max ${sorted.at(-1)!.toFixed(3)} ms per tick`,
      );
    }
    windowStart = wall;
    windowTimes = [];
  }

  function wake(): void {
    cancelWake = null;
    if (!playing) return;
    const wall = deps.now();
    const ticksPerSecond = current().sim.config.ticksPerSecond;
    dueTicks += ((wall - lastWake) / 1000) * ticksPerSecond * speed;
    lastWake = wall;
    const cap = MAX_CATCH_UP_SECONDS * ticksPerSecond * speed;
    if (dueTicks > cap) dueTicks = cap;
    while (dueTicks >= 1 && !finished()) {
      tickOnce();
      dueTicks--;
    }
    if (finished()) {
      stopLoop();
    } else {
      cancelWake = deps.schedule(wake, WAKE_INTERVAL_MS);
    }
    devLog(wall);
    if (frameTicks > 0 || !playing) emit();
  }

  function startLoop(): void {
    if (playing || finished()) return;
    playing = true;
    lastWake = deps.now();
    windowStart = lastWake;
    windowTimes = [];
    dueTicks = 0;
    cancelWake = deps.schedule(wake, WAKE_INTERVAL_MS);
  }

  function stopLoop(): void {
    playing = false;
    cancelWake?.();
    cancelWake = null;
    dueTicks = 0;
  }

  function reset(id: string, events: boolean): void {
    const scenario = parsed.get(id);
    if (scenario === undefined) throw new Error(`Unknown scenario "${id}"`);
    start(
      scenario,
      infos.find((i) => i.id === id)!,
      events,
    );
  }

  function start(scenario: Scenario, next: ScenarioInfo, events: boolean) {
    stopLoop();
    info = next;
    design = null;
    scriptedEvents = events;
    // Without its events the player makes the fixes (or the outages).
    run = startScenario(events ? scenario : { ...scenario, events: [] });
    snapshot = null;
    history = emptyHistory;
    log = [];
    // Without scripted events the player is playing, not watching a
    // replay: the run never stops at durationSeconds, the clients hold
    // their last rate (advanceScenario) until the player restarts.
    keepRunning = !events;
  }

  return {
    listScenarios: () => infos,
    loadScenario(id: string, options?: LoadOptions) {
      reset(id, options?.scriptedEvents ?? true);
      emit();
    },
    play() {
      current();
      startLoop();
      emit();
    },
    pause() {
      current();
      stopLoop();
      emit();
    },
    setSpeed(next) {
      if (!SPEEDS.includes(next)) {
        throw new Error(
          `Speed must be one of ${SPEEDS.join(", ")}, got ${next}`,
        );
      }
      speed = next;
      if (run !== null) emit();
    },
    step() {
      current();
      stopLoop();
      if (!finished()) tickOnce();
      emit();
    },
    restart() {
      if (design !== null) {
        const d = design;
        start(d.scenario, d.info, false);
        design = d;
      } else {
        reset(info?.id ?? "", scriptedEvents);
      }
      emit();
    },
    getCatalog: (service, level) => catalog(service, level),
    newDesign: (service) => newDesign(service),
    scenarioDesign(id) {
      const json = deps.scenarios[id];
      if (json === undefined) throw new Error(`Unknown scenario "${id}"`);
      return scenarioToDesign(json);
    },
    loadDesign(next: Design): DesignReport {
      const { report, scenario } = designReport(next);
      revision++;
      const d = {
        scenario,
        info: {
          id: DESIGN_ID,
          name: next.name,
          description: scenario.description,
          durationSeconds: scenario.durationSeconds,
          nodeCount: scenario.topology.nodes.length,
          eventCount: 0,
          map: dataCenterMap(scenario),
          revision,
        },
      };
      // Each edit runs the design afresh, playing at the current speed.
      start(d.scenario, d.info, false);
      design = d;
      startLoop();
      emit();
      return report;
    },
    exportDesign: (next) => designToScenario(next),
    importDesign: (json) => scenarioToDesign(json),
    keepRunning() {
      current();
      keepRunning = true;
      startLoop();
      emit();
    },
    act(action: PlayerAction) {
      const r = current();
      run = { ...r, sim: applyAction(r.sim, action) };
      log.push({ atTick: r.sim.tick, action });
      emit();
    },
    getActionLog: () => [...log],
    subscribe(listener) {
      onFrame = listener;
      if (run !== null) emit();
    },
    frame,
  };
}
