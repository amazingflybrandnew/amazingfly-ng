import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { z } from "zod";

export type DiagnosticStep = {
  step: string;
  endpoint: string;
  ms: number;
  ok: boolean;
  httpStatus: number;
  detail: string;
  /** Full request body we sent (pretty JSON) — safe to share with RateHawk. */
  request: string;
  /** Full raw response body from RateHawk (pretty JSON where possible). */
  response: string;
};

export type RateHawkDiagnostics = {
  environment: string;
  viaProxy: boolean;
  hotelId: string;
  steps: DiagnosticStep[];
};

const input = z
  .object({
    hotelId: z.string().trim().min(3).max(80).default("10004834"),
    /** Opening a booking process can interfere with real sandbox bookings. */
    includeBookingForm: z.boolean().default(false),
  })
  .strict();

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Pull the first rate's book_hash out of a hotelpage/prebook response. */
function firstBookHash(responseJson: unknown): string | undefined {
  const data = asRecord(asRecord(responseJson)?.["data"]);
  const hotels = Array.isArray(data?.["hotels"]) ? (data!["hotels"] as unknown[]) : [];
  const rates = Array.isArray(asRecord(hotels[0])?.["rates"])
    ? (asRecord(hotels[0])!["rates"] as unknown[])
    : [];
  const hash = asRecord(rates[0])?.["book_hash"];
  return typeof hash === "string" ? hash : undefined;
}

function rateCount(responseJson: unknown): number {
  const data = asRecord(asRecord(responseJson)?.["data"]);
  const hotels = Array.isArray(data?.["hotels"]) ? (data!["hotels"] as unknown[]) : [];
  const rates = Array.isArray(asRecord(hotels[0])?.["rates"])
    ? (asRecord(hotels[0])!["rates"] as unknown[])
    : [];
  return rates.length;
}

/** First rate whose payment option is refundable (has a free cancellation date). */
function firstRefundableBookHash(responseJson: unknown): string | undefined {
  const data = asRecord(asRecord(responseJson)?.["data"]);
  const hotels = Array.isArray(data?.["hotels"]) ? (data!["hotels"] as unknown[]) : [];
  const rates = Array.isArray(asRecord(hotels[0])?.["rates"])
    ? (asRecord(hotels[0])!["rates"] as unknown[])
    : [];
  for (const rateValue of rates) {
    const rate = asRecord(rateValue);
    const options = asRecord(rate?.["payment_options"]);
    const types = Array.isArray(options?.["payment_types"])
      ? (options!["payment_types"] as unknown[])
      : [];
    const refundable = types.some((t) => {
      const penalties = asRecord(asRecord(t)?.["cancellation_penalties"]);
      const free = penalties?.["free_cancellation_before"];
      return typeof free === "string" && free.length > 0;
    });
    const hash = rate?.["book_hash"];
    if (refundable && typeof hash === "string") return hash;
  }
  return undefined;
}

export type ThreeDsChallenge = {
  actionUrl: string;
  method: string;
  fields: Record<string, string>;
};

export type BookingStatusCheck = {
  ok: boolean;
  httpStatus: number;
  status: string | null;
  percent: number | null;
  response: string;
  /** Present when status is "3ds": the bank challenge to POST the cardholder to. */
  data3ds: ThreeDsChallenge | null;
};

function parse3ds(responseJson: unknown): ThreeDsChallenge | null {
  const data3ds = asRecord(asRecord(asRecord(responseJson)?.["data"])?.["data_3ds"]);
  const actionUrl = data3ds?.["action_url"];
  const fieldsRecord = asRecord(data3ds?.["data"]);
  if (typeof actionUrl !== "string" || !fieldsRecord) return null;
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(fieldsRecord)) {
    if (typeof value === "string") fields[key] = value;
  }
  return {
    actionUrl,
    method: typeof data3ds?.["method"] === "string" ? (data3ds["method"] as string) : "post",
    fields,
  };
}

/**
 * Admin-only: re-checks the final status of a booking by partner_order_id
 * (Check booking process). Use after a credit-card test returns booking_timeout
 * to confirm whether ETG actually confirmed the booking.
 */
