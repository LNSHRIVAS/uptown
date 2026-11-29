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
  game/      @uptown/game: the app (Vite + React + React Three Fiber); the sim runs in a Web Worker
```

## Development

Requires Node 22+ and pnpm 10. Run every command from the repository root.

```bash
pnpm install
pnpm typecheck                             # strict TypeScript across packages
pnpm lint                                  # ESLint + Prettier check
pnpm format                                # apply Prettier
```

CI (`.github/workflows/ci.yml`) runs install, typecheck, lint, tests and the
game's build on every push and pull request. `.github/workflows/pages.yml`
deploys the game's static build to GitHub Pages on every push to main.

### Running the game

```bash
pnpm --filter @uptown/game dev             # http://localhost:5173
pnpm --filter @uptown/game build           # static build in packages/game/dist
```

The page has a scenario picker (every file in `packages/content/scenarios`),
play, pause, step and speed (1×, 2×, 5×, 10×), a readout of the system
totals and per-node player actions. In dev the worker logs its tick time to
the console every 5 s.

### Benchmark

```bash
pnpm --filter @uptown/sim bench            # ms per tick, every scenario and a generated 40-node town
```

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
Run every command from the repository root (the runner resolves paths
against the directory you invoked pnpm from).

```bash
# one scenario
pnpm --filter @uptown/sim scenario packages/content/scenarios/single-server-ok.json
# several, one after another (a before and an after)
pnpm --filter @uptown/sim scenario packages/content/scenarios/database-cascade.json packages/content/scenarios/database-cascade-cache.json
# every example scenario
pnpm --filter @uptown/sim scenario packages/content/scenarios/*.json
```

The example scenarios, grouped as they are best compared (run each group
in one command, as listed):

| Scenarios (run together)                                                  | What they show                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `single-server-ok`                                                        | one server at 60%: latency near the service time, no errors                                                                                                                                                                                                          |
| `single-server-melts`                                                     | traffic ramps past capacity: the queue fills, goodput collapses and latency shows `—` (nothing succeeds)                                                                                                                                                             |
| `load-balancer-three-servers`                                             | a load balancer spreads load over three servers; one goes down, the other two overload, then it comes back                                                                                                                                                           |
| `database-cascade` `database-cascade-cache` `database-cascade-cache-down` | three groups of 2 app servers saturate at ~70 req/s because each request waits on a database running heavy reports; a Redis cache answers 93% of reads and nothing fails; with the cache down at peak every read goes to the database again and the servers saturate |
| `database-cascade-cache-export`                                           | the cached noticeboard with a 1 s app budget while a report export swamps the database: read misses and writes (~16%) time out at the app on their own path while the hits are answered and the app's mean wait stays ~155 ms                                        |
| `database-write-heavy`                                                    | payday deposits (a transaction plus a ledger report each) fill one database; the app servers run out of threads, though the same load as lookups would fit                                                                                                           |
| `missing-index`                                                           | the bakery's order history page scans a 550,000-row table without an index and melts the site at 35 req/s; adding the index at 120 s makes it calm                                                                                                                   |
| `cdn-static-no-cdn` `cdn-static-with-cdn`                                 | the noticeboard's morning rush: 25 static files per page view push one app server to ~119% and ~16% of requests fail; with CloudFront in front, 95% hit at the edge, the app stays ~70% busy and nothing fails, for ~$650 a month in request fees                    |
| `uploads-sync` `uploads-sync-rack-timeout` `uploads-queue`                | festival photo uploads resized while the upload waits take the whole site down while the resizers work on uploads nobody waits for; dropping stale requests brings it back ~45 s sooner; through SQS the uploads answer in ~200 ms and the backlog drains by ~480 s  |

For example:

```bash
pnpm --filter @uptown/sim scenario packages/content/scenarios/single-server-ok.json
pnpm --filter @uptown/sim scenario packages/content/scenarios/single-server-melts.json
pnpm --filter @uptown/sim scenario packages/content/scenarios/load-balancer-three-servers.json
pnpm --filter @uptown/sim scenario packages/content/scenarios/database-cascade.json packages/content/scenarios/database-cascade-cache.json packages/content/scenarios/database-cascade-cache-down.json
pnpm --filter @uptown/sim scenario packages/content/scenarios/database-cascade-cache-export.json
pnpm --filter @uptown/sim scenario packages/content/scenarios/database-write-heavy.json
pnpm --filter @uptown/sim scenario packages/content/scenarios/missing-index.json
pnpm --filter @uptown/sim scenario packages/content/scenarios/cdn-static-no-cdn.json packages/content/scenarios/cdn-static-with-cdn.json
pnpm --filter @uptown/sim scenario packages/content/scenarios/uploads-sync.json packages/content/scenarios/uploads-sync-rack-timeout.json packages/content/scenarios/uploads-queue.json
```

The columns:

| Column         | Meaning                                                                      |
| -------------- | ---------------------------------------------------------------------------- |
| `t s`          | simulated seconds elapsed                                                    |
| `offered`      | load arriving from clients, req/s                                            |
| `ok/s`         | requests that finished their whole path successfully, req/s                  |
| `err/s`        | requests that failed anywhere (dropped or timed out), req/s                  |
| `err%`         | share of finished requests that failed                                       |
| `p50 ms`       | end-to-end median latency of successful requests; `—` when none succeeded    |
| `p99 ms`       | end-to-end 99th percentile latency of successful requests; `—` when none did |
| `jobs/s`       | background jobs finished, per second (scenarios with jobs)                   |
| `backlog`      | jobs held: queue backlogs plus work in progress                              |
| `age s`        | age of the oldest message waiting in a queue, seconds                        |
| `$/month`      | running cost of all nodes per month                                          |
| `util` (node)  | utilization ρ = arrival rate / capacity; can exceed 100%                     |
| `queue` (node) | requests waiting (not in service) at the node                                |

A node that is down shows `down` in its columns. "None succeeded" means
fewer than 0.01 successful req/s (`minMeasuredRate` in
`packages/content/data/sim.json`): the flow model never reaches exactly 0.

`err%` is `err/s ÷ (ok/s + err/s)`, so it is a share of the requests
finishing at that moment (succeeded or failed), not of the offered load.
While a queue is filling, requests are still waiting and count in neither.

## Components

Every number below is a default in `packages/content/data/components/`,
each with its source. The simulation model behind them is explained in
[docs/model.md](docs/model.md).

| Component                       | Models                                                                                                                     | Key defaults                                                                                     |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| App server (`server`)           | a Rails app on a Heroku dyno: Puma threads, an nginx backlog, the router's timeout; static files cost it a little capacity | 200 ms a page, 6.3 ms a static file, 3 threads, 511 backlog, 30 s timeout, $0.034/h              |
| Load balancer (`load-balancer`) | an AWS Application Load Balancer: weighted round robin, health checks route around down targets                            | 0.4 ms, 60 s idle timeout, $0.0225/h                                                             |
| Cache (`cache`)                 | Redis via ElastiCache, cache-aside: the app reads the database itself on a miss; fails open (a down cache is all misses)   | 0.7 ms, 93% hit rate (81%–99%), 1 s client timeout, $0.016/h                                     |
| Database (`database`)           | PostgreSQL on RDS db.m5.large behind PgBouncer: 2 vCPUs, a 20-connection pool, queries costed by profile, an index setting | 1.02 ms a pk lookup, ~100 ms an unindexed scan, 98 waiting clients, 120 s wait timeout, $0.178/h |
| CDN (`cdn`)                     | Amazon CloudFront in front of static assets: edge hits, misses to the origin                                               | 1 ms at the edge, 95% static hit rate (58%–99%), $1 per million requests                         |
| Message queue (`queue`)         | an Amazon SQS standard queue: async hand-off, a durable backlog that consumers pull in batches of 10, 4-day retention      | 65 ms SendMessage, $1.20 per million messages (three API calls each)                             |

## Roadmap

- **M1. Headless sim core** _(done)_
  - [x] Fixed timestep (10 ticks per simulated second), deterministic, seeded
        RNG (mulberry32)
  - [x] Topology: directed graph, validation, topological order
  - [x] Queueing server node: M/M/c with Sakasegawa, fluid-flow queue that
        builds up and drains, bounded queue drops, timeouts, p50/p99
  - [x] Goodput collapse when a saturated queue's wait passes the timeout
  - [x] Client traffic as a step() input: constant and piecewise rates,
        read/write/static mix
  - [x] Routing with request-type filters and weighted splits (default even)
  - [x] Snapshots with per-node metrics and system totals (end-to-end
        latency, error share, cost per hour and month)
  - [x] Scenario runner CLI and two example scenarios
  - [x] CI: install, typecheck, lint and tests on every push and PR
  - [x] Synchronous calls: a slow downstream ties up its callers' threads
  - [x] Load balancer component, unhealthy (down) targets, and multi-node
        example scenarios: an outage behind a load balancer, and a database
        cascade
- **M2. Full component set in the sim with cited specs** _(done)_
  - [x] Cache (Redis): outcome routing by hit rate, cache-aside, fail-open
        when down; before/after scenarios on the database cascade
  - [x] Database (PostgreSQL behind PgBouncer): vCPU parallelism apart
        from the pool, service time by request mix, requirement checks
        (transactions, joins, consistency) on a service's write path
  - [x] Query profiles (lookup, indexed range, report, unindexed scan,
        write transaction) and an index setting; scenarios at town scale
        and a missing-index scenario
  - [x] CDN (CloudFront): edge hits for static requests, misses to the
        origin, billed per request; static files cost an app server
        capacity. Before/after scenarios on a static-heavy noticeboard
  - [x] Message queue (SQS): async edges answer at the caller and hand the
        work on as jobs; a backlog consumers pull at their own pace, with
        backlog and oldest-message age. Festival photo uploads,
        synchronous and through a queue
  - [x] Stale requests are still worked on (abandoned load), with
        rack-timeout's drop of stale requests as an upgrade
  - [x] Per-path timeouts: a slow cache miss times out even when fast hits
        keep the mean low (report-export scenario)
  - [x] Latency is "no data" (`null`, `—` in the CLI) when nothing
        succeeds
- **M3. Data center view:** _(in progress)_
  - [x] `packages/game` (Vite + React + R3F, Zustand), the sim in a Web
        Worker via Comlink: scenario picker, play/pause/step/speed, system
        totals, player actions (instances, down, index, rack-timeout) with an
        action log for replays; lint boundary keeping the page to sim types;
        tick-time benchmark; GitHub Pages deploy
  - [ ] Place and wire components, engineer metrics panel
- **M4. Town view:** _(in progress)_
  - [x] The bakery district, a first vertical slice and the default view:
        Kenney's CC0 streets and trees with code-built cottages, bakery,
        data center and citizens; citizens walk to the bakery at a sample
        of the offered traffic, crowd outside it by Little's law, wait
        under loading bubbles, leave with a heart, a check or a storm
        cloud; the data center glows with load and pulses red when
        overloaded; click it to zoom in (the roof lifts) to the data
        center view. Tilt-shift, a low-quality mode, reduced motion
  - [ ] More districts and services, citizen happiness
- **M5. Level 1 end to end (Rosa's bakery goes online):** _(in progress)_
  - [x] Rosa's request card (her needs in plain words, the budget), build
        from an empty room with the starter cards, open the shop
  - [x] A day in town: traffic from residents' routines (quiet morning,
        lunch rush, evening) on a compressed clock
  - [x] Messages generated from the run: grumbles, Rosa's chat, a ringing
        phone with a timer; rate limited and combined
  - [x] Win or lose on the lunch rush (goals and budget), a postmortem
        from the run (timeline, cause, what helped) and a lesson card
        with the real concept, saved to a lesson book
  - [ ] Full polish: animations, juice, sound
- **M6. Levels 2–5** (Bakery orders, Photo sharing, CouchCinema, Festival
  event), budget, shareable town links, deploy to GitHub Pages. **First public
  release.**
- **Later:** replication/consistency, retries and thundering herds, town bank,
  multiple towns, interview mode.

## License

[MIT](LICENSE)
