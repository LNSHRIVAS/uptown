// UI state (Zustand): what the worker last sent, and the player's UI
// choices. It holds frames as received and computes nothing from them.
import type { Remote } from "comlink";
import { create } from "zustand";
import type { Quality } from "./scene/town/townTheme";
import {
  connectSimWorker,
  frameListener,
  type LevelInfo,
  type ScenarioInfo,
  type SimWorkerApi,
  type WorkerFrame,
} from "./worker-api";

interface UiState {
  readonly scenarios: readonly ScenarioInfo[];
  /** The latest frame from the worker, and the one before it. */
  readonly frame: WorkerFrame | null;
  readonly previousFrame: WorkerFrame | null;
  /** When each arrived, wall ms (performance.now), for interpolation. */
  readonly frameAt: number;
  readonly previousFrameAt: number | null;
  /** The node the pointer is over in the data center view, if any. */
  readonly hovered: string | null;
  readonly setHovered: (id: string | null) => void;
  /** The node whose engineer panel is open, if any. */
  readonly selected: string | null;
  readonly setSelected: (id: string | null) => void;
  /** Whether the side panel is open. */
  readonly panelOpen: boolean;
  readonly setPanelOpen: (open: boolean) => void;
  /**
   * Which view the scene shows: the town, the zoom into the data center
   * building (and back out), or the data center inside it.
   */
  readonly view: View;
  readonly setView: (view: View) => void;
  /** Render quality: "low" draws fewer citizens, no tilt-shift and simpler shadows. */
  readonly quality: Quality;
  readonly setQuality: (quality: Quality) => void;
  /** The player asked for less motion (prefers-reduced-motion). */
  readonly reducedMotion: boolean;
  /** Whether the opening hint was dismissed (or done: the player went inside). */
  readonly hintDone: boolean;
  readonly setHintDone: (done: boolean) => void;
  /** The level being played (its request card), or null in the sandbox. */
  readonly level: LevelInfo | null;
  /** Whether the lesson book is open. */
  readonly lessonBookOpen: boolean;
  /** The phone call the player answered (its id), to show what was said. */
  readonly answeredCall: number | null;
  /** The last error the worker reported (e.g. a refused action). */
  readonly error: string | null;
  readonly setError: (error: string | null) => void;
}

export const useUi = create<UiState>()((set) => ({
  scenarios: [],
  frame: null,
  previousFrame: null,
  frameAt: 0,
  previousFrameAt: null,
  hovered: null,
  setHovered: (hovered) => set({ hovered }),
  selected: null,
  setSelected: (selected) => set({ selected }),
  // Collapsed at first: the scene is the game.
  panelOpen: false,
  setPanelOpen: (panelOpen) => set({ panelOpen }),
  view: "town",
  // Leaving the data center closes its engineer panel.
  setView: (view) =>
    set(
      view === "town" || view === "leaving"
        ? { view, selected: null, hovered: null }
        : { view },
    ),
  quality: "high",
  setQuality: (quality) => set({ quality }),
  reducedMotion:
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  hintDone: false,
  setHintDone: (hintDone) => set({ hintDone }),
  level: null,
  lessonBookOpen: false,
  answeredCall: null,
  error: null,
  setError: (error) => set({ error }),
}));

if (typeof window !== "undefined") {
  window
    .matchMedia("(prefers-reduced-motion: reduce)")
    .addEventListener("change", (e) =>
      useUi.setState({ reducedMotion: e.matches }),
    );
}

/** The scene's views: the town, zooming in or out, or the data center inside. */
export type View = "town" | "entering" | "datacenter" | "leaving";

/** The level the game opens on. */
export const OPENING_LEVEL = "rosa-bakery";

/** The missing-index story, still in the picker. */
export const OPENING_SCENARIO = "missing-index";
let worker: Remote<SimWorkerApi> | null = null;

/** The worker's API, started on first use. */
export function sim(): Remote<SimWorkerApi> {
  if (worker === null) {
    worker = connectSimWorker();
    void worker.subscribe(
      frameListener((frame) =>
        useUi.setState((s) =>
          // A frame with the same snapshot (a pause, a speed change, an
          // action) keeps the blend going between the same two snapshots.
          s.frame !== null &&
          s.frame.scenario.id === frame.scenario.id &&
          s.frame.snapshot?.tick === frame.snapshot?.tick
            ? { frame }
            : {
                frame,
                // A new scenario closes the engineer panel.
                ...(s.frame?.scenario.id === frame.scenario.id
                  ? {}
                  : { selected: null }),
                previousFrame: s.frame,
                frameAt: performance.now(),
                previousFrameAt: s.frame === null ? null : s.frameAt,
              },
        ),
      ),
    );
  }
  return worker;
}

/** Calls the worker, showing any error it reports instead of throwing. */
export function send(call: (api: Remote<SimWorkerApi>) => Promise<unknown>) {
  call(sim()).then(
    () => useUi.getState().setError(null),
    (e: unknown) =>
      useUi.getState().setError(e instanceof Error ? e.message : String(e)),
  );
}

/**
 * Loads a level: its request card over the town, an empty room for its
 * service behind it, paused until the player starts building.
 */
export async function startLevel(id: string = OPENING_LEVEL): Promise<void> {
  const api = sim();
  const level = await api.getLevel(id);
  await api.loadLevel(id);
  useUi.setState({ level, answeredCall: null });
}

/** Loads the scenario list, then the opening state: Level 1's request in the town. */
export async function startUp(): Promise<void> {
  const scenarios = await sim().listScenarios();
  useUi.setState({ scenarios });
  await startLevel(OPENING_LEVEL);
}