export const checkBookingStatusByOrderId = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) =>
    z
      .object({ partnerOrderId: z.string().trim().min(6).max(80) })
      .strict()
      .parse(data),
  )
  .handler(async ({ data }): Promise<BookingStatusCheck> => {
    const { requireAdmin } = await import("../admin.server");
    await requireAdmin("manage_payments");
    const { ratehawkExchange } = await import("../ratehawk.server");
    const ex = await ratehawkExchange("/api/b2b/v3/hotel/order/booking/finish/status/", {
      partner_order_id: data.partnerOrderId,
    });
    const json = asRecord(ex.responseJson);
    const status = typeof json?.["status"] === "string" ? (json["status"] as string) : null;
    const percentValue = asRecord(json?.["data"])?.["percent"];
    return {
      ok: ex.ok,
      httpStatus: ex.httpStatus,
      status,
      percent: typeof percentValue === "number" ? percentValue : null,
      response: ex.responseText ? prettyJson(ex.responseText) : "(empty)",
      data3ds: parse3ds(ex.responseJson),
    };
  });

export type CreditCardTestStep = { step: string; ok: boolean; detail: string };
export type CreditCardTestResult = {
  environment: string;
  viaProxy: boolean;
  egressIpSeenByRateHawk: string | null;
  steps: CreditCardTestStep[];
  partnerOrderId: string | null;
  orderId: string | null;
  finalStatus: string | null;
};

/** Admin-only: which RateHawk key the site is using, so test tools can hide on live. */
export const getRateHawkEnvironment = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ environment: "sandbox" | "production" }> => {
    const { requireAdmin } = await import("../admin.server");
    await requireAdmin("manage_payments");
    const { ratehawkEnvironment } = await import("../ratehawk.server");
    return { environment: ratehawkEnvironment() };
  },
);

/**
 * Admin-only: runs the REAL credit-card ("now") booking path end-to-end against
 * the ETG demo hotel (8473727) with a refundable rate — search → prebook →
 * Create booking process → Payota card token → Start booking (now) → Check
 * status. This books the demo hotel and charges the corporate card the net
 * amount (a few USD, refundable); cancel it afterwards from the request/booking.
 */
