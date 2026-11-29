import { useUi } from "../store";

/** Render quality: low draws fewer citizens, no tilt-shift and simpler shadows. */
export function QualityPicker() {
  const quality = useUi((s) => s.quality);
  const reduced = useUi((s) => s.reducedMotion);
  return (
    <div className="quality">
      <span role="group" aria-label="Quality" className="speeds">
        Quality{" "}
        {(["high", "low"] as const).map((q) => (
          <button
            key={q}
            type="button"
            aria-pressed={q === quality}
            onClick={() => useUi.getState().setQuality(q)}
          >
            {q === "high" ? "High" : "Low"}
          </button>
        ))}
      </span>
      {reduced && (
        <small>
          Reduced motion is on: no bobbing, swaying or camera flights.
        </small>
      )}
    </div>
  );
}
