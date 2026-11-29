# Content data

JSON files for component specs, services, levels and events go here.

Every numeric default is stored as `{ "value": <number>, "source": "<URL or short citation>" }`
(see the `Sourced` type in `src/index.ts`). A number without a source is a bug.

- `sim.json`: engine defaults (tick rate, hours per billing month).
- `components/<id>.json`: one component kind's defaults (`ComponentDefaults` in
  `src/index.ts`): `server` (app server), `load-balancer`, `cache`
  (Redis) and `database` (PostgreSQL primary behind PgBouncer). A
  component whose reads and writes cost differently sets
  `readServiceTimeMs` and `writeServiceTimeMs` beside `serviceTimeMs`. A
  data store states its capabilities for requirement checks:
  `supportsTransactions`, `supportsJoins` (true or false) and
  `consistency` (`"strong"` or `"eventual"`). A setting the player may choose within a range (a cache's
  `hitRate`) adds `min` and `max` beside its `value` and `source`.

Example scenarios for the headless runner live in `../scenarios/`
(`pnpm --filter @uptown/sim scenario <file>`). A scenario's own numbers
(rates, mix) explain themselves in each client's `source` field. A scenario
node may override its component's numbers until a real component exists;
each override carries a `source` or a `reason`:

```json
"overrides": { "serviceTimeMs": { "value": 50, "reason": "a 50 ms query" } }
```

`events` (`{ "atSeconds": 40, "node": "app3", "down": true }`) mark nodes down
or back up during the run.
