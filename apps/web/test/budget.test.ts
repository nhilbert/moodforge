import { describe, expect, it } from "vitest";
import { leftAfter } from "../src/ui/budget";

describe("the month's credits in a question before generating", () => {
  it("says what is left afterwards", () => expect(leftAfter({ cap: 60_000, left: 60_000 }, 54_427)).toBe("5,573 of 60,000 credits are left this month afterwards."));
  it("warns when it is more than is left", () => expect(leftAfter({ cap: 60_000, left: 1_000 }, 1_001)).toMatch(/more than the 1,000 of 60,000 .* refuse/));
  it("says nothing without a monthly budget", () => expect(leftAfter({ cap: 0, left: null as never }, 5)).toBe(""));
});
