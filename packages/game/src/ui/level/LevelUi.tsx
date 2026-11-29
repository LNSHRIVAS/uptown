// A level's floating UI: the citizen's request card, the day's bar (clock,
// speed, goals, "Open the shop"), the chat from the citizen, the phone
// when it rings, the results with the postmortem and the lesson, and the
// lesson book. Everything shown comes from the worker's frames
// (frame.level); the pure mappings are in levelView.ts.
import { useEffect, useRef, useState } from "react";
import { send, useUi } from "../../store";
import { SPEEDS, type LevelResult } from "../../worker-api";
import {
  closeBuild,
  currentDesign,
  openBuild,
  startLevelBuild,
  useBuild,
} from "../builder/buildStore";
import { earnLesson, useBook } from "./lessonBook";
import {
  complaintsNote,
  goalChips,
  phoneShareLeft,
  recentChats,
  rushBand,
} from "./levelView";
import { Portrait } from "./Portrait";

/** How many chat messages stay on screen. */
const CHATS_SHOWN = 3;

/** The level's state now, or null in the sandbox. */
function useLevel() {
  const info = useUi((s) => s.level);
  const level = useUi((s) => s.frame?.level ?? null);
  return info !== null && level !== null && level.id === info.id
    ? { info, level }
    : null;
}

/** Starts building: into the data center, the drawer open on the empty room. */
function letsBuild(): void {
  const info = useUi.getState().level;
  if (info === null) return;
  send(async (api) => {
    await api.startBuilding();
    const design = currentDesign() ?? (await api.newDesign(info.service));
    startLevelBuild(design, info.cards);
  });
  const ui = useUi.getState();
  ui.setHintDone(true);
  if (ui.view === "town") ui.setView("entering");
}

/** Opens the shop: the day starts, and the camera goes back out to the town. */
function openShop(): void {
  send((api) => api.openShop());
  closeBuild();
  const ui = useUi.getState();
  if (ui.view === "datacenter") ui.setView("leaving");
}

/** Back into the data center with the drawer open, to change the design. */
function changeDesign(): void {
  const ui = useUi.getState();
  if (ui.view === "town") ui.setView("entering");
  openBuild();
}

/** Everything a level shows. */
export function LevelUi() {
  const state = useLevel();
  if (state === null) return null;
  const { phase } = state.level;
  return <LevelParts phase={phase} />;
}

function LevelParts({ phase }: { readonly phase: string }) {
  const building = useBuild((s) => s.active);
  return (
    <>
      {phase === "briefing" && <RequestCard />}
      {phase !== "briefing" && <LevelBar />}
      {phase !== "briefing" && !building && <ChatFeed />}
      <PhoneCard />
      {(phase === "won" || phase === "lost") && <Results />}
      <GrumbleNote />
    </>
  );
}

/** The citizen's message: what they need, in plain words, and the budget. */
function RequestCard() {
  const info = useUi((s) => s.level)!;
  return (
    <div className="level-modal" role="dialog" aria-labelledby="request-title">
      <article className="request-card">
        <header>
          <Portrait
            id={info.citizen.portrait}
            size={72}
            label={info.citizen.name}
          />
          <div>
            <small className="level-tag">Level {info.number}</small>
            <h2 id="request-title">{info.title}</h2>
            <p className="from">
              A message from <strong>{info.citizen.name}</strong>,{" "}
              {info.citizen.role}
            </p>
          </div>
        </header>
        <div className="letter">
          <p className="greeting">{info.request.greeting}</p>
          {info.request.body.map((p) => (
            <p key={p}>{p}</p>
          ))}
          <ul className="needs">
            {info.needs.map((n) => (
              <li key={n.id} data-need={n.id}>
                <strong>{n.text}</strong>
                <span>{n.detail}</span>
              </li>
            ))}
          </ul>
          <p className="signoff">{info.request.signoff}</p>
        </div>
        <dl className="terms">
          <div>
            <dt>Budget</dt>
            <dd>${info.budgetPerMonth} a month</dd>
          </div>
          <div>
            <dt>Quick means</dt>
            <dd>p99 under {info.p99GoalMs} ms</dd>
          </div>
          <div>
            <dt>Survive</dt>
            <dd>
              the lunch rush, {info.rushFrom} to {info.until}
            </dd>
          </div>
        </dl>
        <footer>
          <small>You can use app servers, databases and caches.</small>
          <button type="button" className="primary" onClick={letsBuild}>
            Let&rsquo;s build it
          </button>
        </footer>
      </article>
    </div>
  );
}

