# How the simulation works

Uptown's simulation (`packages/sim`) decides whether the town's system holds
up. This page explains its model in plain language, with the formulas, every
simplification it makes and the limits that follow. CLAUDE.md has the same
model in implementer's detail; the code comments cite it.

## The big picture

The system is a directed graph. Nodes are component instances (an app
server, a load balancer, a cache, a database, a CDN, a queue); edges carry
traffic from a caller to what it calls. The town's citizens offer load at
the entry nodes as **rates** (requests per second, by type: read, write,
static), not as individual requests. Every tick (10 per simulated second)
the engine walks the graph in topological order and works out, for each
node, how much it served, how much failed, how much is left waiting, and
how long it all took. The result is an immutable snapshot; the game will
draw only from snapshots.

The engine is deterministic: the same inputs and seed give the same
snapshots. Nothing in it draws random numbers yet (a seeded RNG is carried
for later).

## One node: servers in front of a queue

A node has **c servers**: instances × concurrency per instance (Puma
threads, or a database's vCPUs, limited by its connection pool). One server
takes **S** ms per request, so its **capacity** is

    capacity = c × 1000 / S        (req/s; never stored, always derived)

and its **utilization** is ρ = λ / capacity, with λ the arrival rate. ρ can
pass 100%: then the queue grows.

**Queueing.** The wait in the queue comes from Sakasegawa's approximation
of the M/M/c queue:

    Lq ≈ ρ^√(2(c+1)) / (1 − ρ)        Wq ≈ S × ρ^(√(2(c+1)) − 1) / (c × (1 − ρ))

so latency rises sharply past ~90% utilization. The node carries **N**, the
requests waiting or in service, from tick to tick. N maps to an effective
utilization ρe (the one whose steady-state occupancy is N), and each tick
solves N' = N + (λ − capacity × ρe(N')) × dt (backward Euler). Below
saturation N settles at the steady state; above it the queue keeps
filling; afterwards it drains. Nothing jumps.

