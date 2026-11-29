# Uptown

**Keep your town up.**

Uptown is a cozy, cartoon-style 3D town builder that teaches real system design.
The townsfolk need services: a noticeboard website, bakery orders, photo
sharing, a streaming service called CouchCinema, a town bank. You build the
tech infrastructure in the town's data center to serve them. Citizen behavior
generates real traffic, and a real simulation decides whether your system holds
up.

Easy to play, deep to master: a beginner gets the goal in 30 seconds, while the
engineer view shows real metrics (utilization, queue depth, p50/p99 latency,
error rates, cost).

## Principles

- **The simulation is the source of truth.** Everything on screen comes from
  simulation snapshots.
- **Real, not scripted.** Failures come out of the model (capacity, queueing,
  consistency), not from hard-coded "wrong answer" checks.
- **Directionally accurate.** Every default number cites a source.
- **Small world, high polish.**

## Repository layout

```
packages/
  sim/       @uptown/sim: deterministic, flow-based simulation engine (pure TS, no DOM)
  content/   @uptown/content: component specs, services, levels, events (every number cited)
  game/      the app: Vite + React + React Three Fiber (not started yet)
```

## Development

Requires Node 22+ and pnpm 10. Run every command from the repository root.

```bash
pnpm install
pnpm typecheck                             # strict TypeScript across packages
pnpm lint                                  # ESLint + Prettier check
pnpm format                                # apply Prettier
```

CI (`.github/workflows/ci.yml`) runs install, typecheck, lint and tests on
every push and pull request.

### Running tests

```bash
pnpm test                                  # all tests
pnpm --filter @uptown/sim test             # sim tests only
pnpm --filter @uptown/sim test:watch       # sim tests, re-run on change
pnpm --filter @uptown/sim test queue       # only test files matching "queue"
```

Tests are Vitest and check behavior (for example, that latency rises sharply
past 90% utilization), not just that the code runs.

### Running scenarios

A scenario is a JSON file with a topology, its clients and a duration. The
runner simulates it headless and prints one row per simulated second.

```bash
pnpm --filter @uptown/sim scenario packages/content/scenarios/single-server-ok.json
pnpm --filter @uptown/sim scenario packages/content/scenarios/single-server-melts.json
```

Scenario paths are relative to the repo root. (The runner resolves the path
against the directory you invoked pnpm from, so run it from the root.)

The columns:

| Column         | Meaning                                                     |
| -------------- | ----------------------------------------------------------- |
| `t s`          | simulated seconds elapsed                                   |
| `offered`      | load arriving from clients, req/s                           |
| `ok/s`         | requests that finished their whole path successfully, req/s |
| `err/s`        | requests that failed anywhere (dropped or timed out), req/s |
| `err%`         | share of finished requests that failed                      |
| `p50 ms`       | end-to-end median latency of successful requests            |
| `p99 ms`       | end-to-end 99th percentile latency of successful requests   |
| `$/month`      | running cost of all nodes per month                         |
| `util` (node)  | utilization ρ = arrival rate / capacity; can exceed 100%    |
| `queue` (node) | requests waiting (not in service) at the node               |

`err%` is `err/s ÷ (ok/s + err/s)`, so it is a share of the requests that
finishing at that moment (succeeded or failed), not of the offered load. While a
queue is filling, requests are still waiting and count in neither.

## Roadmap

- **M1. Headless sim core** _(current, nearly done)_
  - [x] Fixed timestep (10 ticks per simulated second), deterministic, seeded
        RNG (mulberry32)
  - [x] Topology: directed graph, validation, topological order
  - [x] Queueing server node: M/M/c with Sakasegawa, fluid-flow queue that
        builds up and drains, bounded queue drops, timeouts, p50/p99
  - [x] Goodput collapse when a saturated queue's wait passes the timeout
  - [x] Client traffic as a step() input: constant and piecewise rates,
        read/write/static mix
  - [x] Routing with request-type filters and even splits
  - [x] Snapshots with per-node metrics and system totals (end-to-end
        latency, error share, cost per hour and month)
  - [x] Scenario runner CLI and two example scenarios
  - [x] CI: install, typecheck, lint and tests on every push and PR
  - [ ] A multi-node example scenario that exercises routing and edge
        filters end to end (both examples are a single server today)
- **M2. Full component set in the sim with cited specs:** load balancer, cache,
  database, CDN, queue. Requirement checks (e.g. transactions).
- **M3. Data center view:** `packages/game` (Vite + React + R3F), sim in a Web
  Worker via Comlink, Zustand, place and wire components, engineer metrics
  panel.
- **M4. Town view:** cozy town, citizens whose activity drives traffic, citizen
  happiness, zoom between town and data center.
- **M5. Level 1 end to end (Noticeboard website)** with full polish:
  animations, juice, sound.
- **M6. Levels 2–5** (Bakery orders, Photo sharing, CouchCinema, Festival
  event), budget, shareable town links, deploy to GitHub Pages. **First public
  release.**
- **Later:** replication/consistency, retries and thundering herds, town bank,
  multiple towns, interview mode.

## License

[MIT](LICENSE)
