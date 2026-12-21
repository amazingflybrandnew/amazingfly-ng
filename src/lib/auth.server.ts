/**
 * Server-only customer session handling for Amazingfly Travels.
 *
 * The travel data lives in the existing Supabase project, which is only
 * reachable with server-side secrets. So authentication runs entirely through
 * server functions: tokens are kept in httpOnly cookies (never readable by
 * browser JavaScript) and every data call re-verifies the access token.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getCookie, setCookie, deleteCookie } from "@tanstack/react-start/server";

import { createExternalSupabase } from "./external-supabase.server";

const ACCESS_COOKIE = "af_at";
const REFRESH_COOKIE = "af_rt";
/** Time of the last signed-in request (ms since epoch), for the inactivity limit. */
const SEEN_COOKIE = "af_seen";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/**
 * Session limits. Inactivity counts from the last signed-in request; the
 * maximum counts from the moment the person typed their password, which
 * Supabase signs into every access token (`amr`), so it cannot be extended.
 * Staff get much shorter limits because the admin area holds passports and
 * payment records.
 */
export const SESSION_LIMITS = {
  customer: { idleMs: 7 * DAY, maxMs: 30 * DAY },
  admin: { idleMs: 2 * HOUR, maxMs: 12 * HOUR },
} as const;

const REFRESH_COOKIE_MAX_AGE_S = SESSION_LIMITS.customer.maxMs / 1000;

export type SessionTokens = { access_token: string; refresh_token: string; expires_in?: number };

export type SessionUser = {
  id: string;
  email: string;
  full_name: string;
  phone: string;
  nationality: string;
};

function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env["NODE_ENV"] === "production",
    path: "/",
    maxAge,
  };
}

export function setSessionCookies(tokens: SessionTokens) {
  setCookie(ACCESS_COOKIE, tokens.access_token, cookieOptions(tokens.expires_in ?? 3600));
  setCookie(REFRESH_COOKIE, tokens.refresh_token, cookieOptions(REFRESH_COOKIE_MAX_AGE_S));
  markSeen();
}

function markSeen() {
  setCookie(SEEN_COOKIE, String(Date.now()), cookieOptions(REFRESH_COOKIE_MAX_AGE_S));
}

export function clearSessionCookies() {
  deleteCookie(ACCESS_COOKIE, { path: "/" });
  deleteCookie(REFRESH_COOKIE, { path: "/" });
  deleteCookie(SEEN_COOKIE, { path: "/" });
}

/** Reads a JWT's payload. Only call on tokens Supabase has just verified or issued. */
function jwtPayload(token: string): Record<string, unknown> | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** When the person signed in (password, email link or code), from the token's `amr` claim. */
export function signedInAtMs(accessToken: string): number | null {
  const amr = jwtPayload(accessToken)?.["amr"];
  if (!Array.isArray(amr)) return null;
  const times = amr
    .map((entry) => Number((entry as { timestamp?: unknown })?.timestamp))
    .filter((t) => Number.isFinite(t) && t > 0);
  return times.length ? Math.min(...times) * 1000 : null;
}

async function isStaff(userId: string): Promise<boolean> {
  try {
    const { createExternalSupabaseAdmin } = await import("./external-supabase.server");
    const { data, error } = await createExternalSupabaseAdmin()
      .from("admin_profiles")
      .select("user_id")
      .eq("user_id", userId)
      .maybeSingle();
    // If the lookup fails, apply the stricter staff limits.
    return error ? true : !!data;
  } catch {
    return true;
  }
}

/**
 * Pure check of a session against the limits: "ok", "expired", or "staff"
 * (past the staff limits only, so expired if the person is staff).
 */
export function checkSessionAge(
  startedAt: number | null,
  lastSeen: number | null,
  now: number,
): "ok" | "expired" | "staff" {
  const age = startedAt === null ? 0 : now - startedAt;
  const idle = lastSeen === null ? 0 : Math.max(0, now - lastSeen);
  const { customer, admin } = SESSION_LIMITS;
  if (age > customer.maxMs || idle > customer.idleMs) return "expired";
  if (age > admin.maxMs || idle > admin.idleMs) return "staff";
  return "ok";
}

/**
 * True when the session has run past its limits. Staff status is only looked
 * up once a session is past the (shorter) staff limits, so most requests cost
 * nothing extra.
 */
