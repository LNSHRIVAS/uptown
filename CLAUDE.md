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
  - capacity = instances × per-instance throughput μ
  - utilization ρ = λ / capacity
  - if ρ < 1: queueing wait via Sakasegawa M/M/c approximation
    `Wq ≈ S × ρ^(√(2(c+1)) − 1) / (c × (1 − ρ))`, response time W = S + Wq
  - if ρ ≥ 1: backlog grows by (λ − capacity) × dt; wait = backlog / capacity;
    bounded queue => excess is dropped as errors; requests whose wait exceeds
    the timeout count as errors
  - forward served rate downstream
- **Latency percentiles**: service time S is taken as fixed and only the
  queueing delay as exponential with mean Wq, so
  pX = S + Wq × ln(1 / (1 − q)): p50 = S + Wq·ln2, p99 = S + Wq·ln100.
  An idle node reports p99 ≈ S. Successful requests never wait past the
  timeout, so the queueing part is capped at it. Document any change to this.
- **Queue state**: each node's backlog (requests waiting, by request type) is
  carried in `Sim.queues` between ticks as plain immutable data, so overload
  builds up over time and drains afterwards.
- **Snapshot** per tick: per-node {arrivalRate, servedRate, errorRate,
  utilization, queueDepth, p50, p99, cost}, plus system totals.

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