export const runCreditCardTestBooking = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) =>
    z
      .object({
        guestFirstName: z.string().trim().max(60).optional(),
        guestLastName: z.string().trim().max(60).optional(),
      })
      .strict()
      .parse(data ?? {}),
  )
  .handler(async ({ data }): Promise<CreditCardTestResult> => {
    const { requireAdmin } = await import("../admin.server");
    await requireAdmin("manage_payments");
    const { ratehawkExchange, ratehawkEnvironment } = await import("../ratehawk.server");
    // On the live key this would make a real booking and charge the company
    // card, so it only runs against the RateHawk sandbox.
    if (ratehawkEnvironment() === "production") {
      throw new Error(
        "The credit-card test booking is switched off on the live RateHawk key, because it would charge the company card.",
      );
    }
    const { runBookingSequence } = await import("./hotel-booking.server");

    const steps: CreditCardTestStep[] = [];
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    let egressIp: string | null = null;

    // 1. Search the demo hotel.
    const hp = await ratehawkExchange("/api/b2b/v3/search/hp/", {
      hid: 8473727,
      checkin: day(14),
      checkout: day(16),
      guests: [{ adults: 2, children: [] }],
      residency: "ng",
      currency: "USD",
      language: "en",
    });
    egressIp =
      (asRecord(asRecord(hp.responseJson)?.["debug"])?.["real_ip"] as string | undefined) ?? null;
    const refundableHash = firstRefundableBookHash(hp.responseJson);
    steps.push({
      step: "1. Search demo hotel (/search/hp/)",
      ok: hp.ok && Boolean(refundableHash),
      detail: hp.ok
        ? refundableHash
          ? `ok — refundable rate found`
          : "No refundable rate returned."
        : `HTTP ${hp.httpStatus}`,
    });
    if (!refundableHash) {
      return finish();
    }

    // 2. Prebook the refundable rate for a fresh book_hash.
    const prebook = await ratehawkExchange("/api/b2b/v3/hotel/prebook/", {
      hash: refundableHash,
      price_increase_percent: 10,
    });
    const freshHash = firstBookHash(prebook.responseJson) ?? refundableHash;
    steps.push({
      step: "2. Prebook (/hotel/prebook/)",
      ok: prebook.ok,
      detail: prebook.ok ? "ok" : `HTTP ${prebook.httpStatus}`,
    });
    if (!prebook.ok) return finish();

    // 3. Full credit-card booking: create → Payota token → finish (now) → status.
    const ip =
      getRequestHeader("x-forwarded-for")?.split(",")[0]?.trim() ||
      getRequestHeader("x-real-ip")?.trim() ||
      "127.0.0.1";
    try {
      // ETG asked for real guest names on card tests (placeholder names can
      // fail fraud checks). Use the corporate cardholder's name, overridable
      // with RATEHAWK_TEST_GUESTS="First Last;First Last".
      const testGuests = realTestGuests(data.guestFirstName, data.guestLastName);
      const outcome = await runBookingSequence({
        bookHash: freshHash,
        requestId: null,
        userIp: ip,
        email: "test@amazingfly.ng",
        phone: "08031234567",
        guests: testGuests,
        paymentType: "now",
        comment: "Amazingfly credit-card test booking (demo hotel).",
      });
      steps.push({
        step: "3. Credit-card booking (Payota token → finish 'now' → status)",
        ok: outcome.result.status === "ok" || outcome.result.status === "processing",
        detail: `status=${outcome.result.status}${
          outcome.result.providerStatus ? ` (${outcome.result.providerStatus})` : ""
        }${outcome.result.message ? ` — ${outcome.result.message}` : ""}`,
      });
      return finish(outcome.partnerOrderId, outcome.orderId, outcome.result.status);
    } catch (error) {
      steps.push({
        step: "3. Credit-card booking (Payota token → finish 'now' → status)",
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      });
      return finish();
    }

    function finish(
      partnerOrderId: string | null = null,
      orderId: string | null = null,
      finalStatus: string | null = null,
    ): CreditCardTestResult {
      return {
        environment: ratehawkEnvironment(),
        viaProxy: Boolean(process.env["RATEHAWK_PROXY_URL"]?.trim()),
        egressIpSeenByRateHawk: egressIp,
        steps,
        partnerOrderId,
        orderId,
        finalStatus,
      };
    }
  });

/**
 * Admin-only: runs hotelpage -> prebook -> booking/form against RateHawk with the
 * site's own credentials and proxy, and captures the full request/response for
 * each step (including errors like rate_not_found) so they can be sent to
 * RateHawk support. The booking process is only started (never finished).
 */
