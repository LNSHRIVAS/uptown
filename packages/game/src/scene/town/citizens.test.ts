import { describe, expect, it } from "vitest";
import {
  citizenLook,
  emptyCitizens,
  hash01,
  iconPhase,
  stepCitizens,
  tailDistance,
  walkerPose,
  type CitizenState,
  type ServiceInput,
} from "./citizens";
import { bakeryDistrict, pathLength } from "./townLayout";
import { townTheme } from "./townTheme";

const town = bakeryDistrict();

/** Runs the walkers for `seconds` at 60 fps; returns the state and what happened. */
function run(
  input: ServiceInput,
  seconds: number,
  max = 500,
  start?: CitizenState,
) {
  let s = start ?? emptyCitizens(1);
  const dt = 1 / 60;
  let clouds = 0;
  let happy = 0;
  const seen = new Set<number>();
  for (let f = 0; f < seconds * 60; f++) {
    s = stepCitizens(s, [input], town, dt, f * dt * 1000, max);
    for (const w of s.walkers) {
      if (seen.has(w.id) || w.icon === null) continue;
      if (w.icon === "cloud") {
        clouds++;
        seen.add(w.id);
      } else if (w.dir === -1) {
        happy++;
        seen.add(w.id);
      }
    }
  }
  return { state: s, clouds, happy };
}

const calm: ServiceInput = {
  walkersPerSecond: 1,
  errorShare: 0,
  crowd: 0,
  icon: "heart",
};

describe("hash01", () => {
  it("is deterministic and spread over [0, 1)", () => {
    expect(hash01(7, 3)).toBe(hash01(7, 3));
    expect(hash01(7, 3)).not.toBe(hash01(8, 3));
    let sum = 0;
    for (let n = 0; n < 5000; n++) {
      const u = hash01(n, 1);
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThan(1);
      sum += u;
    }
    expect(sum / 5000).toBeCloseTo(0.5, 1);
  });
});

describe("citizenLook", () => {
  it("varies sizes, clothes and accessories, fixed per citizen", () => {
    const looks = Array.from({ length: 400 }, (_, k) => citizenLook(k + 1));
    expect(citizenLook(5)).toEqual(citizenLook(5));
    const hats = looks.filter((l) => l.hat !== null).length / looks.length;
    const bags = looks.filter((l) => l.bag !== null).length / looks.length;
    expect(hats).toBeCloseTo(townTheme.citizens.hatShare, 1);
    expect(bags).toBeCloseTo(townTheme.citizens.bagShare, 1);
    expect(new Set(looks.map((l) => l.clothes)).size).toBe(
      townTheme.citizens.clothes.length,
    );
    const speeds = looks.map((l) => l.speed);
    expect(Math.max(...speeds) / Math.min(...speeds)).toBeGreaterThan(1.3);
    for (const l of looks) {
      expect(l.height).toBeGreaterThan(0.7);
      expect(l.height).toBeLessThan(1.3);
    }
  });
});

describe("stepCitizens", () => {
  it("sends citizens out at the walker rate", () => {
    const { state } = run(calm, 5);
    // ~5 out (and a few back out of the shop's door).
    const out = state.walkers.filter((w) => w.dir === 1).length;
    expect(out).toBeGreaterThanOrEqual(4);
    expect(out).toBeLessThanOrEqual(6);
    const busier = run(
      { ...calm, walkersPerSecond: 2 },
      5,
    ).state.walkers.filter((w) => w.dir === 1).length;
    expect(busier).toBeGreaterThan(out);
  });

  it("holds still while paused", () => {
    const { state } = run(calm, 3);
    expect(stepCitizens(state, [calm], town, 0, 0, 500)).toBe(state);
  });

  it("brings citizens home happy when nothing fails", () => {
    const { clouds, happy } = run(calm, 30);
    expect(clouds).toBe(0);
    expect(happy).toBeGreaterThan(20);
  });

  it("turns citizens around under a storm cloud in the share that fails", () => {
    const failing = { ...calm, walkersPerSecond: 2, errorShare: 0.3 };
    const { clouds } = run(failing, 60);
    // Of the ~120 sent out, those that reached the bakery: ~30% turn back.
    const reached = clouds / 0.3;
    expect(reached).toBeGreaterThan(40);
    expect(clouds).toBeGreaterThan(10);
    // Everyone fails: no one walks out of the door happy.
    const all = run({ ...calm, errorShare: 1 }, 40);
    expect(all.happy).toBe(0);
    expect(all.clouds).toBeGreaterThan(10);
  });

  it("stops arriving citizens at the crowd's tail, further out for a bigger crowd", () => {
    expect(tailDistance(town, 0, 8)).toBeGreaterThan(tailDistance(town, 0, 0));
    const big = { ...calm, crowd: 8 };
    const { state } = run(big, 40);
    const len = pathLength(
      town.routes.get(state.walkers.find((w) => w.dir === 1)!.route)!,
    );
    for (const w of state.walkers.filter((w) => w.dir === 1))
      expect(w.d).toBeLessThanOrEqual(len - tailDistance(town, 0, 8) + 1e-9);
  });

  it("never draws more citizens than the cap, crowd included", () => {
    const { state } = run({ ...calm, walkersPerSecond: 3, crowd: 10 }, 30, 25);
    expect(state.walkers.length).toBeLessThanOrEqual(25 - 10);
  });

  it("is deterministic", () => {
    const a = run({ ...calm, errorShare: 0.4 }, 20).state;
    const b = run({ ...calm, errorShare: 0.4 }, 20).state;
    expect(a).toEqual(b);
  });
});

describe("walkerPose and iconPhase", () => {
  it("bobs while walking, not with reduced motion", () => {
    const { state } = run(calm, 4);
    const w = state.walkers[0]!;
    const bobs = [0, 80, 160, 240].map(
      (ms) => walkerPose(w, town, ms, false).bob,
    );
    expect(Math.max(...bobs)).toBeGreaterThan(0);
    expect(Math.max(...bobs)).toBeLessThanOrEqual(townTheme.citizens.bobHeight);
    expect(walkerPose(w, town, 80, true).bob).toBe(0);
  });

  it("pops an icon in, floats it up and fades it out", () => {
    expect(iconPhase("heart", 0, -1).scale).toBe(0);
    expect(iconPhase("heart", 0, 400).scale).toBe(1);
    expect(iconPhase("heart", 0, 1000).rise).toBeGreaterThan(
      iconPhase("heart", 0, 400).rise,
    );
    expect(iconPhase("heart", 0, townTheme.outcomes.iconLifeMs).scale).toBe(0);
    // A cloud stays over the citizen's head longer, without rising.
    expect(
      iconPhase("cloud", 0, townTheme.outcomes.iconLifeMs).scale,
    ).toBeGreaterThan(0);
    expect(iconPhase("cloud", 0, 1000).rise).toBe(0);
  });
});
