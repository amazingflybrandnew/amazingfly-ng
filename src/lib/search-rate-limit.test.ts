import { beforeEach, describe, expect, test } from "bun:test";

import { isOverLimit, resetSearchLimits, SEARCH_LIMITS } from "./search-rate-limit.server";

describe("search rate limit", () => {
  beforeEach(() => resetSearchLimits());

  test("allows up to the limit, then blocks the same visitor", () => {
    const limit = SEARCH_LIMITS["hotel-search"];
    const now = 1_000_000;
    for (let i = 0; i < limit; i++) {
      expect(isOverLimit("hotel-search", "1.2.3.4", now + i)).toBe(false);
    }
    expect(isOverLimit("hotel-search", "1.2.3.4", now + limit)).toBe(true);
  });

  test("other visitors and other endpoints are counted separately", () => {
    const limit = SEARCH_LIMITS["hotel-search"];
    for (let i = 0; i < limit; i++) isOverLimit("hotel-search", "1.2.3.4", 5_000 + i);
    expect(isOverLimit("hotel-search", "5.6.7.8", 6_000)).toBe(false);
    expect(isOverLimit("flight-search", "1.2.3.4", 6_000)).toBe(false);
  });

  test("the visitor can search again after a minute", () => {
    const limit = SEARCH_LIMITS["flight-search"];
    for (let i = 0; i < limit; i++) isOverLimit("flight-search", "9.9.9.9", 10_000);
    expect(isOverLimit("flight-search", "9.9.9.9", 10_001)).toBe(true);
    expect(isOverLimit("flight-search", "9.9.9.9", 70_001)).toBe(false);
  });
});
