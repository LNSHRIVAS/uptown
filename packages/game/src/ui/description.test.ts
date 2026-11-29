import { describe, expect, it } from "vitest";
import { splitDescription } from "./description";

describe("splitDescription", () => {
  it("keeps the first sentence and the rest apart", () => {
    expect(
      splitDescription("One thing happens. Then another. And more."),
    ).toEqual({
      first: "One thing happens.",
      rest: "Then another. And more.",
    });
  });

  it("does not end a sentence at an abbreviation or a decimal", () => {
    const s = splitDescription(
      "A scan takes ~1.5 ms, e.g. the orders table. Next.",
    );
    expect(s.first).toBe("A scan takes ~1.5 ms, e.g. the orders table.");
    expect(s.rest).toBe("Next.");
  });

  it("keeps a lead-in before a colon in the first sentence", () => {
    expect(
      splitDescription("The bakery's site: a load balancer. More.").first,
    ).toBe("The bakery's site: a load balancer.");
  });

  it("returns a single sentence whole", () => {
    expect(splitDescription("Just one.")).toEqual({
      first: "Just one.",
      rest: "",
    });
    expect(splitDescription("")).toEqual({ first: "", rest: "" });
  });
});
