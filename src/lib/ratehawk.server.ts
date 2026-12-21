/**
 * Server-only RateHawk / ETG API client.
 * Sandbox is the safe default; production uses the current RateHawk host.
 */

const SANDBOX_BASE_URL = "https://api-sandbox.ratehawk.com";
const DEFAULT_PRODUCTION_BASE_URL = "https://api.ratehawk.com";
/**
 * ETG serves the Content API (hotel names, photos, addresses) in production on
 * api.worldota.net; api.ratehawk.com answers it with endpoint_not_found.
 */
const DEFAULT_PRODUCTION_CONTENT_BASE_URL = "https://api.worldota.net";

export type RateHawkEnvironment = "sandbox" | "production";

export class RateHawkAuthError extends Error {
  constructor() {
    super("RateHawk credentials are missing from project secrets.");
    this.name = "RateHawkAuthError";
  }
}

export class RateHawkApiError extends Error {
  readonly code: string;

  constructor(public status: number, message: string) {
    super(message);
    this.name = "RateHawkApiError";
    this.code = message.trim().toLowerCase();
  }
}

export function ratehawkEnvironment(): RateHawkEnvironment {
  return process.env["RATEHAWK_ENVIRONMENT"]?.trim().toLowerCase() === "production"
    ? "production"
    : "sandbox";
}

export function isRateHawkSandbox(): boolean {
  return ratehawkEnvironment() === "sandbox";
}

function baseUrl(): string {
  const configured = process.env["RATEHAWK_BASE_URL"]?.trim().replace(/\/+$/, "");
  if (configured) return configured;
  return ratehawkEnvironment() === "production"
    ? DEFAULT_PRODUCTION_BASE_URL
    : SANDBOX_BASE_URL;
}

/** Host for Content API calls (/api/content/v1/...). Sandbox keeps the API host. */
export function contentBaseUrl(): string {
  const configured = process.env["RATEHAWK_CONTENT_BASE_URL"]?.trim().replace(/\/+$/, "");
  if (configured) return configured;
  return ratehawkEnvironment() === "production" ? DEFAULT_PRODUCTION_CONTENT_BASE_URL : baseUrl();
}

function basicAuthHeader(username: string, password: string): string {
  const raw = `${username}:${password}`;
  const encoded =
    typeof btoa === "function"
      ? btoa(raw)
      : Buffer.from(raw, "utf8").toString("base64");
  return `Basic ${encoded}`;
}

function readCredentials(): { username: string; password: string } {
  const username = process.env["RATEHAWK_KEY_ID"];
  const password = process.env["RATEHAWK_API_TOKEN"];
  if (!username || !password) throw new RateHawkAuthError();
  return { username, password };
}

export type RateHawkResponse<T> = {
  status?: string;
  data?: T | null;
  error?: string | null;
  debug?: unknown;
};

type UnknownRecord = Record<string, unknown>;

type StoredTraveller = {
  first_name?: string | null;
  last_name?: string | null;
  date_of_birth?: string | null;
};

