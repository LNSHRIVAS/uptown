// Display formatting only: turns snapshot numbers into text.

/** A rate in req/s. */
export const rate = (x: number) => `${x.toFixed(x < 10 ? 2 : 1)} req/s`;

/** A latency in ms; null (no request succeeded) shows as "—". */
export const ms = (x: number | null) =>
  x === null
    ? "—"
    : x < 10
      ? `${x.toFixed(1)} ms`
      : x < 1_000
        ? `${x.toFixed(0)} ms`
        : `${(x / 1000).toFixed(2)} s`;

export const percent = (fraction: number) => `${(100 * fraction).toFixed(1)}%`;

export const money = (x: number) => `$${x.toFixed(2)}`;

/** Simulated time as m:ss. */
export const clock = (seconds: number) => {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
