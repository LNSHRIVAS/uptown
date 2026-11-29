// Public entry point of @uptown/sim.
//
// Rules for everything under src/ (see CLAUDE.md):
// - No imports from rendering, DOM, React, Three.js or Node.
// - No Math.random(): use the seeded RNG.
// - No magic numbers: defaults live in @uptown/content with a source.
export {
  ClientError,
  clientTraffic,
  rateAt,
  validateClients,
  type Client,
  type RateCurve,
  type RatePoint,
  type RequestMix,
} from "./clients";
export {
  componentSpecFromContent,
  ContentError,
  queryMixFromContent,
  queryProfileFromContent,
} from "./content";
export {
  createSim,
  isDown,
  run,
  setNodeDown,
  setNodeDropStale,
  setNodeHitRate,
  setNodeIndexed,
  setNodeInstances,
  step,
} from "./engine";
export {
  latencyPercentileMs,
  sakasegawaWaitMs,
  serveQueue,
  steadyQueueLength,
  timeoutShare,
  utilizationForOccupancy,
  utilizationForQueueLength,
  type QueueInput,
  type QueueResult,
} from "./queue";
export { hasJobs, reportHeader, reportRow } from "./report";
export {
  addArrivals,
  backlogCount,
  expireBefore,
  oldestAgeMs,
  pullRate,
  takeOldest,
  type ConsumerState,
} from "./broker";
export {
  checkRequirements,
  writePathStores,
  type Requirement,
  type ServiceRequirements,
  type UnmetRequirement,
} from "./requirements";
export {
  callShares,
  carries,
  routeEdges,
  routeServed,
  weightOf,
} from "./routing";
export {
  advanceScenario,
  parseScenario,
  runScenario,
  scenarioFinished,
  scenarioTimeSeconds,
  ScenarioError,
  startScenario,
  type GridPosition,
  type Scenario,
  type ScenarioEvent,
  type ScenarioRun,
} from "./scenario";
export {
  createRng,
  nextFloat,
  nextUint32,
  type RngDraw,
  type RngState,
} from "./rng";
export {
  mixServiceTimeMs,
  queriesFor,
  runsAs,
  serversOf,
  serviceTimeFor,
  type CostedNode,
} from "./service";
export { TopologyError, topologicalOrder, validateTopology } from "./topology";
export { TrafficError, validateTraffic } from "./traffic";
export * from "./types";
export {
  busiestRoutine,
  clockLabel,
  clockMinutes,
  routineDensity,
  routineRates,
  ScheduleError,
  serviceVisitsFromContent,
  simSecondsAt,
  townDayFromContent,
  townMinute,
  townRate,
  townRateCurve,
  type Routine,
  type ServiceVisits,
  type TownDay,
} from "./schedule";
