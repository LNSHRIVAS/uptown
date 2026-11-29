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
  advance: (ticks) => controller.advance(ticks),
  restart: () => controller.restart(),
  keepRunning: () => controller.keepRunning(),
  act: (action) => controller.act(action),
  getActionLog: () => controller.getActionLog(),
  getCatalog: (service, level) => controller.getCatalog(service, level),
  newDesign: (service) => controller.newDesign(service),
  scenarioDesign: (id) => controller.scenarioDesign(id),
  loadDesign: (design) => controller.loadDesign(design),
  exportDesign: (design) => controller.exportDesign(design),
  importDesign: (json) => controller.importDesign(json),
  getLevel: (id) => controller.getLevel(id),
  loadLevel: (id) => controller.loadLevel(id),
  startBuilding: () => controller.startBuilding(),
  openShop: () => controller.openShop(),
  retryDay: () => controller.retryDay(),
  subscribe: (onFrame) => controller.subscribe(onFrame),
};

Comlink.expose(api);
