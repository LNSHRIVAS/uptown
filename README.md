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

Requires Node 22+ and pnpm 10.

```bash
pnpm install
pnpm test                                  # all tests
pnpm typecheck                             # strict TypeScript across packages
pnpm lint                                  # ESLint + Prettier check
pnpm format                                # apply Prettier
pnpm --filter @uptown/sim test             # sim tests only
pnpm --filter @uptown/sim scenario <file>  # run a scenario headless
```

## Roadmap

- **M1. Headless sim core:** fixed timestep, seeded RNG, topology, M/M/c
  queueing, overload/backlog, snapshots, scenario runner CLI. _(current)_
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
