# Uptown

A cozy, cartoon-style 3D town builder that teaches real system design.
The citizens of the town need services (a noticeboard website, bakery orders,
photo sharing, a streaming service called CouchCinema, a town bank...).
The player builds the tech infrastructure in the town's data center to serve
them. Citizen behavior generates real traffic; a real simulation decides
whether the system holds up.

Tagline: **Keep your town up.**

## Product principles

1. **The simulation is the source of truth.** Everything the player sees is
   derived from simulation snapshots. Visuals never compute game logic.
2. **Real, not scripted.** Failures must emerge from the model (capacity,
   queueing, consistency rules), never from hard-coded "wrong answer" checks,
   except explicit requirement checks (e.g. "bank needs transactions").
3. **Directionally accurate.** Numbers must be realistic orders of magnitude
   and every default number must cite a source in the content files.
4. **Easy to play, deep to master.** A beginner understands the goal in 30
   seconds; the engineer view exposes real metrics.
5. **Small world, high polish.** Prefer fewer features that feel great.

## Architecture

pnpm monorepo, TypeScript everywhere, Vite for the app.

```
/packages
  /sim       Pure TypeScript simulation engine. Runs in a Web Worker in the app.
             NO imports from rendering, DOM, React, or Three.js. Ever.
  /game      The app: React + React Three Fiber (town view, data center view),
             Zustand state, Comlink to talk to the sim worker. (Not started yet.)
  /content   JSON data: component specs, services, levels, events.
             Every numeric default has a "source" field.
```

### Simulation model (packages/sim)

- **Fixed timestep**: default 10 ticks per simulated second, independent of
  frame rate. Same inputs + same seed => identical outputs (deterministic).
- **Seeded RNG** only. Never use Math.random() in the sim.
- **Flow-based, not per-request**: components receive request *rates*
  (req/s), not individual request objects. Per-request sampling is allowed
  only for specific phenomena and must be documented.
- **Topology** is a directed graph: nodes are component instances, edges
  carry traffic (optionally filtered by request type: read/write/static).
- **Each tick**, for every node in topological order:
  - arrival rate λ = sum of inbound rates
  - servers c = instances × concurrencyPerInstance (e.g. Puma threads);
    capacity = c × 1000 / S (throughput is derived from S, never stored)
  - utilization ρ = λ / capacity
  - one continuous queue model on both sides of ρ = 1 (pointwise stationary
    fluid flow approximation): the node carries N, requests waiting or in
    service, between ticks. N maps to an effective utilization ρe whose
    steady-state M/M/c occupancy is N, using Sakasegawa
    `Lq ≈ ρ^√(2(c+1)) / (1 − ρ)` (i.e. `Wq ≈ S × ρ^(√(2(c+1)) − 1) / (c × (1 − ρ))`).
    Each tick solves N' = N + (λ − capacity × ρe(N')) × dt (backward Euler).
    Below saturation N settles at the steady state (queue = λ·Wq); at or
    above it the queue keeps filling. It never jumps.
  - bounded queue: the waiting queue never exceeds queueCapacity; arrivals
    that would overflow it are dropped as errors
  - timeouts: of the requests leaving the queue, the share whose wait passes
    the timeout counts as errors, P(fifo + Exp(random) > T). In the steady
    state this is e^(−T/Wq), an approximation of the exact M/M/c tail
    C(c, ρ) × e^(−(cμ − λ)T) (C = Erlang C). It is conservative (overstates
    timeouts) when T is short next to Wq, and matches the exact tail at heavy
    load (C → 1), where timeouts matter. When T ≫ Wq at lighter load it
    understates them, but both are then negligible
  - forward served rate downstream
- **Latency percentiles**: service time S is taken as fixed. The wait splits
  into a random part (Sakasegawa Wq at min(ρ, ρe), exponential) and a FIFO
  backlog part (the rest, nearly deterministic, e.g. while draining), so
  pX = S + fifo + random × ln(1 / (1 − q)). In the steady state that is
  p50 = S + Wq·ln2, p99 = S + Wq·ln100; an idle node reports p99 = S;
  draining gives p50 ≈ p99 ≈ S + backlog/capacity plus the small tail.
  Successful requests never wait past the timeout, so the wait is capped at
  it. The random part is also capped by the queue's headroom,
  (queueCapacity − Lq) / outflow: a nearly full queue cannot fluctuate
  much, so a saturated node's wait is FIFO, ≈ Lq / capacity. Once that
  passes the timeout, goodput collapses to ~0 while the servers stay busy.
  Document any change to this.
- **Queue state**: each node's N (by request type) is carried in
  `Sim.queues` between ticks as plain immutable data, so overload builds up
  over time and drains afterwards.
- **Snapshot** per tick: per-node {arrivalRate, servedRate, errorRate,
  utilization, queueDepth, p50, p99, cost}, plus system totals {offered,
  throughput, errorRate, errorFraction, p50, p99, cost per hour and month}.
- **End-to-end latency (simplification)**: a path's p50/p99 is the sum of
  its nodes' p50s/p99s. Summing percentiles overstates the true end-to-end
  percentile (tails rarely line up), so it is conservative. Across several
  paths, p50 is traffic-weighted over the paths that complete requests and
  p99 is the worst such path's.
- **Traffic** is an input to step(), not part of the topology: each tick
  takes the load offered per entry node. Clients (constant or piecewise-
  linear rate, read/write/static mix in percent) produce it via
  clientTraffic(clients, t).

## Hard rules

- `packages/sim` must never import rendering/DOM/UI code.
- Every sim feature or change ships with Vitest tests that check *behavior*
  (e.g. "latency rises sharply past 90% utilization"), not just "it runs".
- Every default number lives in `packages/content` with a `source` field
  (URL or short citation). No magic numbers in engine code.
- No `Math.random()` in the sim. Use the seeded RNG.
- Keep commits small and focused; one concern per commit.
- Prefer plain data + pure functions over classes with hidden state.
- Ask before adding a new dependency.

## Commands

- `pnpm install`
- `pnpm test` — run all tests
- `pnpm --filter @uptown/sim test` — sim tests only
- `pnpm --filter @uptown/sim scenario <file>` — run a scenario headless and print metrics

## Current milestone

Milestone 1: headless simulation core (no graphics). See README roadmap.
