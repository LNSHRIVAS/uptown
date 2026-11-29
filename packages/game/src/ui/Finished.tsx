import { send, useUi } from "../store";

export function Finished() {
  const finished = useUi((s) => s.frame?.finished ?? false);
  if (!finished) return null;
  return (
    <div className="finished" role="status">
      <strong>Finished.</strong>
      <button type="button" onClick={() => send((api) => api.restart())}>
        Restart
      </button>
      <button type="button" onClick={() => send((api) => api.keepRunning())}>
        Keep running
      </button>
    </div>
  );
}
