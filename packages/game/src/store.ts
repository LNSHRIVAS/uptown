// UI state (Zustand): what the worker last sent, and the player's UI
// choices. It holds frames as received and computes nothing from them.
import type { Remote } from "comlink";
import { create } from "zustand";
import {
  connectSimWorker,
  frameListener,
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
  // Open where there is room for it beside the scene.
  panelOpen:
    typeof window === "undefined" ||
    window.matchMedia("(min-width: 900px)").matches,
  setPanelOpen: (panelOpen) => set({ panelOpen }),
  error: null,
  setError: (error) => set({ error }),
}));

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

/** Loads the scenario list, then the first scenario. */
export async function startUp(): Promise<void> {
  const scenarios = await sim().listScenarios();
  useUi.setState({ scenarios });
  const first = scenarios[0];
  if (first !== undefined) await sim().loadScenario(first.id);
}