export const runRateHawkDiagnostics = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) => input.parse(data ?? {}))
  .handler(async ({ data }): Promise<RateHawkDiagnostics> => {
    const { requireAdmin } = await import("../admin.server");
    await requireAdmin("manage_payments");
    const { ratehawkExchange, ratehawkEnvironment } = await import("../ratehawk.server");

    const steps: DiagnosticStep[] = [];

    async function runStep(step: string, endpoint: string, body: unknown) {
      const started = Date.now();
      try {
        const ex = await ratehawkExchange(endpoint, body);
        const apiError = asRecord(ex.responseJson)?.["status"] === "error";
        const errText = asRecord(ex.responseJson)?.["error"];
        const ok = ex.ok && !apiError;
        steps.push({
          step,
          endpoint,
          ms: Date.now() - started,
          ok,
          httpStatus: ex.httpStatus,
          detail: ok
            ? "ok"
            : `HTTP ${ex.httpStatus}${typeof errText === "string" ? ` - ${errText}` : ""}`,
          request: JSON.stringify(ex.requestBody ?? {}, null, 2),
          response: ex.responseText ? prettyJson(ex.responseText) : "(empty response body)",
        });
        return ex;
      } catch (error) {
        steps.push({
          step,
          endpoint,
          ms: Date.now() - started,
          ok: false,
          httpStatus: 0,
          detail: error instanceof Error ? error.message : String(error),
          request: JSON.stringify(body ?? {}, null, 2),
          response: "(no response — transport/connection error)",
        });
        return null;
      }
    }

    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const hid = /^\d{6,10}$/.test(data.hotelId) ? Number(data.hotelId) : null;

    // 1. Hotel page rates
    const hp = await runStep("1. Hotel page rates (/search/hp/)", "/api/b2b/v3/search/hp/", {
      ...(hid ? { hid } : { id: data.hotelId }),
      checkin: day(14),
      checkout: day(16),
      guests: [{ adults: 2, children: [] }],
      residency: "ng",
      currency: "USD",
      language: "en",
    });
    if (hp && steps[0]?.ok) steps[0].detail = `ok — ${rateCount(hp.responseJson)} rate(s)`;

    // 2. Rate check (prebook) using the freshest hotelpage hash
    const hash = firstBookHash(hp?.responseJson);
    const prebook = hash
      ? await runStep("2. Rate check (/hotel/prebook/)", "/api/b2b/v3/hotel/prebook/", {
          hash,
          price_increase_percent: 10,
        })
      : null;
    if (!hash) {
      steps.push({
        step: "2. Rate check (/hotel/prebook/)",
        endpoint: "/api/b2b/v3/hotel/prebook/",
        ms: 0,
        ok: false,
        httpStatus: 0,
        detail: "Skipped — no book_hash returned by the hotel page.",
        request: "(skipped)",
        response: "(skipped)",
      });
    }

    // 3. Start booking (optional) using the freshest prebook hash
    const prebookHash = firstBookHash(prebook?.responseJson) ?? hash;
    if (prebookHash && data.includeBookingForm) {
      const ip =
        getRequestHeader("x-forwarded-for")?.split(",")[0]?.trim() ||
        getRequestHeader("x-real-ip")?.trim() ||
        "127.0.0.1";
      await runStep(
        "3. Start booking (/hotel/order/booking/form/)",
        "/api/b2b/v3/hotel/order/booking/form/",
        {
          partner_order_id: `diag-${crypto.randomUUID()}`,
          book_hash: prebookHash,
          language: "en",
          user_ip: ip,
        },
      );
    }

    return {
      environment: ratehawkEnvironment(),
      viaProxy: Boolean(process.env["RATEHAWK_PROXY_URL"]?.trim()),
      hotelId: data.hotelId,
      steps,
    };
  });

function splitName(full: string): { firstName: string; lastName: string } | null {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  return { firstName: parts[0]!, lastName: parts.slice(1).join(" ") };
}

/**
 * Two real guest names for the admin card test (see runCreditCardTestBooking):
 * the name typed on the admin page, else RATEHAWK_TEST_GUESTS, else the
 * corporate cardholder's name.
 */
function realTestGuests(
  firstName?: string,
  lastName?: string,
): { firstName: string; lastName: string }[] {
  if (firstName && lastName) {
    const typed = { firstName, lastName };
    return [typed, typed];
  }
  const configured = (process.env["RATEHAWK_TEST_GUESTS"] ?? "")
    .split(";")
    .map((name) => splitName(name))
    .filter((guest): guest is { firstName: string; lastName: string } => guest !== null);
  if (configured.length >= 2) return configured.slice(0, 2);

  const holder = splitName(process.env["RATEHAWK_CARD_HOLDER"] ?? "");
  const lead = configured[0] ?? holder;
  if (!lead) {
    throw new Error(
      "Enter the guest's real first and last name above (RateHawk asked for real names on card tests), then run the test again.",
    );
  }
  return [lead, configured[1] ?? lead];
}

/**
 * Admin-only: cancels a RateHawk order by partner_order_id so the corporate
 * card is refunded (e.g. admin card test bookings on the demo hotel).
 */
export const cancelBookingByOrderId = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) =>
    z
      .object({ partnerOrderId: z.string().trim().min(6).max(80) })
      .strict()
      .parse(data),
  )
  .handler(
    async ({
      data,
    }): Promise<{ ok: true; alreadyCancelled: boolean } | { ok: false; error: string }> => {
      const { requireAdmin } = await import("../admin.server");
      await requireAdmin("manage_payments");
      const { cancelProviderOrder } = await import("./hotel-booking.server");
      try {
        const result = await cancelProviderOrder(data.partnerOrderId);
        return { ok: true, alreadyCancelled: result.alreadyCancelled };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  );
