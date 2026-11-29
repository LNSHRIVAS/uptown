import { useUi } from "../store";
import { money, ms, percent, rate } from "./format";

export function TotalsReadout() {
  const frame = useUi((s) => s.frame);
  const totals = frame?.snapshot?.totals;
  if (frame === null) return <p>Loading…</p>;
  if (totals === undefined) return <p>Press Play or Step to start.</p>;
  const { jobs } = totals;
  const rows: [string, string][] = [
    ["Offered", rate(totals.offeredRate)],
    ["Throughput", rate(totals.throughput)],
    ["Errors", `${rate(totals.errorRate)} (${percent(totals.errorFraction)})`],
    ["p50 latency", ms(totals.p50Ms)],
    ["p99 latency", ms(totals.p99Ms)],
    [
      "Cost",
      `${money(totals.costPerHour)}/h · ${money(totals.costPerMonth)}/month`,
    ],
  ];
  if (jobs.enqueuedRate > 0 || jobs.inSystem > 0) {
    rows.push(
      ["Jobs enqueued", rate(jobs.enqueuedRate)],
      ["Jobs completed", rate(jobs.completedRate)],
      ["Job errors", rate(jobs.errorRate)],
      ["Jobs waiting", jobs.inSystem.toFixed(1)],
      ["Oldest message", ms(jobs.oldestMessageAgeMs)],
    );
  }
  const t = frame.timing;
  return (
    <div className="totals">
      <h2>System</h2>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <p className="timing">
        {t.ticks === 0
          ? "Worker idle."
          : `Worker: ${t.ticks} tick${t.ticks === 1 ? "" : "s"} last frame, mean ${t.meanTickMs.toFixed(3)} ms, max ${t.maxTickMs.toFixed(3)} ms per tick`}
      </p>
    </div>
  );
}
