// The system HUD over the scene: success rate, p50/p99 and cost per month,
// each rolling smoothly to its new value (ui/hud.ts). The numbers are
// written straight into the DOM once per animation frame, so the rolling
// costs no React renders.
import { useEffect, useRef } from "react";
import { useUi } from "../store";
import { theme } from "../scene/theme";
import { hudFormat, hudSnap, hudValues, roll, type HudValues } from "./hud";

const TILES: readonly {
  readonly key: keyof HudValues;
  readonly label: string;
  readonly format: (x: number | null) => string;
}[] = [
  { key: "successRate", label: "Success", format: hudFormat.successRate },
  { key: "p50Ms", label: "p50", format: hudFormat.latency },
  { key: "p99Ms", label: "p99", format: hudFormat.latency },
  { key: "costPerMonth", label: "Cost / month", format: hudFormat.money },
];

export function Hud() {
  const cells = useRef<Partial<Record<keyof HudValues, HTMLElement | null>>>(
    {},
  );
  useEffect(() => {
    const shown: Record<keyof HudValues, number | null> = {
      successRate: null,
      p50Ms: null,
      p99Ms: null,
      costPerMonth: null,
    };
    let last = performance.now();
    let id = 0;
    const tick = (now: number) => {
      const dt = Math.min(now - last, 100);
      last = now;
      const target = hudValues(useUi.getState().frame?.snapshot?.totals);
      for (const { key, format } of TILES) {
        shown[key] = roll(
          shown[key],
          target[key],
          dt,
          theme.timings.hudRollMs,
          hudSnap[key],
        );
        const el = cells.current[key];
        const text = format(shown[key]);
        if (el && el.textContent !== text) el.textContent = text;
        if (el) {
          el.dataset["state"] =
            key === "successRate" && shown[key] !== null && shown[key] < 0.99
              ? "bad"
              : "";
        }
      }
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, []);
  return (
    <div className="hud" role="status" aria-label="System">
      {TILES.map(({ key, label }) => (
        <div key={key} className="hud-tile">
          <span className="hud-label">{label}</span>
          <span
            className="hud-value"
            ref={(el) => {
              cells.current[key] = el;
            }}
          >
            —
          </span>
        </div>
      ))}
    </div>
  );
}
