// The simulation's Web Worker: runs the controller on the worker's own
// clock and timers and exposes it to the main thread through Comlink.
import * as Comlink from "comlink";
import type { SimWorkerApi } from "../worker-api";
import { createController } from "./controller";
import { bundledScenarios } from "./scenarios";

const controller = createController({
  scenarios: bundledScenarios,
  now: () => performance.now(),
  schedule: (wake, ms) => {
    const id = setTimeout(wake, ms);
    return () => clearTimeout(id);
  },
  ...(import.meta.env.DEV ? { log: (line: string) => console.info(line) } : {}),
});

const api: SimWorkerApi = {
  listScenarios: () => controller.listScenarios(),
  loadScenario: (id, options) => controller.loadScenario(id, options),
  play: () => controller.play(),
  pause: () => controller.pause(),
  setSpeed: (speed) => controller.setSpeed(speed),
  step: () => controller.step(),
  restart: () => controller.restart(),
  keepRunning: () => controller.keepRunning(),
  act: (action) => controller.act(action),
  getActionLog: () => controller.getActionLog(),
  subscribe: (onFrame) => controller.subscribe(onFrame),
};

Comlink.expose(api);