/** The day's bar under the HUD: the clock, speed, goals, and "Open the shop". */
function LevelBar() {
  const { info, level } = useLevel()!;
  const speed = useUi((s) => s.frame?.speed ?? 1);
  const playing = useUi((s) => s.frame?.playing ?? false);
  const runs = useBuild((s) => s.report?.runs ?? false);
  const band = rushBand(info);
  const closed = level.phase === "building";
  return (
    <div className="level-bar" role="status" aria-label="The day">
      <div className="clock" data-closed={closed}>
        <span className="clock-time">{level.clock.label}</span>
        <span className="clock-period">
          {closed ? "Shop closed" : (level.clock.period ?? "Quiet")}
        </span>
        <span className="day" aria-hidden="true">
          <span
            className="day-rush"
            style={{
              left: `${band.from * 100}%`,
              width: `${(band.to - band.from) * 100}%`,
            }}
          />
          <span
            className="day-now"
            style={{ left: `${level.clock.dayProgress * 100}%` }}
          />
        </span>
      </div>
      {closed ? (
        <button
          type="button"
          className="primary open-shop"
          disabled={!runs}
          title={
            runs
              ? `Opens the shop at ${info.opensAt}: the town's day begins`
              : "Connect the door to something that answers first"
          }
          onClick={openShop}
        >
          Open the shop
        </button>
      ) : (
        <>
          <div className="speeds" role="group" aria-label="Speed">
            <button
              type="button"
              aria-pressed={!playing}
              aria-label="Pause"
              title="Pause"
              disabled={level.phase !== "open"}
              onClick={() => send((api) => api.pause())}
            >
              ❚❚
            </button>
            {SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={playing && s === speed}
                onClick={() =>
                  send(async (api) => {
                    await api.setSpeed(s);
                    await api.play();
                  })
                }
              >
                {s}×
              </button>
            ))}
          </div>
          <ul className="goals">
            {goalChips(level.goals).map((c) => (
              <li key={c.id} data-state={c.state} title={c.title}>
                <span>{c.label}</span> {c.value}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** The citizen's chat messages, newest at the bottom. */
function ChatFeed() {
  const { info, level } = useLevel()!;
  const chats = recentChats(level.chats, CHATS_SHOWN);
  if (chats.length === 0) return null;
  return (
    <ol
      className="chat-feed"
      aria-label={`Messages from ${info.citizen.name}`}
      aria-live="polite"
    >
      {chats.map((m) => (
        <li key={m.id} className="chat" data-tone={m.tone}>
          <Portrait id={info.citizen.portrait} size={30} label="" />
          <div>
            <header>
              <strong>{info.citizen.name}</strong> <time>{m.at}</time>
            </header>
            <p>{m.text}</p>
            {complaintsNote(m) !== null && <small>{complaintsNote(m)}</small>}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** The phone, ringing with a timer while errors are high. */
function PhoneCard() {
  const state = useLevel();
  const answered = useUi((s) => s.answeredCall);
  const call = state?.level.phone ?? null;
  if (state === null || call === null || call.state !== "ringing") return null;
  const isAnswered = answered === call.id;
  const left = phoneShareLeft(call);
  return (
    <aside className="phone" role="alert" data-answered={isAnswered}>
      <div className="phone-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="28" height="28">
          <path
            d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.6a1 1 0 0 1-.25 1z"
            fill="currentColor"
          />
        </svg>
      </div>
      <div className="phone-body">
        <header>
          <Portrait id={state.info.citizen.portrait} size={34} label="" />
          <div>
            <strong>{state.info.citizen.name} is calling</strong>
            <small>
              Fix it by {call.deadline}, or online orders close for the day
            </small>
          </div>
        </header>
        {isAnswered ? (
          <p className="phone-words">&ldquo;{call.text}&rdquo;</p>
        ) : (
          <button
            type="button"
            className="answer"
            onClick={() => useUi.setState({ answeredCall: call.id })}
          >
            Answer
          </button>
        )}
        <div
          className="phone-timer"
          role="progressbar"
          aria-label="Time left"
          aria-valuemin={0}
          aria-valuemax={call.timerSeconds}
          aria-valuenow={call.secondsLeft}
        >
          <span style={{ width: `${left * 100}%` }} />
        </div>
      </div>
    </aside>
  );
}

/** A grumble from the crowd, shown in the data center (the town draws its own over the bakery). */
function GrumbleNote() {
  const grumble = useUi((s) => s.frame?.level?.grumble ?? null);
  const view = useUi((s) => s.view);
  if (grumble === null || view === "town") return null;
  return (
    <p className="grumble-note" key={grumble.id}>
      <span aria-hidden="true">💬</span> &ldquo;{grumble.text}&rdquo;
      {grumble.count > 1 && <small> and others</small>}
    </p>
  );
}

/** The verdict, the postmortem and the lesson; the lesson goes into the book. */
function Results() {
  const { info, level } = useLevel()!;
  const result = level.result;
  const [hidden, setHidden] = useState(false);
  const saved = useRef<string | null>(null);
  useEffect(() => {
    if (result === null) return;
    const key = `${result.lesson.id}:${result.won}`;
    if (saved.current === key) return;
    saved.current = key;
    earnLesson({
      lesson: result.lesson,
      level: info.title,
      won: result.won,
      earned: new Date().toISOString().slice(0, 10),
    });
  }, [result, info.title]);
  if (result === null || hidden) return null;
  return (
    <div className="level-modal" role="dialog" aria-labelledby="result-title">
      <article className="results" data-won={result.won}>
        <header>
          <Portrait
            id={info.citizen.portrait}
            size={56}
            label={info.citizen.name}
          />
          <div>
            <small className="level-tag">
              Level {info.number} · {result.won ? "Done" : "Not yet"}
            </small>
            <h2 id="result-title">{result.headline}</h2>
          </div>
        </header>
        <ul className="result-goals">
          {result.goals.map((g) => (
            <li key={g.label} data-met={g.met}>
              <span aria-hidden="true">{g.met ? "✓" : "✗"}</span>
              <div>
                <strong>{g.label}</strong>
                <small>{g.detail}</small>
              </div>
            </li>
          ))}
        </ul>
        <Postmortem result={result} />
        <LessonCard result={result} />
        <footer>
          {result.won && (
            <button
              type="button"
              onClick={() => {
                setHidden(true);
                send((api) => api.keepRunning());
              }}
            >
              Watch the evening
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setHidden(true);
              changeDesign();
            }}
          >
            Change the design
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              setHidden(true);
              useUi.setState({ answeredCall: null });
              send((api) => api.retryDay());
            }}
          >
            {result.won ? "Play the day again" : "Try the day again"}
          </button>
        </footer>
      </article>
    </div>
  );
}

function Postmortem({ result }: { readonly result: LevelResult }) {
  return (
    <section className="postmortem" aria-label="Postmortem">
      <h3>Postmortem</h3>
      <ol className="timeline">
        {result.timeline.map((e, i) => (
          <li key={i} data-tone={e.tone}>
            <time>{e.at}</time> <span>{e.text}</span>
          </li>
        ))}
      </ol>
      <h4>{result.won ? "Why it held" : "What went wrong"}</h4>
      <p>{result.cause}</p>
      <h4>What helped</h4>
      {result.helped.length > 0 ? (
        <ul className="helped">
          {result.helped.map((h) => (
            <li key={h}>{h}</li>
          ))}
        </ul>
      ) : (
        <p className="muted">
          Nothing you changed during the day turned it around.
        </p>
      )}
    </section>
  );
}

function LessonCard({ result }: { readonly result: LevelResult }) {
  const { lesson } = result;
  return (
    <section className="lesson-card" aria-label="Lesson">
      <small className="lesson-kicker">
        Lesson · saved to your lesson book
      </small>
      <h3>{lesson.concept}</h3>
      <p className="lesson-title">{lesson.title}</p>
      {lesson.body.map((p) => (
        <p key={p}>{p}</p>
      ))}
      <small className="lesson-source">Source: {lesson.source}</small>
    </section>
  );
}

/** The lesson book's button, by the brand. */
export function LessonBookButton() {
  const count = useBook((s) => s.entries.length);
  return (
    <button
      type="button"
      className="book-open"
      onClick={() => useUi.setState({ lessonBookOpen: true })}
      title="Your lesson book"
    >
      <span aria-hidden="true">📖</span> Lessons{count > 0 && ` (${count})`}
    </button>
  );
}

/** Every lesson earned so far. */
export function LessonBook() {
  const open = useUi((s) => s.lessonBookOpen);
  const entries = useBook((s) => s.entries);
  if (!open) return null;
  const close = () => useUi.setState({ lessonBookOpen: false });
  return (
    <div
      className="level-modal"
      role="dialog"
      aria-labelledby="book-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <article className="lesson-book">
        <header>
          <h2 id="book-title">Lesson book</h2>
          <button
            type="button"
            className="close"
            aria-label="Close"
            onClick={close}
          >
            ×
          </button>
        </header>
        {entries.length === 0 ? (
          <p className="muted">
            Play a day in town: every postmortem ends with a lesson, and it
            lands here.
          </p>
        ) : (
          <ol>
            {entries.map((e) => (
              <li key={e.lesson.id} className="lesson-card">
                <small className="lesson-kicker">
                  {e.level} · {e.earned}
                </small>
                <h3>{e.lesson.concept}</h3>
                <p className="lesson-title">{e.lesson.title}</p>
                {e.lesson.body.map((p) => (
                  <p key={p}>{p}</p>
                ))}
                <small className="lesson-source">
                  Source: {e.lesson.source}
                </small>
              </li>
            ))}
          </ol>
        )}
      </article>
    </div>
  );
}
