// Client traffic sources: where load comes from before the town exists.
// A client sends a total rate that follows a curve over simulated time, split
// across request types by a percentage mix, to one entry node. clientTraffic
// turns a set of clients into the Traffic that step() takes for a tick.
// Pure functions over plain data.

import { REQUEST_TYPES, type RequestType, type Traffic } from "./types";

/** One point of a piecewise curve: the rate at a simulated time. */
export interface RatePoint {
  /** Simulated time, s. */
  readonly atSeconds: number;
  /** Total rate at that time, req/s. */
  readonly rps: number;
}

/**
 * A total request rate over simulated time.
 * - constant: the same rate forever.
 * - piecewise: linear between points (sorted by time), holding the first
 *   value before the first point and the last value after the last. Two
 *   points at the same time make an instant step; the later one applies
 *   from that time on.
 */
export type RateCurve =
  | { readonly kind: "constant"; readonly rps: number }
  | { readonly kind: "piecewise"; readonly points: readonly RatePoint[] };

/** Share of a client's requests of each type, in percent. Missing types are 0%; the rest add up to 100. */
export type RequestMix = Partial<Readonly<Record<RequestType, number>>>;

/** A traffic source outside the data center (e.g. browsers in the town). */
export interface Client {
  readonly id: string;
  /** The node its requests arrive at. */
  readonly to: string;
  readonly rate: RateCurve;
  readonly mix: RequestMix;
}

/** Thrown for a client that cannot produce traffic. The message says what to fix. */
export class ClientError extends Error {
  override name = "ClientError";
}

const PERCENT = 100;
// Floating-point slack when checking that the mix adds up to 100%
// (e.g. 33.3 + 33.3 + 33.4). A numerical tolerance, not a model number.
const MIX_TOLERANCE = 1e-9;

/** The curve's rate at simulated time `timeSeconds`, req/s. */
export function rateAt(curve: RateCurve, timeSeconds: number): number {
  if (curve.kind === "constant") return curve.rps;
  const { points } = curve;
  // The last point at or before t (the later one wins on a step).
  let i = -1;
  while (i + 1 < points.length && points[i + 1]!.atSeconds <= timeSeconds) i++;
  if (i === -1) return points[0]?.rps ?? 0;
  const from = points[i]!;
  const to = points[i + 1];
  if (to === undefined) return from.rps;
  const fraction =
    (timeSeconds - from.atSeconds) / (to.atSeconds - from.atSeconds);
  return from.rps + (to.rps - from.rps) * fraction;
}

/** The traffic every client offers at simulated time `timeSeconds`, ready for step(). */
export function clientTraffic(
  clients: readonly Client[],
  timeSeconds: number,
): Traffic {
  return Object.freeze(
    clients.map((client) => {
      const total = rateAt(client.rate, timeSeconds);
      const rates = Object.fromEntries(
        REQUEST_TYPES.map((t) => [t, (total * (client.mix[t] ?? 0)) / PERCENT]),
      ) as Record<RequestType, number>;
      return Object.freeze({ to: client.to, rates: Object.freeze(rates) });
    }),
  );
}

/**
 * Checks ids are unique, every rate is finite and ≥ 0, piecewise points are
 * in time order, and each mix is non-negative and adds up to 100%. Whether
 * `to` names a real node is checked against the topology by validateTraffic.
 */
export function validateClients(clients: readonly Client[]): void {
  const ids = new Set<string>();
  for (const client of clients) {
    if (ids.has(client.id)) {
      throw new ClientError(`Duplicate client id "${client.id}"`);
    }
    ids.add(client.id);
    validateCurve(client);

    let sum = 0;
    for (const [type, pct] of Object.entries(client.mix)) {
      if (!(REQUEST_TYPES as readonly string[]).includes(type)) {
        throw new ClientError(
          `Client "${client.id}" has unknown request type "${type}" in its mix; expected ${REQUEST_TYPES.join(", ")}`,
        );
      }
      if (!Number.isFinite(pct) || pct < 0) {
        throw new ClientError(
          `Client "${client.id}" has an invalid ${type} share ${pct}%; shares must be finite and ≥ 0`,
        );
      }
      sum += pct;
    }
    if (Math.abs(sum - PERCENT) > MIX_TOLERANCE * PERCENT) {
      throw new ClientError(
        `Client "${client.id}" request mix adds up to ${sum}%, expected 100%`,
      );
    }
  }
}

function validateCurve(client: Client): void {
  const { rate } = client;
  const checkRps = (rps: number) => {
    if (!Number.isFinite(rps) || rps < 0) {
      throw new ClientError(
        `Client "${client.id}" has an invalid rate ${rps}; rates must be finite and ≥ 0 req/s`,
      );
    }
  };
  if (rate.kind === "constant") {
    checkRps(rate.rps);
    return;
  }
  if (rate.kind !== "piecewise") {
    throw new ClientError(
      `Client "${client.id}" has unknown rate kind "${String((rate as { kind: unknown }).kind)}"; expected constant or piecewise`,
    );
  }
  if (!Array.isArray(rate.points) || rate.points.length === 0) {
    throw new ClientError(
      `Client "${client.id}" has a piecewise rate with no points`,
    );
  }
  let previous = Number.NEGATIVE_INFINITY;
  for (const point of rate.points) {
    checkRps(point.rps);
    if (!Number.isFinite(point.atSeconds) || point.atSeconds < previous) {
      throw new ClientError(
        `Client "${client.id}" has piecewise points out of time order (${point.atSeconds} s after ${previous} s)`,
      );
    }
    previous = point.atSeconds;
  }
}