export async function sessionExpired(
  userId: string,
  accessToken: string,
  now = Date.now(),
): Promise<boolean> {
  const seen = Number(getCookie(SEEN_COOKIE));
  const verdict = checkSessionAge(
    signedInAtMs(accessToken),
    Number.isFinite(seen) && seen > 0 ? seen : null,
    now,
  );
  if (verdict === "staff") return isStaff(userId);
  return verdict === "expired";
}

/**
 * Ends the session in Supabase as well as in this browser, so the tokens can
 * never be used again (clearing cookies alone leaves the session alive).
 */
export async function revokeSession(
  accessToken: string,
  scope: "local" | "global" | "others" = "local",
) {
  try {
    const { error } = await createExternalSupabase().auth.admin.signOut(accessToken, scope);
    if (error) console.warn("[auth] session revoke failed", error.message);
  } catch (err) {
    console.warn("[auth] session revoke failed", err instanceof Error ? err.message : err);
  }
}

/** Signs the current browser out everywhere it matters: Supabase and cookies. */
export async function endCurrentSession() {
  const access = getCookie(ACCESS_COOKIE);
  const refresh = getCookie(REFRESH_COOKIE);
  const anon = createExternalSupabase();
  let token: string | null = null;

  if (access) {
    const { data, error } = await anon.auth.getUser(access);
    if (!error && data.user) token = access;
  }
  if (!token && refresh) {
    const { data, error } = await anon.auth.refreshSession({ refresh_token: refresh });
    if (!error && data.session) token = data.session.access_token;
  }
  if (token) await revokeSession(token);
  clearSessionCookies();
}

/** Supabase client that acts as the signed-in customer (RLS applies). */
export function createUserClient(accessToken: string): SupabaseClient {
  const url = process.env["EXTERNAL_SUPABASE_URL"]!;
  const key = process.env["EXTERNAL_SUPABASE_PUBLISHABLE_KEY"]!;
  return createClient(url, key, {
    global: {
      fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set("apikey", key);
        headers.set("Authorization", `Bearer ${accessToken}`);
        return fetch(input, { ...init, headers });
      },
    },
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
  });
}

function toSessionUser(user: {
  id: string;
  email?: string | undefined;
  user_metadata?: Record<string, unknown> | undefined;
}): SessionUser {
  const meta = user.user_metadata ?? {};
  return {
    id: user.id,
    email: user.email ?? "",
    full_name: typeof meta["full_name"] === "string" ? meta["full_name"] : "",
    phone: typeof meta["phone"] === "string" ? meta["phone"] : "",
    nationality: typeof meta["nationality"] === "string" ? meta["nationality"] : "",
  };
}

/**
 * Verifies the current session against Supabase Auth, transparently refreshing
 * the access token when it has expired. Returns null when signed out.
 */
export async function getAuthenticatedUser(): Promise<
  { user: SessionUser; accessToken: string } | null
> {
  const access = getCookie(ACCESS_COOKIE);
  const refresh = getCookie(REFRESH_COOKIE);
  const anon = createExternalSupabase();

  if (access) {
    const { data, error } = await anon.auth.getUser(access);
    if (!error && data.user) {
      if (await sessionExpired(data.user.id, access)) {
        await revokeSession(access);
        clearSessionCookies();
        return null;
      }
      markSeen();
      return { user: toSessionUser(data.user), accessToken: access };
    }
  }

  if (refresh) {
    const { data, error } = await anon.auth.refreshSession({ refresh_token: refresh });
    if (!error && data.session && data.user) {
      if (await sessionExpired(data.user.id, data.session.access_token)) {
        await revokeSession(data.session.access_token);
        clearSessionCookies();
        return null;
      }
      setSessionCookies({
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        ...(data.session.expires_in ? { expires_in: data.session.expires_in } : {}),
      });
      return { user: toSessionUser(data.user), accessToken: data.session.access_token };
    }
  }

  clearSessionCookies();
  return null;
}

/** Same as above but throws when there is no session. */
export async function requireUser() {
  const session = await getAuthenticatedUser();
  if (!session) throw new Error("Please sign in to continue.");
  return session;
}

/** Keeps the profiles row in sync with the auth user. */
export async function syncProfile(user: SessionUser) {
  const { createExternalSupabaseAdmin } = await import("./external-supabase.server");
  const admin = createExternalSupabaseAdmin();
  const { error } = await admin.from("profiles").upsert(
    {
      user_id: user.id,
      email: user.email,
      full_name: user.full_name || user.email,
      phone: user.phone || null,
      nationality: user.nationality || null,
    },
    { onConflict: "user_id" },
  );
  if (error) console.error("[profiles] sync failed", error.message);
}