**Bounded queue.** The waiting queue holds at most `queueCapacity` (an
nginx backlog of 511, PgBouncer's 98 waiting clients). Arrivals that do not
fit are dropped as errors, at once.

**Timeouts.** A request whose wait passes the timeout T fails. The wait has
a FIFO part (a backlog ahead of you, nearly deterministic) and a random part
(exponential, mean Wq), so the share timing out is

    P(fifo + Exp(random) > T)        ≈ e^(−T/Wq) in the steady state

**Latency percentiles.** With S fixed and the wait split as above,

    pX = S + fifo + random × ln(1 / (1 − X))

so p50 = S + Wq·ln 2 and p99 = S + Wq·ln 100 in the steady state. A nearly
full queue cannot fluctuate much (its random part is capped by its free
slots), so a saturated node's wait becomes FIFO, ≈ Lq / capacity. Once that
passes the timeout, almost every request times out: **goodput collapses**
while the servers stay busy.

**No data.** A percentile describes requests that succeeded. When a node
(or the whole system) has next to no successful requests in a tick (below
0.01 req/s), its p50/p99 are `null` and the CLI prints `—`.

**Service time by request type.** A node's S is the mean over the requests
at it: S_mix = Σ_t n_t × S_t / Σ_t n_t. An app server ships a static file in
6.3 ms but renders a page in 200 ms; a database costs a request by the
queries it runs (below). A write-heavy backlog keeps S high until it
drains.

## Calls between nodes

**Routing.** Each request type a node serves is split across the edges
that accept it (by filter) in proportion to their weights, which is a load
balancer's weighted round robin as a rate split. A type no edge accepts
completes at the node.

**Hits.** A cache or CDN answers a share h of its cached types itself (its
hit rate: 93% for the Redis cache's reads, 95% for the CDN's static files)
and routes the misses on.

**Synchronous calls.** A sync edge holds the caller's thread until the
downstream answers, so a slow downstream eats upstream capacity:

    D = Σ_k p_k × min(T, d_k)        S_eff = S + D        capacity = c × 1000 / S_eff

D is the time a request spends in calls, over the paths k it takes below
the node (share p_k, time d_k), each capped at the caller's timeout because
the caller then gives up and frees the thread. The request itself is handed
downstream as soon as its own work is done (it waits in the downstream's
queue, counted there); the thread stays held, `inCall = outflow × D`. What
a caller sees of node j is

    R_j = (1 − dropShare_j) × (S_eff,j + min(Wq_j, T_j))

**Per-path timeouts.** Each node publishes, per request type, the paths a
call to it takes (a cache's read hit, its miss through the database, a
refused call at 0 ms). A caller fails a request when its wait passes
T − d_k for the path it takes, so the timed-out share is
Σ_k p_k × P(wait > T − d_k). Slow misses time out even when fast hits keep
the mean low. The caller sends its in-time and its late requests along its
edges by their own late shares, and tells the next node which of its
outcomes they were bound for, so a cache completes the hits and passes the
late misses on as abandoned work.

**Cache-aside.** The cache only does its lookup; on a miss the app calls
the database itself. So the cache holds none of its own slots for misses,
its timeout does not apply to them, and the app's thread waits instead:
the cache's R includes the misses' wait on the database.

**Errors cascade, once.** A node's `errorRate` is what failed at it; its
`downstreamErrorRate` is its calls that failed further down. System totals
count each failure once, where it happened, so requests are conserved:
offered = throughput + errors + change in requests held.

**Stale requests are still worked on.** A request whose client already gave
up is not forgotten: the node does not know, so it still does the work and
makes its calls (a Heroku dyno keeps working after the router's 30 s H12).
That work flows on as **abandoned load**: it uses capacity and queue space
but is never throughput, and each node reports it as `wastedRate`. With
`dropStaleRequests` (rack-timeout's wait_timeout, a player upgrade) a node
turns away requests that waited past T instead.

**Async edges and queues.** An async edge answers the request at the caller
(it counts as throughput there) and hands the work on as a **job**, a
separate class with its own books (enqueued = completed + errors + change in
jobs held). A message queue (SQS) accepts at once and holds a backlog; its
consumers pull it at their own pace (up to 10 messages per thread held), so
a slow consumer grows the backlog instead of slowing or failing the
producers. The queue reports its backlog and the age of its oldest message;
messages older than 4 days expire.

**Unhealthy nodes.** A down node fails what reaches it at once. A down
cache is bypassed (every read is a miss). A load balancer routes only to
targets that are up and returns 503 when none is left.

**Database.** PostgreSQL behind PgBouncer: its servers are its 2 vCPUs
(c = min(vCPUs, pool)), its queue PgBouncer's waiting clients. A request
costs the queries it runs, S_t = Σ_p count_p × S_p, with per-query times
from pgbench and the Postgres docs: a primary-key lookup ~1 ms, an aggregate
report ~19 ms, an unindexed scan of 550,000 rows ~100 ms (an index turns it
into a ~1.5 ms range scan).

**Requirement checks.** The one rule-based check: a service that needs
transactions, joins or strong consistency fails the check if the store its
writes end at lacks them (Redis has no rollback; a cache-aside entry can be
stale).

**Cost.** Instances × hourly price, plus per-request fees (CDN, SQS), per
hour and per 730-hour month. Data transfer is not billed.

**End-to-end latency.** A path's p50 (p99) is the sum of its nodes' own
p50s (p99s); over several paths p50 is traffic-weighted and p99 is the worst
path's. Summing percentiles overstates the true end-to-end percentile, so
it is conservative.

## Simplifications

Each of these is a deliberate trade for a model that runs every frame in a
Web Worker and that a player can reason about.

- **Flow, not requests.** Nodes see rates; there are no individual requests.
  Round robin and random choice give the same mean rates.
- **Fixed service time.** S does not vary within a type; only the queue wait
  is random. Mixed request types are treated as one exponential with mean
  S_mix, though a mix is more variable (real waits run somewhat longer), and
  a node reports one latency for all types.
- **One FIFO queue per node** for all types and classes (live, abandoned,
  jobs): a read waits behind writes.
- **Sakasegawa, not exact M/M/c.** An approximation of the M/M/c wait
  (exact for one server). The timeout tail e^(−T/Wq) overstates timeouts
  when T is short next to Wq and understates them at light load, where
  they are negligible.
- **Fluid queue dynamics.** The queue moves along the steady-state curve
  (pointwise stationary fluid flow), so it never jumps but also never
  empties exactly: a drained queue leaks an exponentially small rate.
- **One-tick lag.** A caller sees its downstreams' response from the
  previous tick (callers are served first). The loop is damped negative
  feedback; tests check it settles.
- **Mean per path.** D is a mean per path, with no spread within a path, so
  a caller whose path crosses its timeout flips from passing to failing
  sharply.
- **Outcome hints reach one hop.** A caller tells its target whether its
  requests were bound to be answered or forwarded there, not which
  forwarding edge, and the hint applies to the target's backlog and
  arrivals alike.
- **Fail fast.** Dropped calls fail at once; a real full Linux backlog drops
  SYNs silently and the client retries for seconds. Failure detection
  (health checks, a down cache) is instant.
- **A down node's in-flight calls finish downstream** and count as
  throughput, because the flow cannot tell whose they are.
- **Abandoned load can't be told apart downstream** beyond the next hop's
  hint: a node splits it by its own routing.
- **No retries** anywhere: a failed request or job is not retried (SQS would
  redeliver after the visibility timeout).
- **Database:** per-query costs are fixed (not a function of table size);
  queries per type are set per node, so two services with different queries
  on one store would need request classes of their own; I/O, locks and
  connection overhead are not modeled apart from the vCPUs.
- **Message queue:** one FIFO over all types; a consumer's pull ignores
  traffic reaching it from elsewhere in the tick; consumers should sit
  directly behind the queue.
- **Hit rates are inputs**, not yet derived from a working set and TTL.
- **Cost:** no data-transfer fees.

## Known limits

- **Refused-bound calls are not singled out.** When a downstream both
  refuses some calls (full queue) and is slow on the rest, the calls sent
  in time are mostly the refused-bound ones, but the downstream refuses its
  arrivals evenly, so a small share of slow-path requests completes as if
  in time. In `database-cascade-cache-export` that is ~0.3 of ~34 req/s,
  and its ~2 s path sets the system p99 during the export.
- **Sharp timeout cliffs.** Because a path's time is a mean, the share
  timing out on it jumps from 0 to 1 as the path crosses T. Real tails are
  smoother.
- **Percentile sums** overstate end-to-end tails, and the system p99 is the
  worst path's, so a small slow path can dominate it.
- **No-data threshold.** Below 0.01 successful req/s a latency is `null`,
  including for a legitimately tiny flow (fewer than one request in 100 s).
- **Town scale.** Numbers are calibrated for tens to hundreds of requests a
  second on a handful of instances; huge graphs are bounded only by the
  16 response paths a node keeps per type.

## Lessons the engine can teach

Each lesson emerges from the model (no scripted failure) and has a scenario
in `packages/content/scenarios/` that shows it. Level design starts here.

| Lesson                                                                                                                                                                  | Scenario(s)                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| **Cascade:** a slow downstream eats upstream threads. The database is only ~75% busy, yet the app servers saturate because every request waits on it.                   | `database-cascade`                                      |
| **Cache:** a cache in front of the database takes the reads off it, so the same servers carry the peak. When the cache goes down, the cascade comes back.               | `database-cascade-cache`, `database-cascade-cache-down` |
| **Slow paths hide behind fast ones:** with a cache the mean wait looks fine while every miss times out; a report run on the primary hurts the whole site.               | `database-cascade-cache-export`                         |
| **Missing index:** one unindexed query melts the site; adding the index fixes it with the same servers.                                                                 | `missing-index`                                         |
| **Write path:** writes skip the cache and cost more; a write-heavy burst fills the database although the same load as reads would fit.                                  | `database-write-heavy`                                  |
| **CDN:** static files are many and cheap, but they still take app threads; a CDN answers them at the edge, for a per-request fee.                                       | `cdn-static-no-cdn`, `cdn-static-with-cdn`              |
| **Queue:** slow work done while the user waits takes the whole site down; a queue answers at once and lets the backlog drain at the workers' pace.                      | `uploads-sync`, `uploads-queue`                         |
| **Stale requests:** a server keeps working on requests whose users already gave up, so an overload lasts long after the burst; dropping stale requests recovers sooner. | `uploads-sync`, `uploads-sync-rack-timeout`             |
| **Capacity and goodput collapse:** past 100% the queue fills, waits pass the timeout and nothing succeeds, though the server is busy.                                   | `single-server-ok`, `single-server-melts`               |
| **Redundancy:** a load balancer routes around a down server, but the rest must carry its share.                                                                         | `load-balancer-three-servers`                           |
