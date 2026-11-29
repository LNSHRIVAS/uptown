// The CDN and message-queue example scenarios tell the stories their
// descriptions tell.

import withCdn from "@uptown/content/scenarios/cdn-static-with-cdn.json";
import noCdn from "@uptown/content/scenarios/cdn-static-no-cdn.json";
import uploadsQueue from "@uptown/content/scenarios/uploads-queue.json";
import uploadsSync from "@uptown/content/scenarios/uploads-sync.json";
import uploadsRackTimeout from "@uptown/content/scenarios/uploads-sync-rack-timeout.json";
import { describe, expect, it } from "vitest";
import { hasJobs, reportHeader, reportRow } from "./report";
import { parseScenario, runScenario } from "./scenario";
import type { NodeMetrics, Snapshot } from "./types";

function secondsOf(json: unknown): Snapshot[] {
  const seconds: Snapshot[] = [];
  runScenario(parseScenario(json), (s) => seconds.push(s));
  return seconds;
}

const at = (seconds: Snapshot[], t: number) => seconds[t - 1]!;
const node = (s: Snapshot, id: string): NodeMetrics =>
  s.nodes.find((n) => n.nodeId === id)!;
const between = (seconds: Snapshot[], from: number, to: number) =>
  seconds.slice(from - 1, to);

describe("static-heavy noticeboard, with and without a CDN", () => {
  const without = secondsOf(noCdn);
  const behind = secondsOf(withCdn);

  it("stays at town scale", () => {
    for (const json of [noCdn, withCdn]) {
      const scenario = parseScenario(json);
      for (const n of scenario.topology.nodes) {
        if (n.spec.id === "server") expect(n.instances).toBeLessThanOrEqual(5);
      }
    }
    const peak = Math.max(...without.map((s) => s.totals.offeredRate));
    expect(peak).toBeGreaterThan(100);
    expect(peak).toBeLessThan(300);
  });

  it("without a CDN, the static files push the app server past saturation", () => {
    expect(node(at(without, 1), "app").utilization).toBeLessThan(0.6);
    const rush = between(without, 90, 180);
    for (const s of rush) {
      expect(node(s, "app").utilization).toBeGreaterThan(1.1);
      expect(s.totals.errorFraction).toBeGreaterThan(0.1);
    }
  });

  it("with a CDN, the edge answers most files and the app stays clear", () => {
    for (const s of between(behind, 1, 180)) {
      expect(node(s, "app").utilization).toBeLessThan(0.75);
      expect(s.totals.errorRate).toBeLessThan(1e-6);
    }
    const s = at(behind, 180);
    const cdn = node(s, "cdn");
    expect(cdn.completedRate / cdn.arrivalRate).toBeCloseTo(0.95, 6);
    expect(s.totals.p99Ms).toBeLessThan(500);
  });

  it("costs far more than a dyno at town scale: CloudFront bills per request", () => {
    const cdnCost = node(at(behind, 180), "cdn").costPerHour;
    const appCost = node(at(behind, 180), "app").costPerHour;
    expect(cdnCost).toBeGreaterThan(10 * appCost);
  });
});

describe("festival photo uploads, synchronous or through a queue", () => {
  const sync = secondsOf(uploadsSync);
  const queued = secondsOf(uploadsQueue);
  const reads = 15; // the browsing client's rate

  it("stays at town scale", () => {
    for (const json of [uploadsSync, uploadsQueue]) {
      for (const n of parseScenario(json).topology.nodes) {
        if (n.spec.id === "server") expect(n.instances).toBeLessThanOrEqual(5);
      }
    }
    expect(Math.max(...sync.map((s) => s.totals.offeredRate))).toBeLessThan(
      100,
    );
  });

  it("resized synchronously, the burst takes down browsing too", () => {
    expect(at(sync, 20).totals.errorRate).toBeLessThan(1e-6);
    const worst = between(sync, 60, 110);
    for (const s of worst) {
      // Fewer requests succeed than the browsing alone sends.
      expect(s.totals.throughput).toBeLessThan(reads / 2);
      expect(s.totals.errorFraction).toBeGreaterThan(0.5);
    }
  });

  it("resized synchronously, the resizers stay busy with wasted work for citizens who already got an error", () => {
    for (const s of between(sync, 60, 90)) {
      const r = node(s, "resizer");
      expect(r.utilization).toBeGreaterThan(0.8);
      expect(r.wastedRate).toBeGreaterThan(
        0.5 * r.servedRate + 0.5 * r.wastedRate,
      );
      expect(s.totals.throughput).toBeLessThan(0.5);
    }
  });

  it("with rack-timeout dropping stale requests, the site recovers sooner", () => {
    const rack = secondsOf(uploadsRackTimeout);
    const scenario = parseScenario(uploadsRackTimeout);
    expect(
      scenario.topology.nodes.find((n) => n.id === "app")?.spec
        .dropStaleRequests,
    ).toBe(true);
    const calmAfter = (seconds: Snapshot[]) =>
      seconds.findIndex(
        (s, i) =>
          i >= 100 &&
          s.totals.errorFraction < 0.01 &&
          node(s, "app").queueDepth < 1,
      ) + 1;
    const errorsStop = (seconds: Snapshot[]) =>
      seconds.findIndex((s, i) => i >= 100 && s.totals.errorFraction < 0.01) +
      1;
    expect(errorsStop(rack)).toBeLessThan(errorsStop(sync) - 15);
    expect(calmAfter(rack)).toBeLessThan(calmAfter(sync) - 30);
    // The app's queue never holds more than the timeout's worth of work.
    const peakRack = Math.max(...rack.map((s) => node(s, "app").queueDepth));
    const peakSync = Math.max(...sync.map((s) => node(s, "app").queueDepth));
    expect(peakRack).toBeLessThan(peakSync);
  });

  it("through a queue, the burst only grows the backlog", () => {
    for (const s of queued) {
      expect(s.totals.errorRate).toBeLessThan(1e-6);
      expect(s.totals.jobs.errorRate).toBeLessThan(1e-3);
      expect(node(s, "resizer").p99Ms).toBeLessThan(20_000);
      expect(s.totals.p99Ms).toBeLessThan(500);
    }
    const backlog = queued.map((s) => node(s, "photos").queueDepth);
    const peak = Math.max(...backlog);
    expect(peak).toBeGreaterThan(800);
    expect(peak).toBeLessThan(1_200);
    // The resizers work flat out while there is a backlog.
    expect(node(at(queued, 200), "resizer").utilization).toBeGreaterThan(0.9);
    // And catch up before the end.
    expect(backlog.at(-1)).toBeLessThan(5);
    const ages = queued.map((s) => node(s, "photos").oldestMessageAgeMs);
    expect(Math.max(...ages)).toBeGreaterThan(200_000);
    expect(ages.at(-1)).toBeLessThan(5_000);
  });

  it("through a queue, an upload answers as fast as before the burst", () => {
    expect(node(at(queued, 60), "app").p99Ms).toBeLessThan(
      2 * node(at(queued, 20), "app").p99Ms!,
    );
  });

  it("prints the job columns", () => {
    const scenario = parseScenario(uploadsQueue);
    expect(hasJobs(scenario.topology)).toBe(true);
    expect(hasJobs(parseScenario(uploadsSync).topology)).toBe(false);
    const header = reportHeader(scenario.topology).split("\n");
    expect(header[1]).toContain("backlog");
    expect(header[1]).toContain("age s");
    expect(reportRow(at(queued, 120), true).length).toBe(header[1]!.length);
  });
});
