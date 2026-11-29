import { describe, expect, it } from "vitest";
import { easeInOut, poseAt, roofLift } from "./transition";
import { townTheme } from "./townTheme";

describe("the zoom into the data center", () => {
  it("eases in and out", () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
    expect(easeInOut(0.5)).toBeCloseTo(0.5);
    expect(easeInOut(0.1)).toBeLessThan(0.1);
    expect(easeInOut(0.9)).toBeGreaterThan(0.9);
    expect(easeInOut(-1)).toBe(0);
    expect(easeInOut(2)).toBe(1);
  });

  it("moves the camera to the building and zooms geometrically", () => {
    const a = { x: 0, z: 0, zoom: 40 };
    const b = { x: 4, z: 2, zoom: 160 };
    expect(poseAt(a, b, 0)).toEqual(a);
    expect(poseAt(a, b, 1)).toEqual(b);
    expect(poseAt(a, b, 0.5).zoom).toBeCloseTo(80);
    expect(poseAt(a, b, 0.5).x).toBeCloseTo(2);
  });

  it("lifts the roof only once the camera is well on its way", () => {
    expect(roofLift(0)).toBe(0);
    expect(roofLift(townTheme.camera.roofLiftFrom)).toBe(0);
    expect(roofLift(0.7)).toBeGreaterThan(0);
    expect(roofLift(1)).toBe(1);
  });
});
