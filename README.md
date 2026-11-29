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
pnpm --filter @uptown/sim scenario packages/content/scenarios/load-balancer-three-servers.json
pnpm --filter @uptown/sim scenario packages/content/scenarios/database-cascade.json
pnpm --filter @uptown/sim scenario packages/content/scenarios/database-write-heavy.json
pnpm --filter @uptown/sim scenario packages/content/scenarios/missing-index.json
# several files run one after another, e.g. before and after a cache:
pnpm --filter @uptown/sim scenario packages/content/scenarios/database-cascade.json packages/content/scenarios/database-cascade-cache.json
pnpm --filter @uptown/sim scenario packages/content/scenarios/cdn-static-no-cdn.json packages/content/scenarios/cdn-static-with-cdn.json
pnpm --filter @uptown/sim scenario packages/content/scenarios/uploads-sync.json packages/content/scenarios/uploads-sync-rack-timeout.json packages/content/scenarios/uploads-queue.json
```

| Scenario                      | What it shows                                                                                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `single-server-ok`            | one server at 60%: latency near the service time, no errors                                                                                                                                       |
| `single-server-melts`         | traffic ramps past capacity: the queue fills and goodput collapses                                                                                                                                |
| `load-balancer-three-servers` | a load balancer spreads load evenly over three servers; one goes down, the other two overload, then it comes back                                                                                 |
| `database-cascade`            | three groups of 2 app servers saturate at ~70 req/s because each request waits on a database running heavy aggregate reports (~75% busy, ~50 ms)                                                  |
| `database-cascade-cache`      | the same with a cache in front of the database: 93% of reads hit, the database drops to ~7%, nothing fails                                                                                        |
| `database-cascade-cache-down` | the cached setup with the cache down at peak: every read goes to the database and the servers saturate until it returns                                                                           |
| `database-write-heavy`        | payday deposits (a transaction plus a ledger report each) fill one database; the app servers run out of threads, though the same load as lookups would fit                                        |
| `missing-index`               | the bakery's order history page scans a 550,000-row table without an index and melts the site at 35 req/s; adding the index at 120 s makes it calm                                                |
| `cdn-static-no-cdn`           | the noticeboard's morning rush: 25 images, scripts and stylesheets per page view, shipped by one app server, push it to ~119% and ~16% of requests fail                                           |
| `cdn-static-with-cdn`         | the same with CloudFront in front of the assets: 95% hit at the edge, the app stays ~70% busy, nothing fails, but the requests cost ~$650 a month                                                 |
| `uploads-sync`                | a burst of festival photo uploads resized while the upload waits: the app runs out of threads and browsing fails too, while the resizers stay busy on uploads whose citizens already got an error |
| `uploads-sync-rack-timeout`   | the same with rack-timeout dropping requests that waited past 30 s: the outage is no shorter to start but the site is back ~45 s sooner                                                           |
| `uploads-queue`               | the same burst through SQS: uploads answer in ~200 ms, the backlog peaks near 1,000 photos (oldest ~4½ min) and drains by ~480 s; nothing fails                                                   |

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
| `jobs/s`       | background jobs finished, per second (scenarios with jobs)  |
| `backlog`      | jobs held: queue backlogs plus work in progress             |
| `age s`        | age of the oldest message waiting in a queue, seconds       |
| `$/month`      | running cost of all nodes per month                         |
| `util` (node)  | utilization ρ = arrival rate / capacity; can exceed 100%    |
| `queue` (node) | requests waiting (not in service) at the node               |

A node that is down shows `down` in its columns.

`err%` is `err/s ÷ (ok/s + err/s)`, so it is a share of the requests that
finishing at that moment (succeeded or failed), not of the offered load. While a
queue is filling, requests are still waiting and count in neither.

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
- **M2. Full component set in the sim with cited specs:** database,
  CDN, queue (the load balancer landed in M1).
  - [x] Cache (Redis): outcome routing by hit rate, fail-open when down,
        before/after scenarios on the database cascade Requirement checks (e.g. transactions).
  - [x] Database query profiles (lookup, indexed range, report, unindexed
        scan, write transaction) apart from vCPU parallelism and the
        PgBouncer pool; an index setting; scenarios back at town scale and a
        missing-index scenario.
  - [x] CDN (CloudFront): edge hits for static requests, misses to the
        origin, billed per request; static files cost an app server
        capacity. Before/after scenarios on a static-heavy noticeboard.
  - [x] Message queue (SQS): async edges answer at the caller and hand the
        work on as jobs; the queue holds a backlog that consumers pull at
        their own pace, with backlog and oldest-message age as metrics.
        Festival photo-upload scenarios, synchronous and through a queue.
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
