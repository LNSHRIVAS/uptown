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
  /** The last error the worker reported (e.g. a refused action). */
  readonly error: string | null;
  readonly setError: (error: string | null) => void;
}

export const useUi = create<UiState>()((set) => ({
  scenarios: [],
  frame: null,
  previousFrame: null,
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
        useUi.setState((s) => ({ frame, previousFrame: s.frame })),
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
