import { describe, expect, it } from "vitest";
import {
  ClientError,
  clientTraffic,
  rateAt,
  validateClients,
  type Client,
  type RateCurve,
} from "./clients";
import { createSim, run } from "./engine";
import type { ComponentSpec } from "./types";

const ramp: RateCurve = {
  kind: "piecewise",
  points: [
    { atSeconds: 10, rps: 20 },
    { atSeconds: 30, rps: 60 },
    { atSeconds: 40, rps: 60 },
  ],
};

describe("rate curves", () => {
  it("a constant rate is the same at every time", () => {
    const curve: RateCurve = { kind: "constant", rps: 42 };
    for (const t of [0, 1.5, 3_600]) expect(rateAt(curve, t)).toBe(42);
  });

  it("a piecewise curve interpolates linearly between its points", () => {
    expect(rateAt(ramp, 10)).toBe(20);
    expect(rateAt(ramp, 20)).toBeCloseTo(40);
    expect(rateAt(ramp, 25)).toBeCloseTo(50);
    expect(rateAt(ramp, 35)).toBe(60);
  });

  it("holds the first value before the first point and the last value after the last", () => {
    expect(rateAt(ramp, 0)).toBe(20);
    expect(rateAt(ramp, 1_000)).toBe(60);
  });

  it("two points at the same time make a step: the later one applies from that instant", () => {
    const stepUp: RateCurve = {
      kind: "piecewise",
      points: [
        { atSeconds: 0, rps: 5 },
        { atSeconds: 10, rps: 5 },
        { atSeconds: 10, rps: 50 },
      ],
    };
    expect(rateAt(stepUp, 9.999)).toBeCloseTo(5);
    expect(rateAt(stepUp, 10)).toBe(50);
    expect(rateAt(stepUp, 20)).toBe(50);
  });
});

describe("clients", () => {
  const town: Client = {
    id: "town",
    to: "lb",
    rate: { kind: "constant", rps: 200 },
    mix: { read: 70, write: 10, static: 20 },
  };

  it("split their rate across request types by the mix percentages", () => {
    expect(clientTraffic([town], 0)).toEqual([
      { to: "lb", rates: { read: 140, write: 20, static: 40 } },
    ]);
  });

  it("treat a missing request type as 0%", () => {
    const readsOnly: Client = { ...town, mix: { read: 100 } };
    expect(clientTraffic([readsOnly], 0)[0]?.rates).toEqual({
      read: 200,
      write: 0,
      static: 0,
    });
  });

  it("follow their curve over simulated time", () => {
    const growing: Client = {
      ...town,
      rate: ramp,
      mix: { read: 50, write: 50 },
    };
    expect(clientTraffic([growing], 20)[0]?.rates.read).toBeCloseTo(20);
    expect(clientTraffic([growing], 40)[0]?.rates.write).toBeCloseTo(30);
  });

  it("drive the engine through run(): offered load follows the curve", () => {
    const spec: ComponentSpec = {
      id: "web",
      name: "Web server",
      concurrencyPerInstance: 10,
      serviceTimeMs: 10,
      costPerInstanceHour: 1,
      queueCapacity: 100,
      timeoutMs: 1_000,
    };
    const sim = createSim(
      { nodes: [{ id: "lb", spec, instances: 1 }], edges: [] },
      { seed: 1 },
    );
    const clients: Client[] = [{ ...town, rate: ramp }];
    const { snapshots } = run(sim, 400, (t) => clientTraffic(clients, t));
    // Tick 201 starts at t = 20 s, halfway up the ramp.
    expect(snapshots[200]!.totals.offeredRate).toBeCloseTo(40);
    expect(snapshots.at(-1)!.totals.offeredRate).toBeCloseTo(60);
  });

  it("are validated: the mix must add up to 100% and rates must be ≥ 0", () => {
    expect(() => validateClients([town])).not.toThrow();
    const bad: Client[] = [
      { ...town, mix: { read: 70, write: 10 } },
      { ...town, mix: { read: 110, write: -10 } },
      { ...town, rate: { kind: "constant", rps: -1 } },
      { ...town, rate: { kind: "constant", rps: Number.NaN } },
      { ...town, rate: { kind: "piecewise", points: [] } },
      {
        ...town,
        rate: {
          kind: "piecewise",
          points: [
            { atSeconds: 5, rps: 1 },
            { atSeconds: 2, rps: 1 },
          ],
        },
      },
      {
        ...town,
        rate: { kind: "piecewise", points: [{ atSeconds: 0, rps: -3 }] },
      },
    ];
    for (const client of bad) {
      expect(() => validateClients([client])).toThrow(ClientError);
    }
    expect(() => validateClients([town, town])).toThrow(/duplicate client/i);
  });
});
