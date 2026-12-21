/**
 * Per-visitor limit for the public search endpoints (hotels, flights, places).
 *
 * These endpoints call RateHawk and Duffel on our account, so a bot hammering
 * them could get our keys throttled or hurt RateHawk's look-to-book ratio.
 * This is a simple sliding window kept in memory. On Vercel each server
 * instance keeps its own counts, so it stops bursts from one visitor rather
 * than being an exact global limit. A Vercel Firewall rule can add a hard cap
 * on top.
 */
import { getRequestHeader } from "@tanstack/react-start/server";

export type SearchBucket =
  | "hotel-search"
  | "hotel-details"
  | "hotel-prebook"
  | "flight-search"
  | "flight-offer"
  | "place-suggestions";

/** Requests allowed per visitor per minute, per endpoint. */
export const SEARCH_LIMITS: Record<SearchBucket, number> = {
  "hotel-search": 20,
  "hotel-details": 40,
  "hotel-prebook": 15,
  "flight-search": 15,
  "flight-offer": 40,
  "place-suggestions": 90,
};

const WINDOW_MS = 60_000;
const MAX_TRACKED_KEYS = 5_000;

const hits = new Map<string, number[]>();

export const SEARCH_LIMIT_MESSAGE =
  "You're searching very quickly. Please wait a minute and try again.";

function clientIp(): string {
  const forwarded = getRequestHeader("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || getRequestHeader("x-real-ip")?.trim() || "unknown";
}

function prune(now: number): void {
  for (const [key, times] of hits) {
    if (!times.length || now - (times[times.length - 1] ?? 0) > WINDOW_MS) hits.delete(key);
  }
  // Still too many visitors tracked: drop the oldest entries.
  while (hits.size > MAX_TRACKED_KEYS) {
    const oldest = hits.keys().next().value;
    if (oldest === undefined) break;
    hits.delete(oldest);
  }
}

/** Records one request; true when this visitor is over the limit for the bucket. */
export function isOverLimit(bucket: SearchBucket, visitor: string, now = Date.now()): boolean {
  const key = `${bucket}:${visitor}`;
  const recent = (hits.get(key) ?? []).filter((time) => now - time < WINDOW_MS);
  if (recent.length >= SEARCH_LIMITS[bucket]) {
    hits.set(key, recent);
    return true;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > MAX_TRACKED_KEYS) prune(now);
  return false;
}

/** For the current request: the message to show when over the limit, else null. */
export function searchLimitError(bucket: SearchBucket): string | null {
  return isOverLimit(bucket, clientIp()) ? SEARCH_LIMIT_MESSAGE : null;
}

/** Test helper. */
export function resetSearchLimits(): void {
  hits.clear();
}