function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function normalizedName(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function ageOnDate(dateOfBirth: string, stayDate: string): number | null {
  const birth = new Date(`${dateOfBirth}T00:00:00Z`);
  const stay = new Date(`${stayDate}T00:00:00Z`);
  if (Number.isNaN(birth.getTime()) || Number.isNaN(stay.getTime())) return null;

  let age = stay.getUTCFullYear() - birth.getUTCFullYear();
  const beforeBirthday =
    stay.getUTCMonth() < birth.getUTCMonth() ||
    (stay.getUTCMonth() === birth.getUTCMonth() && stay.getUTCDate() < birth.getUTCDate());
  if (beforeBirthday) age -= 1;
  return age >= 0 ? age : null;
}

/**
 * Booking Finish needs explicit child metadata. Search already contains child ages,
 * but the booking flow stores traveller DOBs. Rehydrate those DOBs here and add
 * is_child/age to child guests before the provider request leaves our server.
 */
async function enrichBookingFinishGuests(path: string, body: unknown): Promise<unknown> {
  if (!path.endsWith("/hotel/order/booking/finish/")) return body;

  const root = asRecord(body);
  const partner = asRecord(root?.["partner"]);
  const partnerOrderId = String(partner?.["partner_order_id"] ?? "").trim();
  const rooms = Array.isArray(root?.["rooms"]) ? (root?.["rooms"] as unknown[]) : [];
  if (!root || !partnerOrderId || rooms.length === 0) return body;

  const { createExternalSupabaseAdmin } = await import("@/lib/external-supabase.server");
  const db = createExternalSupabaseAdmin();
  const { data: booking, error: bookingError } = await db
    .from("hotel_bookings")
    .select("request_id")
    .eq("partner_order_id", partnerOrderId)
    .maybeSingle();
  if (bookingError) throw new Error(`Could not resolve stored hotel booking: ${bookingError.message}`);

  const requestId = (booking as { request_id?: string | null } | null)?.request_id;
  if (!requestId) return body;

  const [{ data: request, error: requestError }, { data: passengers, error: passengerError }] =
    await Promise.all([
      db.from("service_requests").select("hotel_check_in").eq("id", requestId).maybeSingle(),
      db
        .from("booking_passengers")
        .select("first_name, last_name, date_of_birth, created_at")
        .eq("request_id", requestId)
        .order("created_at", { ascending: true }),
    ]);

  if (requestError) throw new Error(`Could not load hotel check-in date: ${requestError.message}`);
  if (passengerError) throw new Error(`Could not load hotel travellers: ${passengerError.message}`);

  const checkIn = String((request as { hotel_check_in?: string | null } | null)?.hotel_check_in ?? "");
  const travellerRows = (passengers ?? []) as StoredTraveller[];
  const suppliedGuests = rooms.flatMap((roomValue) => {
    const room = asRecord(roomValue);
    return Array.isArray(room?.["guests"]) ? (room["guests"] as unknown[]) : [];
  });

  if (!checkIn || travellerRows.length !== suppliedGuests.length) {
    throw new Error(
      `Stored traveller count (${travellerRows.length}) does not match RateHawk booking guest count (${suppliedGuests.length}).`,
    );
  }

  const unused = new Set(travellerRows.map((_, index) => index));
  const takeTraveller = (guest: UnknownRecord): StoredTraveller | null => {
    const first = normalizedName(guest["first_name"]);
    const last = normalizedName(guest["last_name"]);
    let index = travellerRows.findIndex(
      (traveller, candidate) =>
        unused.has(candidate) &&
        normalizedName(traveller.first_name) === first &&
        normalizedName(traveller.last_name) === last,
    );
    if (index < 0) index = [...unused][0] ?? -1;
    if (index < 0) return null;
    unused.delete(index);
    return travellerRows[index] ?? null;
  };

  const enrichedRooms = rooms.map((roomValue) => {
    const room = asRecord(roomValue);
    if (!room) return roomValue;
    const guests = Array.isArray(room["guests"]) ? (room["guests"] as unknown[]) : [];
    return {
      ...room,
      guests: guests.map((guestValue) => {
        const guest = asRecord(guestValue);
        if (!guest) return guestValue;
        const traveller = takeTraveller(guest);
        const dob = traveller?.date_of_birth ?? "";
        const age = ageOnDate(dob, checkIn);
        if (age === null) {
          throw new Error("A valid date of birth is required for every hotel traveller.");
        }
        return age <= 17 ? { ...guest, is_child: true, age } : guest;
      }),
    };
  });

  return { ...root, rooms: enrichedRooms };
}

type SimpleResponse = { status: number; ok: boolean; text: string };

/**
 * POST through an HTTP CONNECT proxy (RATEHAWK_PROXY_URL, e.g.
 * http://user:pass@1.2.3.4:8888) so RateHawk sees one static egress IP.
 * Uses Node built-ins only; TLS runs end-to-end to RateHawk inside the tunnel.
 */
async function postViaProxy(
  proxyUrl: string,
  targetUrl: string,
  headers: Record<string, string>,
  body: string,
): Promise<SimpleResponse> {
  const http = await import("node:http");
  const https = await import("node:https");
  const tls = await import("node:tls");

  const proxy = new URL(proxyUrl);
  const target = new URL(targetUrl);
  const targetPort = Number(target.port || 443);
  // Idle-socket limit. Searches have their own 25s app-level timeout; booking
  // and cancellation calls can legitimately take longer at RateHawk.
  const configuredTimeout = Number(process.env["RATEHAWK_PROXY_TIMEOUT_MS"] ?? "");
  const timeoutMs =
    Number.isFinite(configuredTimeout) && configuredTimeout >= 10_000 ? configuredTimeout : 120_000;

  const connectHeaders: Record<string, string> = { Host: `${target.hostname}:${targetPort}` };
  if (proxy.username) {
    const creds = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
    connectHeaders["Proxy-Authorization"] =
      `Basic ${Buffer.from(creds, "utf8").toString("base64")}`;
  }

  const socket = await new Promise<import("node:net").Socket>((resolve, reject) => {
    const req = http.request({
      host: proxy.hostname,
      port: Number(proxy.port || 80),
      method: "CONNECT",
      path: `${target.hostname}:${targetPort}`,
      headers: connectHeaders,
      timeout: timeoutMs,
    });
    req.once("connect", (res, sock) => {
      if (res.statusCode === 200) return resolve(sock);
      sock.destroy();
      reject(new RateHawkApiError(502, `RateHawk proxy refused CONNECT (${res.statusCode}).`));
    });
    req.once("timeout", () => req.destroy(new Error("RateHawk proxy connect timed out.")));
    req.once("error", reject);
    req.end();
  });

  const tlsSocket = tls.connect({ socket, servername: target.hostname });

  return new Promise<SimpleResponse>((resolve, reject) => {
    const req = https.request(
      {
        host: target.hostname,
        port: targetPort,
        method: "POST",
        path: `${target.pathname}${target.search}`,
        // One tunnel per request: ask RateHawk to close it, and close it ourselves,
        // so connections never pile up on the proxy (tinyproxy MaxClients).
        headers: {
          ...headers,
          Connection: "close",
          "Content-Length": String(Buffer.byteLength(body)),
        },
        // No `agent` here: with `agent: false` Node creates a fresh agent that
        // ignores createConnection and dials RateHawk directly, so requests left
        // from the host's own (non-whitelisted) IP instead of through the tunnel.
        createConnection: () => tlsSocket,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          tlsSocket.destroy();
          const status = res.statusCode ?? 0;
          resolve({
            status,
            ok: status >= 200 && status < 300,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
        res.on("error", (error) => {
          tlsSocket.destroy();
          reject(error);
        });
      },
    );
    req.once("timeout", () => req.destroy(new Error("RateHawk request via proxy timed out.")));
    req.once("error", (error) => {
      tlsSocket.destroy();
      reject(error);
    });
    tlsSocket.once("error", (error) => {
      tlsSocket.destroy();
      reject(error);
    });
    req.end(body);
  });
}

/** Shared low-level sender: builds the request and returns the raw response. */
async function sendRateHawk(
  path: string,
  body: unknown,
  base: string = baseUrl(),
): Promise<{ url: string; requestBody: unknown; response: SimpleResponse }> {
  const { username, password } = readCredentials();
  const url = `${base}${path.startsWith("/") ? path : `/${path}`}`;
  const requestBody = await enrichBookingFinishGuests(path, body);

  const headers = {
    Authorization: basicAuthHeader(username, password),
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": "Amazingfly/1.0 (RateHawk B2B v3)",
  };
  const bodyText = JSON.stringify(requestBody ?? {});

  const proxyUrl = process.env["RATEHAWK_PROXY_URL"]?.trim();
  const response = proxyUrl
    ? await postViaProxy(proxyUrl, url, headers, bodyText)
    : await fetch(url, { method: "POST", headers, body: bodyText }).then(async (r) => ({
        status: r.status,
        ok: r.ok,
        text: await r.text(),
      }));

  return { url, requestBody, response };
}

/** Return the full ETG response envelope so booking status is not discarded. */
export async function ratehawkRequest<T>(
  path: string,
  body: unknown,
  options?: { baseUrl?: string },
): Promise<RateHawkResponse<T>> {
  const { response } = await sendRateHawk(path, body, options?.baseUrl);

  let payload: RateHawkResponse<T> | null = null;
  try {
    payload = JSON.parse(response.text) as RateHawkResponse<T>;
  } catch {
    payload = null;
  }
  if (!response.ok || payload?.status === "error") {
    throw new RateHawkApiError(
      response.status,
      payload?.error ?? `RateHawk request failed (${response.status}).`,
    );
  }
  return payload ?? { status: response.ok ? "ok" : "error", data: null };
}

export type RateHawkExchange = {
  url: string;
  requestBody: unknown;
  httpStatus: number;
  ok: boolean;
  responseText: string;
  responseJson: unknown;
};

/**
 * Diagnostics-only: performs the same request as `ratehawkRequest` but returns
 * the full raw exchange (request body sent + HTTP status + response body)
 * WITHOUT throwing on an API error, so responses such as `rate_not_found` can be
 * captured in full for RateHawk support / certification. The Authorization
 * header is never part of the returned data.
 */
export async function ratehawkExchange(path: string, body: unknown): Promise<RateHawkExchange> {
  const { url, requestBody, response } = await sendRateHawk(path, body);
  let responseJson: unknown = null;
  try {
    responseJson = JSON.parse(response.text);
  } catch {
    responseJson = null;
  }
  return {
    url,
    requestBody,
    httpStatus: response.status,
    ok: response.ok,
    responseText: response.text,
    responseJson,
  };
}

/** Convenience helper for endpoints where only the `data` object is needed. */
export async function ratehawkFetch<T>(
  path: string,
  body: unknown,
  options?: { baseUrl?: string },
): Promise<T | null> {
  const payload = await ratehawkRequest<T>(path, body, options);
  return payload.data ?? null;
}

/**
 * POST to an ABSOLUTE ETG-family URL (e.g. the Payota payment host
 * api.payota.net) using the same ETG Basic credentials and the same static-IP
 * proxy as the RateHawk API. Returns the raw exchange without throwing, so the
 * caller can inspect ETG/Payota error codes. Used for Create credit card token
 * (init_partners), which lives on a different host from the booking API.
 */
export async function etgAuthedPost(
  absoluteUrl: string,
  body: unknown,
  options?: { useProxy?: boolean },
): Promise<{ status: number; ok: boolean; text: string; json: unknown }> {
  const { username, password } = readCredentials();
  const headers = {
    Authorization: basicAuthHeader(username, password),
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": "Amazingfly/1.0 (RateHawk B2B v3)",
  };
  const bodyText = JSON.stringify(body ?? {});
  // The static-IP proxy whitelists the RateHawk API host only; callers to other
  // ETG hosts (e.g. the Payota payment host) can opt out of the proxy.
  const useProxy = options?.useProxy ?? true;
  const proxyUrl = useProxy ? process.env["RATEHAWK_PROXY_URL"]?.trim() : undefined;
  const response = proxyUrl
    ? await postViaProxy(proxyUrl, absoluteUrl, headers, bodyText)
    : await fetch(absoluteUrl, { method: "POST", headers, body: bodyText }).then(async (r) => ({
        status: r.status,
        ok: r.ok,
        text: await r.text(),
      }));
  let json: unknown = null;
  try {
    json = JSON.parse(response.text);
  } catch {
    json = null;
  }
  return { status: response.status, ok: response.ok, text: response.text, json };
}
