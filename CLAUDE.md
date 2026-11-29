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
             Zustand state, Comlink to talk to the sim worker.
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
- **Routing**: each request type a node serves is split across the edges
  that accept it in proportion to their `weight` (default 1, so an even
  split). For a load balancer this is weighted round robin as a rate split;
  in the flow model round robin and random pick give the same mean rates.
  A type no edge accepts completes at the node.
- **Outcome routing**: before the type split, a node can split its served
  traffic by outcome. A node with a hit rate h (`NodeInstance.hitRate`,
  else its component's `hitRate`, default 0) answers that share of the
  requests it serves of its cached types itself (`ComponentSpec.cachedTypes`,
  default reads; the CDN's are static requests): they complete there
  (`completedRate`). The misses (1 − h) and every other type are routed on
  as above. Hits call nothing, so the call shares and D count only the rest:
  a cache's D is (miss share) × R of what is behind it, and its callers see
  R_cache ≈ S_cache + that. The hit rate is a plain input for now (a
  sourced default and range in the cache's content); later it will follow
  from the working set and TTL. The same split applies to abandoned load.
- **Cache-aside**: a node whose spec has `aside` (the cache) does only its
  own lookup. What it forwards (misses, writes) is really its caller's own
  call to the database, so it holds none of the cache's slots and is not
  subject to the cache's timeout: the cache's D and inCall are 0 and its
  utilization is its lookups alone. The wait is charged to the caller: the
  cache's R adds the forwards' wait, Σ_sync f_e × R_to(e) (uncapped), so
  the app's D still includes miss share × R_db, its thread is held for it
  and its own timeout applies. The topology stays app → cache → db so the
  town can draw it. Without `aside` a node is a sync caller itself
  (read-through).
- **Player actions** on a running sim, each from the next tick, carrying
  the queue state over: `setNodeDown`, `setNodeIndexed`,
  `setNodeInstances(sim, id, n)` (a whole number ≥ 0; 0 is down),
  `setNodeDropStale(sim, id, on)` (copies that node's spec) and
  `setNodeHitRate(sim, id, h)` (0–1, the node's `hitRate`).
  `startScenario` / `advanceScenario` step a scenario one tick at a time
  with its events (`runScenario` uses them); past `durationSeconds` the
  clients hold their rate at the end.
- **Unhealthy nodes**: a node is down when flagged `down` or run with 0
  instances (`setNodeDown(sim, id, down)` changes it during a run, scenario
  `events` too). A down node serves nothing: requests reaching it fail at
  once (a sync call to it returns at once, R = 0) and what it held when it
  went down is lost as errors. Simplification: requests it had already
  handed downstream (its inCall) finish there and count as throughput,
  because the flow cannot tell whose they are; in reality its clients lose
  them too. A flagged node still bills its instances.
  Exception: a node whose spec has `failOpen` (the cache) is *bypassed*
  when down, as a cache-aside client treats a cache that does not answer
  as a miss. It does no work, holds no queue and fails nothing: what
  reaches it (and what it held) goes on along its edges with no hits,
  and R = D, so its callers wait on the database instead. Simplification:
  really the caller makes that fallback call itself; here the flow passes
  through the down node, and detection is instant (a real client waits
  out a connect timeout first). Types none of its edges accept fail there.
  A node whose spec has `healthChecks` (the load balancer) routes only to
  targets that are up, re-splitting the weights over them, and fails the
  requests of a type with no healthy target left (a 503). Simplification:
  detection is instant; real health checks take a few intervals.
- **Each tick**, for every node in topological order:
  - arrival rate λ = sum of inbound rates
  - servers c = instances × concurrencyPerInstance (e.g. Puma threads, or
    a database's connection pool);
    capacity = c × 1000 / S (throughput is derived from S, never stored)
  - S follows the request mix (see "Service time by request type")
  - utilization ρ = λ / capacity
  - one continuous queue model on both sides of ρ = 1 (pointwise stationary
    fluid flow approximation): the node carries N, requests waiting or in
    its own service (not those in a sync call), between ticks. N maps to an effective utilization ρe whose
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
  - hand on downstream, in the same tick, the rate that finished its own
    work (sync callers too; see two-phase callers)
- **Latency percentiles**: service time S is taken as fixed. The wait splits
  into a random part (Sakasegawa Wq at min(ρ, ρe), exponential) and a FIFO
  backlog part (the rest, nearly deterministic, e.g. while draining), so
  pX = S + fifo + random × ln(1 / (1 − q)). In the steady state that is
  p50 = S + Wq·ln2, p99 = S + Wq·ln100; an idle queue gives p99 = S;
  draining gives p50 ≈ p99 ≈ S + backlog/capacity plus the small tail.
  Successful requests never wait past the timeout, so the wait is capped at
  it. The random part is also capped by the queue's headroom,
  (queueCapacity − Lq) / outflow: a nearly full queue cannot fluctuate
  much, so a saturated node's wait is FIFO, ≈ Lq / capacity. Once that
  passes the timeout, goodput collapses to ~0 while the servers stay busy.
  Document any change to this.
- **Latency when nothing succeeds**: a percentile describes requests that
  succeeded. A node that served (in time) less than `minMeasuredRate`
  (0.01 req/s, content/data/sim.json) this tick reports p50/p99 as null,
  "no data": down, idle, or with every request timing out. So does the
  system when its throughput is below it, and the CLI shows "—". The flow
  never reaches exactly 0 (a collapsed queue still lets
  e^(−(T − fifo)/Wq) through in time, a draining queue leaks for
  minutes), so the threshold stands for "no request anyone would see".
  The system p99 is the worst path completing at least that rate, so such
  a trickle does not set the tail either. Internally the engine keeps the
  queue model's numbers for path sums; only the snapshot says null.
- **Synchronous calls**: an edge has a mode, "sync" (default) or "async".
  A sync call holds the caller's thread until the downstream answers, so
  a slow downstream ties up upstream capacity and failures cascade:
  - call shares: of the requests at node i (by type mix), the share calling
    edge e is f_e = Σ_t mix_t × [e carries t] × w_e / W_t, with W_t the
    total weight of the edges accepting type t (the same split routing uses)
  - downstream time D_i = Σ_k p_k × min(T_i, d_k) over the paths k its
    requests take below it (see per-path timeouts), each capped at the
    caller's timeout because the caller then gives up and frees the thread
  - effective service time S_eff = S + D is how long a thread is held. It
    drives capacity (c × 1000 / S_eff), ρ and Sakasegawa: a waiting request
    needs a whole thread for S + D, so the wait is the M/M/c one with c
    threads and service time S_eff
  - **two-phase callers**: a request is handed downstream as soon as its own
    work is done (its queue wait + S), so during the call it waits in the
    downstream's queue and is counted there, never at the caller. The
    caller's thread stays held while the call is in flight:
    inCall = Σ_sync forwardRate_e × R_e = outflow × D / 1000 (Little's law,
    with R from the previous tick), at most c, and capped by the timeout
    through D ≤ T. The node's own N counts only requests waiting or in own
    work, N(ρe) = Lq(ρe) + c·ρe·S/S_eff: of the c·ρe busy threads the share
    S/S_eff does own work and the rest are inCall. So own work runs on the
    free threads c_avail = c − inCall with service time S, and at steady
    state λ = c × 1000 / (S + D) as before. Utilization stays thread
    occupancy, (own work + inCall) / c. inCall is thread occupancy, not a
    copy of the request. When D changes, N carries over and maps to a new
    ρe; own work keeps draining at its rate. Every request leaving own work
    holds its thread for D, including one that timed out in the queue:
    the node still works on it and makes its calls (see stale requests)
  - the response a caller sees from node j is
    R_j = (1 − dropShare_j) × (S_eff,j + min(Wq_j, T_j)): dropped calls are
    rejected at once (fail fast), the rest hold the caller for S_eff plus
    the mean wait, which j's timeout caps
  - timeout: a request at i fails when its wait plus its path's downstream
    time passes T (per-path timeouts, below). S itself stays outside the
    timeout, as for a node that calls nothing; successful requests take at
    most T + S
  - **per-path timeouts**: a node publishes, per request type, the paths a
    sync call to it takes (`Sim.responsePaths`: {share, ms, outcome}, with
    outcome answered, forwarded or refused): a cache's read hit, its miss
    through the database, a dropped call at 0 ms. Each type's shares sum
    to 1 and their mix-weighted mean is R. A caller's paths are its own
    ways out (answered here or async at 0 ms, or a sync edge's share
    f_e,t × each of the target's paths for t), and the queue's timeout
    share is Σ_k p_k × P(wait > T − d_k), so a path slower than T always
    fails while fast ones keep the mean low. The outcome follows the path:
    of a type's requests, those on edge e time out at
    τ_e,t = Σ_k p_k|e,t × P(wait > T − d_k), and the node sends its
    in-time and its timed-out requests along its edges re-weighted by
    1 − τ and τ. It also tells each target, per type, what share of each
    flow was bound for one of the target's *answered* paths, and the
    target (a cache) routes its live and abandoned arrivals by that share
    instead of its own hit rate: the hits are what made it in time, the
    abandoned load is mostly misses. A node publishes at most
    `maxResponsePaths` (16, content/data/sim.json) per type, merging the
    closest of one outcome (share-weighted, so R is kept). Simplifications:
    a path's time is its mean (no spread within a path); the hint covers
    answered versus forwarded at the next hop only, not which of several
    forwarding edges, and applies to this tick's arrivals and backlog
    alike
  - **one-tick lag**: nodes are served in topological order, callers before
    their downstreams, so D uses each downstream's R (and paths) from the
    *previous* tick (`Sim.responseMs`, seeded with each node's own S). The loop is
    negative feedback (a slower downstream makes the caller serve less,
    which unloads the downstream) and the carried N damps it; tests check
    that a busy chain settles to a steady state with D = R downstream
  - errors: `NodeMetrics.errorRate` is what failed *at* a node;
    `downstreamErrorRate` is the node's sync calls that failed further
    down, from this tick (reporting only, no lag):
    fail_j = own_j + (1 − own_j) × Σ_sync f_e × fail_to(e). System totals
    count each failure once, where it happened, so requests are conserved:
    offered = throughput + errors + change in ΣN (inCall is not in ΣN)
  - stale requests and abandoned calls: with D fixed, a request whose wait
    passes T − D fails, P(wait > T − D): its client counts it as an error,
    once, at this node. But the node still works on it, whether it waited
    past T itself or failed mid-call (T − D < wait ≤ T), because it does
    not know its client gave up: Heroku's router answers H12 after 30 s
    and "your application will continue to work on the request" (Heroku
    Dev Center, Request Timeout). So it takes S and its thread for S_eff,
    the time the capacity already charges it, and its calls go on along
    the node's edges as *abandoned* load, a separate class in
    the flow (`Sim.abandoned`, by type, beside the live `Sim.queues`). It
    takes capacity and queue space like any request and moves on through
    further edges when served, but it never counts as throughput and its
    drops or timeouts are not counted again. Each node reports the
    abandoned work its servers did as `wastedRate`. With
    `dropStaleRequests` (rack-timeout's wait_timeout, off by default: a
    player upgrade) a node drops a request that waited past T before
    working on it. The flow models that as a queue bounded in time: it
    holds at most what can start within T, c × T / S_eff (at least one
    slot), and what does not fit is turned away at no cost, as a drop
    (the same rates as dropping it at the head when found stale; the
    client is told at once here, though really it waited T). Stale
    requests then never reach the downstreams, and the backlog left after
    an overload is at most T deep, so it recovers sooner. Conservation counts
    live requests only: offered = throughput + errors + change in live ΣN
  - async edges do not hold the thread, add nothing to D and their failures
    are not the caller's (see "Async edges and jobs")
  - simplifications: D is the downstream's *mean* response, taken as
    fixed (no spread), so a caller whose D crosses its timeout flips from
    passing to failing sharply; dropped calls fail fast, whereas a full Linux listen
    backlog silently drops SYNs and the client retries for seconds
- **Async edges and jobs**: a live request routed along an async edge is
  *answered* at the caller: it counts as throughput there (`completedRate`,
  `enqueuedRate`) and its end-to-end latency ends with the caller's own
  part, so an async downstream never adds to the caller's latency. Its
  work goes on downstream as a *job*, a third class in the flow beside
  live and abandoned (`Sim.jobs`, by type). Jobs take capacity and queue
  space like any request and move on along every edge; they count in a
  node's servedRate, errorRate and completedRate (with the job parts in
  `jobErrorRate`, `jobCompletedRate`), but never in the system's
  throughput or errorRate. `SystemTotals.jobs` has their own books
  {enqueuedRate, completedRate, errorRate, inSystem, oldestMessageAgeMs},
  conserved apart: enqueued = completed + job errors + change in jobs
  held. Jobs carry no end-to-end latency (no user waits on them); a
  broker's oldest-message age says how far behind they are.
  Simplification: a failed job is not retried (SQS would make it visible
  again after the visibility timeout, and a dead-letter queue after
  maxReceiveCount).
- **Message queue** (`components/queue.json`, Amazon SQS standard queue;
  `broker.ts`): a node whose spec has `broker` accepts what reaches it at
  once (S = SendMessage, ~65 ms, which a sync caller waits for and an
  async one does not; its capacity is a stand-in for "unlimited") and
  holds it as a backlog, its jobs. A live request that reaches it (a sync
  edge) is answered there; abandoned ones are enqueued as jobs too, since
  the message was sent. Its consumers *pull*: each tick the broker
  delivers to each consumer (the node behind each edge, in proportion to
  their pulls) the rate that brings what the consumer holds to servers ×
  `deliveryBatch` (SQS receives up to 10 per call), from the consumer's
  state at the start of the tick (`pullRate`: with the consumer's
  backward-Euler step that lands it exactly on the target). So a consumer
  runs near full utilization (≈ 97% for 3 threads holding 10 each; the
  flow model's M/M/c stands in for the received-but-not-started messages)
  while the backlog waits at the broker, and a slow consumer grows the
  backlog instead of slowing or failing the producers. A consumer's
  waiting room is servers × deliveryBatch (it can hold no more), so its
  queue wait is nearly FIFO and never fluctuates past that. The broker's
  backlog is FIFO: `Sim.messageArrivals` keeps when its messages arrived
  (one bucket per simulated second, spread evenly), so the age of the
  oldest message (`oldestMessageAgeMs`, SQS's ApproximateAgeOfOldestMessage)
  is exact to the flow, and messages older than the retention period
  (timeoutMs, 4 days) expire from the head as job errors. A down consumer
  pulls nothing (the messages wait); a down broker refuses new messages
  but keeps its backlog (SQS is durable) and delivers nothing. Its
  consumers' failures are not its callers' (decoupled). Simplifications:
  one FIFO over all types, delivered in the backlog's mix; the pull does
  not count traffic reaching a consumer from elsewhere in the same tick;
  consumers should sit directly behind the broker (a load balancer in
  between would take everything and push it on).
- **CDN** (`components/cdn.json`, Amazon CloudFront in front of the static
  assets): a sync caller (a reverse proxy) with a hit rate for static
  requests (`cachedTypes`: static), 95% by default (58%–99%), that answers
  a hit in ~1 ms at the edge and forwards misses and every other type to
  its origin, holding the connection for them. Its D is (miss share) ×
  R_origin. Like the load balancer, its capacity is a stand-in for
  "unlimited". Static requests that reach an app server cost it capacity:
  the server ships a file in ~6.3 ms (`serviceTimeByType`, Rails'
  ActionDispatch::Static), against 200 ms for a page.
- **Sizes** (`ComponentDefaults.sizes`): a component may come in small,
  medium and large, each a bigger instance with its own servers per
  instance (`concurrencyPerInstance`), price and, if it says so, waiting
  room (`queueCapacity`), with a source per size; small is the
  component's defaults. The app server comes as Heroku Standard-1X,
  Standard-2X and Performance-L (1, 2 and 8 Puma processes of 3 threads,
  Heroku's recommended configuration), the database as RDS db.m5.large,
  xlarge and 2xlarge (2, 4, 8 vCPUs). A scenario node picks one with
  `"size": "medium"` (`Scenario.sizes`), and
  `componentSpecFromContent(defaults, size)` builds its spec. Managed
  services that scale themselves (the load balancer, CDN, queue) and the
  cache (a bigger node buys memory, which matters only once the hit rate
  follows the working set) have one size. Simplification: S stays the
  same on every size (a faster CPU is not modeled).
- **Usage cost**: a component may bill per request
  (`costPerMillionRequests`, the CDN's request fee, the queue's three API
  calls per message) on top of its instance hours: cost/h = instances ×
  costPerInstanceHour + λ × 3600 × price / 10^6, on the requests it
  accepts. Data transfer (per GB) is not modeled.
- **Queue state**: each node's N (by request type: requests waiting or in
  its own work, not those in a sync call) is carried in `Sim.queues` between
  ticks as plain immutable data, so overload builds up over time and drains
  afterwards.
- **Snapshot** per tick: per-node {down, arrivalRate, servedRate,
  completedRate, errorRate, jobErrorRate, jobCompletedRate, enqueuedRate,
  downstreamErrorRate, wastedRate, utilization, queueDepth (a broker's
  backlog), oldestMessageAgeMs, p50, p99 (null: no data), cost,
  downstreamMs (D), effectiveServiceMs (S_eff), responseMs (R), inCall
  (threads or connections held waiting on sync calls)}, plus system totals {offered,
  throughput, errorRate, errorFraction, p50, p99 (null: no data), cost per
  hour and month,
  jobs}, and per edge (topology order) what it carried this tick,
  {liveRate, jobRate, abandonedRate}, the same rates its target receives
  (reporting only: the data center view draws traffic from it).
- **End-to-end latency (simplification)**: a path's p50/p99 is the sum of
  its nodes' own p50s/p99s. A node's reported p50/p99 include the D it
  spends in sync calls; the path counts each node's own part (p − D) so
  that time is counted once, at the downstream that spends it. Summing
  percentiles overstates the true end-to-end percentile (tails rarely line
  up), so it is conservative. Across several
  paths, p50 is traffic-weighted over the paths that complete requests and
  p99 is the worst such path's (of those completing at least
  minMeasuredRate).
- **Query profiles** (`content/data/query-profiles.json`): what a request
  costs a data store is the queries it runs, not only its type. A profile
  (`pk-lookup`, `indexed-range`, `aggregate-report`, `unindexed-scan`,
  `write-transaction`) is the time one query holds one of the store's
  parallel servers (a vCPU), sourced from pgbench and the Postgres docs'
  EXPLAIN ANALYZE timings: a fixed per-query overhead (pk-lookup's ~1 ms)
  plus execution time per row scanned. A request type runs queries per
  request by profile (`QueryMix`; counts may be fractions, 0.2 = one
  request in five), so S_t = Σ_p count_p × S_p. The component sets a
  default (`ComponentSpec.queries`; the database: a read is one
  pk-lookup, a write one write-transaction) and a node replaces it per
  type (`NodeInstance.queries`: what the service using the store asks of
  it). A type with none takes `serviceTimeMs`. Simplifications: the
  mapping is per node, because the flow only carries read/write/static,
  so two services with different queries on one store would need request
  classes of their own; a profile's cost is fixed, not a function of
  table size; a request's queries hold one server back to back.
- **Index setting**: a profile may name the profile it becomes with its
  index (`indexedAs`: an unindexed-scan becomes an indexed-range).
  `NodeInstance.indexed` (`setNodeIndexed(sim, id, on)`, scenario events
  `{"atSeconds", "node", "indexed"}`) runs every such query as its indexed
  version from the next tick; the carried backlog then drains at the new
  rate. This is the player's "add an index" later.
- **Service time by request type**: a node's S is the mean over the
  requests at it this tick, by type: S_mix = Σ_t n_t × S_t / Σ_t n_t,
  with S_t from its queries (`serviceTimeFor`), else the component's time
  for that type (`serviceTimeByType`, e.g. an app server's static file),
  else serviceTimeMs, and n_t its carried N plus
  this tick's arrivals, live and abandoned alike (`mixServiceTimeMs`).
  S_mix is used wherever S is: capacity c × 1000 / (S_mix + D), ρ,
  Sakasegawa, the N ↔ ρe mapping and the latency percentiles. Because n
  counts what is at the node, a backlog of writes keeps S high until it
  drains, and a shift towards writes lowers capacity at the same total
  rate. Simplifications: all types share one FIFO queue and see the same
  wait (a read waits behind writes, as for a shared pool); the mixed
  service time is treated as exponential with mean S_mix, whereas a mix
  of two service times is more variable (SCV > 1), so real waits run
  somewhat longer (Allen–Cunneen would scale Wq by (1 + SCV) / 2); the
  percentiles use S_mix for every request, so a node reports one
  latency, not one per type.
- **Database** (`components/database.json`, PostgreSQL primary behind
  PgBouncer on an RDS db.m5.large): per-query time is kept apart from
  parallelism and admission. Its servers are its 2 vCPUs
  (`concurrencyPerInstance`): at most that many queries make progress at
  once, however many threads its callers have. PgBouncer's pool
  (`poolSize`, `default_pool_size` 20) is an admission limit:
  c = instances × min(parallelism, pool) (`serversOf`), so a pool below
  the vCPUs leaves them idle and a bigger one adds nothing. The rest wait,
  up to `max_client_conn` (100) − 2 running = 98, inside Postgres for a
  vCPU or in PgBouncer for a connection; the flow model gives both the
  same FIFO wait, so the pool only caps c. Beyond that a client is
  refused at once; `query_wait_timeout` (120 s) bounds the wait.
  Calibration: S_p = 2 × 1000 / the pgbench rate, so a pk-lookup takes
  ~1.02 ms at idle and the derived capacity is the measured 1,969
  lookups/s (1,249 TPC-B transactions/s at 1.6 ms). Heavy profiles make
  it the bottleneck at town scale (tens of req/s): an unindexed scan of
  550,000 rows is ~100 ms. It works as a cache-aside downstream: on a miss
  the app's thread is held and the database does the work. At town scale
  its clients are the app servers' few threads, so it slows down long
  before it refuses anyone, and the failures show where the threads run
  out. Simplifications: I/O concurrency is not modeled apart from the
  vCPUs (the profiles assume cached data), nor is the contention overhead
  of a pool much larger than the cores.
- **Requirement checks** (`requirements.ts`): the one kind of rule-based
  check allowed (principle 2). A data store states `supportsTransactions`,
  `supportsJoins` and `consistency` ("strong" | "eventual") in its
  content; a component without them stores no data. `writePathStores`
  follows the edges that carry writes from a service's entry node to the
  nodes where writes end (a cache-aside cache forwards writes, so the
  database behind it is the store); `checkRequirements` reports each
  requirement (`needsTransactions`, `needsJoins`, `needsStrongConsistency`)
  a store there does not meet, with a reason for the player. Structural
  only: load and health play no part.
- **Traffic** is an input to step(), not part of the topology: each tick
  takes the load offered per entry node. Clients (constant or piecewise-
  linear rate, read/write/static mix in percent) produce it via
  clientTraffic(clients, t).
- **The town's day** (`schedule.ts`, `content/data/town.json`): in a
  level, traffic comes from the residents' routines, not a hand-drawn
  curve. A routine (quiet morning, daytime, lunch rush, evening) spreads
  its visits over a window on the town clock as a triangle of area 1
  peaking at its `peak`; a service's `day` (services.json) says what
  share of the residents visit during each routine and how many requests
  a visit sends, so rate(m) = Σ residents × share × requestsPerVisit ×
  density(m), the real req/s at that hour (the bakery peaks at ~34 req/s
  at 12:30). A sum of triangles is piecewise linear, so `townRateCurve`
  is an exact piecewise RateCurve (shifted by an offset to carry on
  mid-day). Only the clock is compressed (`townMinutesPerSecond`, 2: a
  07:00–21:00 day in 7 simulated minutes); queues, waits and timeouts run
  in real simulated seconds, so a 2.5-hour rush is 75 s of queueing.
  Simplification: the town's day is the same every day (no seeded
  variation yet).
- **Build content** (`packages/content/data`): `cards.json` is the build
  drawer, a card per component in plain words (name, real product, one
  strength, one weakness, best for) under tabs by job (Run the app, Store
  data, Make it faster, Spread the load, Do it later); its numbers come
  from the component. `services.json` is what each town service needs
  (`needsTransactions`... with a reason) and the traffic its townsfolk
  send (scenario clients without a target), what its writes keep
  (`records`, "the orders") and its `day` (above). A card that passes
  writes on (the cache) says `aloneHint` ("Can't store {records} on its
  own") instead of a bare ✗. `unlocks.json` lists the
  cards each level offers (sandbox: all six; starter: server, database,
  cache). `levels.json` is a level: the citizen and their request in
  plain words, needs tied to a service requirement or a p99 goal, the
  budget, what winning takes and the message thresholds and lines, each
  with a reason (level design, not model numbers). `lessons.json` is the
  lesson cards: a real concept's name, plain words and a source.
- **Scenarios** (`packages/content/scenarios/*.json`): nodes name a
  component from `packages/content`; a node may override its component's
  numbers (`"overrides": {"serviceTimeMs": {"value": 50, "reason": "..."}}`;
  also `poolSize`)
  until a real component exists, and every override needs a `source` or
  `reason`. A node may pick a `size`; a scenario may name the `service`
  it serves (services.json), whose requirements build mode checks. A
  node may set its own `hitRate` the same way
  (`{"value": 0.9, "reason": "..."}`), its `queries`
  (`{"read": {"counts": {"pk-lookup": 0.6, "unindexed-scan": 0.8},
  "reason": "..."}}`), `indexed` and `dropStaleRequests`, and a
  `position` for the data center view (`{"x": 2, "y": 1}`, grid cells,
  which the sim ignores). Edges take `filter`, `mode` and
  `weight`; `events` mark nodes down or up, or add or drop their indexes,
  at a time. The CLI adds job columns (jobs/s, backlog, age s) when a
  scenario has an async edge or a broker.

## Game (packages/game)

- **The sim runs in a Web Worker** (`src/sim-worker/`). `controller.ts` is
  its run loop with the clock, timer and output injected (tested on a fake
  clock); `sim.worker.ts` wires it to `performance.now`, `setTimeout` and
  Comlink. It advances `ticksPerSecond` × speed (1, 2, 5, 10) ticks per
  wall second with a wall-clock accumulator, catching up at most
  `MAX_CATCH_UP_SECONDS` per wake and otherwise running slower than real
  time. At a scenario's `durationSeconds` it pauses as finished; Restart,
  or Keep running (`advanceScenario` holds the clients at their rate at
  the end). With scripted events off (the player plays) it never stops:
  keep running is on from the start, and the clock shows no end.
- **Frames**: after each change the worker posts a `WorkerFrame` (latest
  snapshot, tick, simulated time, play state, node settings, tick timing,
  and `history`: the last 60 simulated seconds of each node's utilization,
  p99 and error rate, one mean per second, `sim-worker/history.ts`).
  Every frame carries its tick and time, so the renderer can interpolate
  between the last two. In dev the worker logs its tick time every 5 s.
- **Player actions** (`PlayerAction`: instances, down, indexed,
  dropStaleRequests, hitRate) map one to one to engine setters. They are applied
  between ticks (the worker handles a message only between wakes) and
  logged with the ticks completed (`LoggedAction.atTick`); `replay()`
  gives the same snapshots, for replays and share links later.
- **The main thread only renders.** `src/worker-api.ts` is its door to the
  worker: the API and message types and `connectSimWorker()`. ESLint
  enforces it: outside `sim-worker/`, `@uptown/sim` allows type imports
  only, and `@uptown/content` and `sim-worker/` are off limits; nothing in
  the game imports the engine's files (`@uptown/sim/*`, `sim/src`). The
  Zustand store holds frames as received and computes nothing from them.
- Latency may be `null` (no data): the UI shows `—`.
- **Data center view** (`src/scene/`): an orthographic isometric camera
  (pan and zoom, no rotation) over the loaded scenario, fitted to its
  room (nodes, floor and walls) in the part of the window the floating
  UI leaves free (`insetsFrom` charges each panel, the HUD and buttons to
  the edge it sits against; `fitView` takes the insets), eased to a new
  fit when a panel opens or closes, and clamped around the nodes. It is a
  room inside the town's building: the floor on a plinth, low walls along
  its two back sides (the front two cut away, like the town's diorama), warm lamps (`theme.room`), and
  a transparent canvas, so the town's last frame shows round it, blurred
  and dimmed (`.dc-layer`). Each scenario's wiring reaches
  the page as `ScenarioInfo.map` (nodes with their component kind and
  optional position, edges with mode and filter, the clients' entry
  nodes); the instances and `offline` state come from each frame's
  `nodes`. `layout.ts` is the pure mapping, unit tested. It lays nodes out
  on a plan (u downstream, v the next row) that lies along the world's
  axes, as the town's tile grid does, and the camera looks along the
  town's own direction (`theme.camera.direction`, tested equal), so the
  room reads as the town's diorama: a diamond floor seen from a corner,
  the flow running down to the right, a column down to the left. A node
  goes at its scenario `"position"` ({x, y} in plan steps) when it has one, else in
  columns by longest path from the entries (data stores that call nothing
  in the last column), each column centred and evenly spaced, rows ordered
  by their callers' rows. Cables run bus style: a fan-out shares one trunk
  to a riser just past the caller, a fan-in meets on a riser just before
  the callee. `countCrossings` counts cable crossings, and a test asserts
  zero, with no cable doubling back, for every shipped scenario. Instances
  are units side by side or stacked, up to `maxUnitsShown`, then a "×N"
  badge. Every colour, size and timing is in `theme.ts`, so an art pass
  touches one file; red is kept for problems (the "off" sign, overload,
  errors), so no component is red. The floor is warm checker tiles
  over grout (`floorTiles`, a fixed hash for each tile's shade), one tile
  `grid.cellSize`, at least `minFloorTiles`, with low walls on the two
  back sides; cables run along tile edges and nodes sit on tile corners.
  A hovered node's tooltip is placed beside the node's box on screen
  (`nodeExtent`, `tooltipPlacement`: right, else left, above, below),
  never over it.
- **Motion** (`src/scene/`): the worker posts at ~10 Hz; `live.ts` blends
  the last two snapshots each render (`interpolate.ts`: `blendFactor` from
  their arrival times, one frame interval behind; nulls never blend) and
  the components read the blend in `useFrame`, without React renders.
  Every mapping from a snapshot to a look is a pure, tested function in
  `visuals.ts`: utilization → heat colour, glow and window light (calm →
  warm → red by ~85%), past 100% "overloaded" with a pulsing red roof
  light, never a number like 585%; queue depth → a line of figures
  (log2 scale, capped; the real number in the hover tooltip); edge rates
  (`Snapshot.edges`) → instanced packets per class (live glowing, jobs as
  parcels, abandoned as faded ghosts), log-scaled and scaled down together
  to `traffic.maxPackets`, at a speed that falls with the callee's
  response time; errors → red puffs; a broker's backlog → parcels on
  shelves and its oldest message's age on its label. Animation stops
  while paused. `missing-index-look.test.ts` checks the look against the
  real run.
- **Scripted events**: `loadScenario(id, { scriptedEvents: false })` runs
  a scenario without its `events`, so the player makes the fix (the
  picker's checkbox; restart keeps the choice).
- **Engineer panel** (`ui/EngineerPanel.tsx`): clicking a node opens it
  (Escape, × or a click on the floor closes it). Its content comes from
  pure, tested functions in `ui/engineer.ts`: `nodeInsight` (the "what's
  happening here" line, from the snapshot, node settings and wiring: it
  follows sync calls to where their time is spent, so an app waiting on
  a cache-aside cache's misses names the database), `metricRows` (plain
  label, technical name beside it; a cache-aside cache shows its own
  lookup apart from R with misses) and `sparkPath` (the history). Its
  actions are only those the node supports: ± instances, turn off/on, Add
  index (`canIndex`), drop stale requests (`canDropStale`), and a hit
  rate slider over the range its component's content cites. Thresholds
  are in `theme.ts` (`insight`). `missing-index-player.test.ts` checks
  the player's fix: events off, Add index at 100 s, recovered by 160 s.
- **Build mode** (`ui/builder/`, `scene/BuildFloor.tsx`,
  `sim-worker/design.ts`): the Build button in the data center opens a
  drawer that slides up from the bottom (the camera refits above it),
  with the catalog's cards by tab. A card shows its price for the size
  picked on it (S/M/L where the component has sizes) and, for a store, ✓
  or ✗ for each of the service's requirements, from the engine's
  `checkRequirements` on one node of it. What the player builds is a
  `Design` (worker-api: pieces at floor tiles, cables, the door's
  clients), plain data edited by pure functions in `edits.ts` (place at
  the nearest free tile, move, connect, delete, size, instances) with an
  undo/redo `History`. Each edit is committed and sent to the worker
  (`loadDesign`), which turns it into a scenario (`designToScenario`;
  saved files are the same JSON) and runs it afresh from tick 0, playing;
  `designReport` says in plain words what stops it running (an empty
  room, nothing at the door, a loop) and warns about what will go wrong
  (a piece no traffic reaches, a requirement a store on the write path
  does not meet). Wrong choices are allowed: the simulation shows them.
  On the floor: drag a card (a ghost shows where it will stand, at the
  nearest free tile corner), click the door then pieces in turn to wire
  a chain (each new cable offers sync or async), click a cable to select
  it, Delete removes the selection, Escape drops it, Ctrl+Z and
  Ctrl+Shift+Z undo and redo. The door (the service's, in the back-left
  wall) is drawn from the design, not the sim; its cable carries the
  entry's arrivals. Opening the drawer the first time builds on the
  scenario on the floor (`scenarioDesign`); "Empty room" starts over for
  the bakery; Save downloads scenario JSON and Load reads any scenario
  file back (`scenarioToDesign` keeps what build mode does not edit,
  such as queries). While building, a click on a piece selects it for
  building and the engineer panel stays closed. The room is sized to
  what stands in it (`buildRoom`): 8 × 6 tiles when empty, so the pieces
  read big, growing to leave 3 tiles beyond the furthest piece (up to
  16 × 14), so placing near an edge makes room for the next piece; the
  camera refits.
- **Levels** (`sim-worker/level.ts`, `messages.ts`, `postmortem.ts`,
  `ui/level/`): Level 1, "Rosa's bakery goes online", is the opening.
  The loop: Rosa's request card in the town (briefing: her needs in
  plain words, "orders must never get lost" for transactions and "my
  regulars want it quick" for a p99 goal, the budget), "Let's build it"
  zooms into the empty room with the starter cards (building: the clock
  waits at 07:00 with the morning's first trickle), "Open the shop" runs
  the town's day from 07:00 (open), and the end of the lunch rush judges
  it (won, lost). The worker keeps the day: a sample per simulated
  second (offered, errors, p99, cost, the busiest node), from which pure
  functions make the messages, the verdict and the postmortem; frames
  carry them as `frame.level`. A rebuild mid-day is a redeploy: the
  design runs afresh but the clock carries on (the curve is shifted),
  and it is logged with what changed (`designChange`), like engineer
  panel actions (`actionText`). A change after the verdict goes back to
  building. Win: through the rush (11:30–14:00) with p99 within the goal
  for 90% of its seconds, at most 1% of its requests failed, the mean
  cost over it within budget and the orders on a store meeting the
  service's requirements (the one rule-based check). Messages
  (`stepMessages`, a reducer over seconds): a grumble bubble over the
  bakery after 3 s over the goal (one per 10 s; those held back count
  up), a chat from Rosa when it stays slow (12 s), on errors (>1% for
  2 s), on lost orders, and "quick again" after; at most one per 30 s,
  combining the grumbles since the last; the phone rings at >5% errors
  for 4 s with a 30 s timer (an hour on the clock), held chats while it
  rings, resolved after 5 s under 1%, and a missed call loses the day.
  The postmortem: a timeline (opening, the rush, slow and failing
  stretches, the peak, Rosa's calls, the player's changes, the end), the
  cause told at the bad second whose busiest node was busiest
  (saturation, waiting on downstreams, the database, lost orders, over
  budget, or why it held), what helped (a change followed within 20 s
  by failures halving or p99 falling 30%) and the lesson for the ending
  (levels.json → lessons.json), saved to the lesson book (localStorage,
  every access guarded). `level.test.ts` plays the real day: 3 servers
  win quietly, 2 melt (slow), 1 fails orders and Rosa phones, adding
  servers during the call saves it, a cache as the store loses orders,
  a medium database blows the budget.
- **Town view** (`src/scene/town/`, the default view): the bakery
  district, a miniature on a cream plinth. `townLayout.ts` is the tile grid
  (12 × 10, one Kenney tile per cell): streets, 10 houses, the plaza with
  its fountain, the bakery (two tiles, the landmark) and the data center
  at the east edge, plus each house's sidewalk route to each service's
  door and the crowd's slots (a line along the sidewalk, then a cluster).
  `townProps.ts` places the rest with a fixed hash: trees of ten kinds
  (some autumn accents), bushes and rocks, each house's front path,
  picket fence, flowers, planter and mailbox, and the plaza's benches,
  flower pots and seated citizens. Kenney's CC0 models (three kits, only
  the used models committed, see `assets/README.md` and CREDITS.md) are
  merged into `public/models/town.glb` by `pnpm --filter @uptown/game
  assets` (meshopt, 3 MB budget), instanced per model and colour-graded
  warmer in the shader; houses are City Kit Suburban models whose
  colormap is repainted per style into the palette (`colormap.ts`, pure
  and tested). The bakery (`cottages.ts`) with its awning and bread
  signs, the benches and mailboxes (`Props.tsx`), the data center
  building and the citizens are built in code. Look and knobs in
  `townTheme.ts` (palette cream, sage, terracotta, sky blue; red only for
  problems). A **service** is a scenario entry node; `assignServices`
  gives the entries to the town's service buildings in order (the first
  is the bakery). Pure, tested mappings in `townVisuals.ts`, per service:
  `serviceStats` (from the entry node: λ, R, failures here and below;
  p50/p99 are the system's when it is the only service, else the
  entry's), `waitingCitizens` = λ × R (Little's law), `crowdSize` (those
  past `crowd.inside`, log-scaled, capped by quality), `walkerRate`
  (offered req/s → citizens per wall second, log-scaled), `loadingShare`
  (p50, and p99 at half weight → share of the crowd with a loading
  bubble, at most `loading.maxShare`, about a quarter, so the crowd reads
  as people), `visitOutcome` (error share → storm cloud and turn back),
  `successIcon` (heart under 800 ms p99, else a check) and
  `dataCenterLook` (busiest node's heat in the windows; a red beacon on a
  mast with a soft glow, visible across town, pulsing only while any node
  is overloaded). `citizens.ts` is the cosmetic
  walker sample, a pure step with its own hash (never fed back to the
  sim): walkers set out at the walker rate, decide at the crowd's tail
  (join it, or turn back under a cloud), and successes walk out of the
  door at the same rate × (1 − errors). `missing-index-town.test.ts`
  checks it on the real run: calm at 10 s, a full crowd with bubbles and
  clouds at 100 s, melting after Add index. Tilt-shift is a two-pass
  shader on three's own EffectComposer (`TiltShift.tsx`). Quality
  (`store.quality`): low draws fewer citizens, no tilt-shift, basic
  shadows at DPR 1. `prefers-reduced-motion`: no bob or sway, a steady
  roof light, instant camera moves.
- **Zoom into the data center**: clicking the building sets
  `view: "entering"`; the town camera eases to it (`transition.ts`,
  geometric zoom) while its roof lifts away, then the data center view
  fades in over it (`view: "datacenter"`, the town canvas stops
  animating and keeps its last frame, seen round the room). "Back to town" (`leaving`) fades it out and eases back; the
  engineer panel closes. The building's floor is the data center view's
  floor colour, so the zoom lands on the same floor.
- **Layout**: the scene always fills the window; the brand and the system
  HUD (`ui/Hud.tsx`, success rate, p50/p99 or "—", cost per month,
  rolling with `ui/hud.ts`) float over it, and the controls panel and
  the engineer panel float over the scene (collapsed at first) and never
  squeeze it (a sheet above the HUD on narrow windows). The scenario
  description shows its first sentence with "more" (`ui/description.ts`).
  Opening state: Level 1's request card over the town, paused (the
  missing-index story, with its hint "The bakery's website is slow.
  Look inside the data center.", and every scenario are in the
  Controls picker, beside the level). The day's bar under the HUD has
  the clock with the lunch rush marked, pause and speeds, and the goal
  chips; Rosa's chat runs down the left, the phone rings bottom left.
  The camera opens on the story's two places, the bakery (with
  the plaza) and the data center (`camera.focus`); zooming out shows the
  whole district.

## Known issues

- **A downstream cannot single out refused-bound calls.** Per-path
  timeouts tell a target which of its arrivals are bound for its answered
  paths, but not which it will refuse. When a node both refuses some calls
  (its queue is full) and is slow on the rest, the calls its callers sent
  in time are mostly the refused-bound ones, yet it refuses its arrivals
  evenly, so a small share of slow-path requests completes as if in time.
  In database-cascade-cache-export.json that is ~0.3 of ~34 noticeboard
  req/s, and its ~2 s path sets the system p99 during the export, past the
  app's 1 s timeout. Possible fix: carry a refused share in the hint and
  let the target drop the live class first.

(Fixed in Milestone 2's wrap-up: timeouts saw only the mean downstream
time, see per-path timeouts; latency was a number when nothing succeeded,
see latency when nothing succeeds.)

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
- `pnpm --filter @uptown/sim scenario <file> [file ...]` — run scenarios headless, one after another, and print metrics
- `pnpm --filter @uptown/sim bench` — ms per tick for every scenario and a generated 40-node town
- `pnpm --filter @uptown/game dev` / `build` — run or build the app
- `pnpm --filter @uptown/game assets` — rebuild `public/models/town.glb` from the committed Kenney sources

## Media

`docs/media/`: the town (calm, in trouble), the data center room, the
aha moment, build mode (`build-room.jpg`, `build-picker.jpg`,
`build-bakery.mp4`, building a working bakery from an empty room), and
Level 1 (`level1-request-card.jpg`, `level1-phone-call.jpg`,
`level1-postmortem.jpg`, `level1-loop.mp4`, the whole loop). There
is no GPU here, so clips are captured frame by frame on a virtual clock
(rAF and performance.now stubbed in the page, the sim stepped a tick per
3 frames) and encoded with ffmpeg.

## Current milestone

Milestone 5: Level 1 end to end. `packages/game` opens on Rosa's request
in the bakery district (the town view); the player builds in the data
center with the starter cards, opens the shop, and the town's day runs
through the lunch rush to a verdict and a postmortem with a lesson. See
README roadmap.
