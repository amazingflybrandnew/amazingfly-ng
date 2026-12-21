import { describe, expect, test } from "bun:test";

import { SESSION_LIMITS, checkSessionAge, signedInAtMs } from "./auth.server";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const now = Date.UTC(2026, 11, 21, 12, 0, 0);

function tokenWith(payload: Record<string, unknown>) {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${enc({ alg: "HS256" })}.${enc(payload)}.sig`;
}

describe("signedInAtMs", () => {
  test("reads the earliest amr timestamp", () => {
    const t = tokenWith({ amr: [{ method: "password", timestamp: 1_700_000_100 }, { method: "otp", timestamp: 1_700_000_000 }] });
    expect(signedInAtMs(t)).toBe(1_700_000_000_000);
  });
  test("returns null without amr or for junk", () => {
    expect(signedInAtMs(tokenWith({ sub: "x" }))).toBeNull();
    expect(signedInAtMs("not-a-token")).toBeNull();
  });
});

describe("checkSessionAge", () => {
  test("fresh session is fine", () => {
    expect(checkSessionAge(now - HOUR, now - 60_000, now)).toBe("ok");
  });
  test("staff limits apply past 2 hours idle or 12 hours old", () => {
    expect(checkSessionAge(now - HOUR, now - 2 * HOUR - 1, now)).toBe("staff");
    expect(checkSessionAge(now - 12 * HOUR - 1, now, now)).toBe("staff");
  });
  test("everyone is signed out past 7 days idle or 30 days old", () => {
    expect(checkSessionAge(now - DAY, now - 7 * DAY - 1, now)).toBe("expired");
    expect(checkSessionAge(now - 30 * DAY - 1, now, now)).toBe("expired");
  });
  test("customer at 6 days idle, 29 days old is still signed in (as a customer)", () => {
    expect(checkSessionAge(now - 29 * DAY, now - 6 * DAY, now)).toBe("staff");
  });
  test("limits are as agreed", () => {
    expect(SESSION_LIMITS.customer).toEqual({ idleMs: 7 * DAY, maxMs: 30 * DAY });
    expect(SESSION_LIMITS.admin).toEqual({ idleMs: 2 * HOUR, maxMs: 12 * HOUR });
  });
});
