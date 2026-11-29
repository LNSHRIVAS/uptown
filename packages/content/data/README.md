# Content data

JSON files for component specs, services, levels and events go here.

Every numeric default is stored as `{ "value": <number>, "source": "<URL or short citation>" }`
(see the `Sourced` type in `src/index.ts`). A number without a source is a bug.

- `sim.json`: engine defaults (tick rate, hours per billing month, the
  most response paths a node publishes, and the successful rate below
  which a latency is reported as no data).
- `query-profiles.json`: kinds of database query (primary-key lookup,
  indexed range, aggregate report, unindexed scan, write transaction), each
  with the time one query holds one database vCPU. An unindexed scan names
  the profile it becomes with an index (`indexedAs`).
- `components/<id>.json`: one component kind's defaults (`ComponentDefaults` in
  `src/index.ts`): `server` (app server), `load-balancer`, `cache`
  (Redis), `database` (PostgreSQL primary behind PgBouncer), `cdn`
  (CloudFront) and `queue` (SQS). A component may bill per request
  (`costPerMillionRequests`), give some request types their own service
  time (`serviceTimeByType`, the server's static files), say which types
  its hit rate applies to (`cachedTypes`, the CDN's static requests), or
  be a message broker (`broker`, with `deliveryBatch`; its `timeoutMs` is
  the message retention period). A
  data store says what each request type costs as `queries`, queries per
  request by query profile (`{ "read": { "pk-lookup": 1 } }`), and may
  limit admission with `poolSize` (PgBouncer's pool). A
  data store states its capabilities for requirement checks:
  `supportsTransactions`, `supportsJoins` (true or false) and
  `consistency` (`"strong"` or `"eventual"`). A setting the player may choose within a range (a cache's
  `hitRate`) adds `min` and `max` beside its `value` and `source`.

- `town.json`: the town's day for levels: its clock (opening and
  closing time, town minutes per simulated second), residents and
  routines (from, peak, to on the town clock).
- `services.json`: town services (requirements, traffic, what their
  writes keep, and a `day`: requests per visit, mix, and the share of
  residents visiting during each routine). `cards.json`, `unlocks.json`:
  the build drawer.
- `levels.json`: levels (the citizen's request, needs, budget, win
  rule, message thresholds and lines, the lesson for each ending);
  `lessons.json`: lesson cards (a real concept's name, plain words, a
  source). Level numbers are design choices and carry a `reason`.

Example scenarios for the headless runner live in `../scenarios/`
(`pnpm --filter @uptown/sim scenario <file>`). A scenario's own numbers
(rates, mix) explain themselves in each client's `source` field. A scenario
node may override its component's numbers until a real component exists;
each override carries a `source` or a `reason`:

```json
"overrides": { "serviceTimeMs": { "value": 50, "reason": "a 50 ms query" } }
```

A database node may say what its service's requests cost, queries per
request by profile for each type it changes, with a reason, and whether its
tables have their indexes:

```json
"queries": { "read": { "counts": { "pk-lookup": 0.6, "unindexed-scan": 0.8 }, "reason": "..." } },
"indexed": false
```

A server node may drop requests that waited past its timeout before working
on them (rack-timeout's wait_timeout, a player upgrade; off by default):
`"dropStaleRequests": true`.

`events` (`{ "atSeconds": 40, "node": "app3", "down": true }`) mark nodes down
or back up during the run; `{ "atSeconds": 90, "node": "db", "indexed": true }`
adds the index.
