// The town's day: traffic that follows the residents' routines instead of a
// hand-drawn curve. Pure functions over plain data.
//
// A routine (the lunch rush, say) spreads its visits over a window on the
// town clock, [from, to], rising linearly to a peak and falling again: a
// triangular density that integrates to 1 over the window. A service's
// share of residents visit during each routine, and each visit sends
// requestsPerVisit requests, so the service's rate at town time m is
//
//   rate(m) = Σ_routines residents × share × requestsPerVisit × density(m)
//
// in requests per *town* second: the real rate at that hour of the day.
// The town clock is compressed (townMinutesPerSecond town minutes pass per
// simulated second), but only the clock is: the sim runs the hour's real
// rate in real simulated seconds, so a 2-hour rush lasts 60 s of queueing.
// A sum of triangles is piecewise linear with corners at the routines'
// from, peak and to, so townRateCurve is exact as a piecewise RateCurve.
import {
  serviceDefaults,
  townDefaults,
  type ServiceDefaults,
} from "@uptown/content";
import type { RateCurve, RatePoint, RequestMix } from "./clients";

/** A routine on the town clock, in minutes after midnight. */
export interface Routine {
  readonly id: string;
  readonly name: string;
  readonly from: number;
  readonly peak: number;
  readonly to: number;
}

/** The town's day: its clock and its residents' routines. */
export interface TownDay {
  /** Town minute (after midnight) at simulated second 0. */
  readonly startMinute: number;
  /** Town minute the day ends. */
  readonly endMinute: number;
  /** Town minutes that pass per simulated second. */
  readonly minutesPerSecond: number;
  readonly residents: number;
  readonly routines: readonly Routine[];
}

/** What a service's townsfolk do over the day. */
export interface ServiceVisits {
  readonly requestsPerVisit: number;
  readonly mix: RequestMix;
  /** Share of residents visiting during each routine, by routine id. */
  readonly shares: Readonly<Record<string, number>>;
}

/** Thrown for a schedule that cannot be read; the message says what to fix. */
export class ScheduleError extends Error {
  override name = "ScheduleError";
}

const MINUTES_PER_HOUR = 60;
const SECONDS_PER_MINUTE = 60;

/** "HH:MM" as minutes after midnight. */
export function clockMinutes(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (m === null) throw new ScheduleError(`"${hhmm}" is not a time (HH:MM)`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min >= MINUTES_PER_HOUR) {
    throw new ScheduleError(`"${hhmm}" is not a time of day`);
  }
  return h * MINUTES_PER_HOUR + min;
}

/** Minutes after midnight as "HH:MM" (rounded down to the minute). */
export function clockLabel(minutes: number): string {
  const whole = Math.floor(minutes);
  const h = Math.floor(whole / MINUTES_PER_HOUR);
  const m = whole % MINUTES_PER_HOUR;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** The town minute at a simulated time. */
export function townMinute(day: TownDay, timeSeconds: number): number {
  return day.startMinute + timeSeconds * day.minutesPerSecond;
}

/** The simulated time at a town minute. */
export function simSecondsAt(day: TownDay, minute: number): number {
  return (minute - day.startMinute) / day.minutesPerSecond;
}

/**
 * A routine's visit density at a town minute, per town second: a triangle
 * over [from, to] peaking at `peak`, with area 1.
 */
export function routineDensity(r: Routine, minute: number): number {
  if (minute <= r.from || minute >= r.to) return 0;
  const widthSeconds = (r.to - r.from) * SECONDS_PER_MINUTE;
  const height = 2 / widthSeconds;
  if (minute <= r.peak) {
    return r.peak === r.from
      ? height
      : (height * (minute - r.from)) / (r.peak - r.from);
  }
  return r.to === r.peak
    ? height
    : (height * (r.to - minute)) / (r.to - r.peak);
}

/** Each routine's part of a service's rate at a town minute, req/s. */
export function routineRates(
  day: TownDay,
  visits: ServiceVisits,
  minute: number,
): { readonly id: string; readonly name: string; readonly rps: number }[] {
  return day.routines.map((r) => ({
    id: r.id,
    name: r.name,
    rps:
      day.residents *
      (visits.shares[r.id] ?? 0) *
      visits.requestsPerVisit *
      routineDensity(r, minute),
  }));
}

/** A service's total rate at a town minute, req/s. */
export function townRate(
  day: TownDay,
  visits: ServiceVisits,
  minute: number,
): number {
  return routineRates(day, visits, minute).reduce((s, r) => s + r.rps, 0);
}

/**
 * The service's rate over the day as a piecewise curve in simulated
 * seconds, exact (the sum of triangles has its corners at the routines'
 * from, peak and to). `offsetSeconds` shifts it so that simulated second 0
 * is that far into the day: a run restarted mid-day carries on the clock.
 */
export function townRateCurve(
  day: TownDay,
  visits: ServiceVisits,
  offsetSeconds = 0,
): RateCurve {
  const corners = new Set<number>([day.startMinute, day.endMinute]);
  for (const r of day.routines) {
    corners.add(r.from);
    corners.add(r.peak);
    corners.add(r.to);
  }
  const points: RatePoint[] = [...corners]
    .sort((a, b) => a - b)
    .map((minute) => ({
      atSeconds: simSecondsAt(day, minute) - offsetSeconds,
      rps: townRate(day, visits, minute),
    }));
  return { kind: "piecewise", points };
}

/** The routine that sends the most traffic at a town minute, or null when none does. */
export function busiestRoutine(
  day: TownDay,
  visits: ServiceVisits,
  minute: number,
): Routine | null {
  const rates = routineRates(day, visits, minute);
  let best = -1;
  for (let i = 0; i < rates.length; i++) {
    if (rates[i]!.rps > (best < 0 ? 0 : rates[best]!.rps)) best = i;
  }
  return best < 0 ? null : day.routines[best]!;
}

/** The town's day from content (town.json). */
export function townDayFromContent(town = townDefaults): TownDay {
  const day: TownDay = {
    startMinute: clockMinutes(town.clock.dayStarts.value),
    endMinute: clockMinutes(town.clock.dayEnds.value),
    minutesPerSecond: town.clock.townMinutesPerSecond.value,
    residents: town.residents.value,
    routines: town.routines.map((r) => ({
      id: r.id,
      name: r.name,
      from: clockMinutes(r.from),
      peak: clockMinutes(r.peak),
      to: clockMinutes(r.to),
    })),
  };
  for (const r of day.routines) {
    if (!(r.from <= r.peak && r.peak <= r.to && r.from < r.to)) {
      throw new ScheduleError(
        `Routine "${r.id}" must run from <= peak <= to, with from < to`,
      );
    }
  }
  if (day.endMinute <= day.startMinute || day.minutesPerSecond <= 0) {
    throw new ScheduleError("The town's day must end after it starts");
  }
  return day;
}

/** A service's visits over the day from content (services.json's `day`). */
export function serviceVisitsFromContent(
  serviceId: string,
  services: Readonly<Record<string, ServiceDefaults>> = serviceDefaults,
): ServiceVisits {
  const service = services[serviceId];
  if (service?.day === undefined) {
    throw new ScheduleError(`Service "${serviceId}" has no day in content`);
  }
  return {
    requestsPerVisit: service.day.requestsPerVisit.value,
    mix: service.day.mix.value,
    shares: Object.fromEntries(
      Object.entries(service.day.visits).map(([id, v]) => [id, v.value]),
    ),
  };
}
