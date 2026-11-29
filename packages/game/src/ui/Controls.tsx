import { send, useUi } from "../store";
import { SPEEDS } from "../worker-api";
import { clock } from "./format";

export function Controls() {
  const frame = useUi((s) => s.frame);
  if (frame === null) return null;
  const { playing, speed, finished } = frame;
  return (
    <div className="controls">
      <button
        type="button"
        disabled={finished}
        onClick={() => send((api) => (playing ? api.pause() : api.play()))}
      >
        {playing ? "Pause" : "Play"}
      </button>
      <button
        type="button"
        disabled={finished}
        onClick={() => send((api) => api.step())}
      >
        Step
      </button>
      <span className="speeds" role="group" aria-label="Speed">
        {SPEEDS.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={s === speed}
            onClick={() => send((api) => api.setSpeed(s))}
          >
            {s}×
          </button>
        ))}
      </span>
      <button type="button" onClick={() => send((api) => api.restart())}>
        Restart
      </button>
      <span className="time">
        {clock(frame.timeSeconds)}
        {/* A run that keeps going has no end to count towards. */}
        {!frame.keepRunning && (
          <> / {clock(frame.scenario.durationSeconds)}</>
        )}{" "}
        · tick {frame.tick}
      </span>
    </div>
  );
}
