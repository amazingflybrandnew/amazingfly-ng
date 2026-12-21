/** Server-only RateHawk booking, polling, certification and cancellation flow. */

import { getRequestHeader } from "@tanstack/react-start/server";

import {
  isRateHawkSandbox,
  RateHawkApiError,
  RateHawkAuthError,
  ratehawkRequest,
} from "@/lib/ratehawk.server";
import { payotaInitPartners, readCorporateCard } from "@/lib/travel-api/payota.server";

export const MAX_CREATE_ATTEMPTS = 10;
const CREATE_RETRY_DELAY_MS = 1000;
const CHECK_POLL_DELAY_MS = 5000;
const DEFAULT_BOOKING_TIMEOUT_MS = 120_000;
const SANDBOX_BOOK_LIMIT_TIMEOUT_MS = 240_000;

export type BookingStatus = "created" | "started" | "processing" | "ok" | "failed";
// "now" = ETG credit-card model: our corporate card is charged the NET tariff
// via Payota, we keep the markup, and a return_path + card token are required.
export type HotelBookingPaymentType = "deposit" | "hotel" | "now";

/** Amazingfly markup on the NET hotel tariff, reported to ETG as amount_sell_b2b2c. */
export function hotelMarkupPercent(): number {
  const configured = Number(process.env["HOTEL_MARKUP_PERCENT"]);
  return Number.isFinite(configured) && configured >= 0 ? configured : 15;
}

/**
 * The 3D-Secure return URL whitelisted with ETG (RateHawk; the host is
 * whitelisted). It carries the order so the return page can keep polling
 * Check booking process until the final status, as ETG requires.
 */
export function hotelReturnPath(partnerOrderId?: string): string {
  const base = (process.env["APP_URL"] || "https://amazingfly.ng").replace(/\/+$/, "");
  const path = `${base}/hotels/ratehawk/return`;
  return partnerOrderId ? `${path}?order=${encodeURIComponent(partnerOrderId)}` : path;
}
export type CertificationScenario = "unknown_success" | "unknown_soldout" | "unknown_book_limit";

export const CERTIFICATION_SCENARIOS: readonly CertificationScenario[] = [
  "unknown_success",
  "unknown_soldout",
  "unknown_book_limit",
] as const;

export type BookingGuest = { firstName: string; lastName: string };

export type StartBookingInput = {
  partnerOrderId: string;
  email: string;
  phone: string;
  guests: BookingGuest[];
  amount: number;
  currency: string;
  paymentType: HotelBookingPaymentType;
  comment?: string;
  /** Credit-card ("now") model only: ETG payment token refs + 3DS return path. */
  payUuid?: string | undefined;
  initUuid?: string | undefined;
  returnPath?: string | undefined;
  /** The B2B2C sell price (net + markup) reported to ETG. */
  amountSellB2b2c?: string | undefined;
};

export type BookingFormPaymentOption = {
  type: string;
  amount: string;
  currencyCode: string;
  requiresCard: boolean;
  requiresCvc: boolean;
};

export class HotelBookingError extends Error {
  constructor(
    message: string,
    public providerCode: string | null = null,
    public providerStatus: number | null = null,
  ) {
    super(message);
    this.name = "HotelBookingError";
  }
}

// Corporate email on our own domain. ETG/RateHawk sends net-priced booking
// documents here, so it must be a controlled corporate mailbox — not a personal
// Gmail. Overridable via RATEHAWK_B2B_EMAIL without a redeploy.
const DEFAULT_B2B_CONTACT_EMAIL = "info@amazingfly.ng";

export function b2bContactEmail(): string {
  return process.env["RATEHAWK_B2B_EMAIL"]?.trim() || DEFAULT_B2B_CONTACT_EMAIL;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function resolveBookingRequestIp(explicit?: string): string {
  if (explicit?.trim()) return explicit.trim();
  const forwarded = getRequestHeader("x-forwarded-for")?.split(",")[0]?.trim();
  const resolved =
    explicit?.trim() ||
    getRequestHeader("cf-connecting-ip")?.trim() ||
    getRequestHeader("x-real-ip")?.trim() ||
    forwarded;
  if (!resolved) {
    throw new HotelBookingError(
      "We could not determine the request IP required by the hotel provider. Please retry from the booking page.",
    );
  }
  return resolved;
}

function bookingTimeoutMs(partnerOrderId?: string): number {
  const configured = Number(process.env["RATEHAWK_BOOKING_TIMEOUT_MS"] ?? "");
  const normalTimeout =
    Number.isFinite(configured) && configured >= 10_000 ? configured : DEFAULT_BOOKING_TIMEOUT_MS;

  if (isRateHawkSandbox() && partnerOrderId?.endsWith("_unknown_book_limit")) {
    return Math.max(normalTimeout, SANDBOX_BOOK_LIMIT_TIMEOUT_MS);
  }
  return normalTimeout;
}

async function bookingRequest<T>(path: string, body: unknown) {
  try {
    return await ratehawkRequest<T>(`/api/b2b/v3${path}`, body);
  } catch (error) {
    if (error instanceof RateHawkAuthError) {
      throw new HotelBookingError(
        "Hotel booking is not configured yet. Missing RATEHAWK_KEY_ID / RATEHAWK_API_TOKEN.",
      );
    }
    if (error instanceof RateHawkApiError) {
      throw new HotelBookingError(error.message, error.code, error.status);
    }
    throw error;
  }
}

function errorCode(error: unknown): string {
  return error instanceof HotelBookingError ? (error.providerCode ?? "") : "";
}

function isTransientBookingError(error: unknown): boolean {
  // A network/proxy failure is not a provider answer: the outcome is unknown.
  if (!(error instanceof HotelBookingError)) return true;
  return (
    error.providerCode === "unknown" ||
    error.providerCode === "timeout" ||
    (error.providerStatus !== null && error.providerStatus >= 500)
  );
}

function isRetryableCreateError(error: unknown): boolean {
  const code = errorCode(error);
  return (
    isTransientBookingError(error) ||
    code === "duplicate_reservation" ||
    code === "double_booking_form"
  );
}

function partnerOrderId(scenario?: CertificationScenario | null): string {
  const base = crypto.randomUUID();
  if (!scenario) return base;
  if (!isRateHawkSandbox()) {
    throw new HotelBookingError(
      "Certification scenarios can only be used in the RateHawk sandbox.",
    );
  }
  return `${base}_${scenario}`;
}

async function admin() {
  const { createExternalSupabaseAdmin } = await import("@/lib/external-supabase.server");
  return createExternalSupabaseAdmin();
}

async function upsertBooking(row: Record<string, unknown>): Promise<void> {
  const db = await admin();
  const { error } = await db
    .from("hotel_bookings")
    .upsert({ ...row, updated_at: new Date().toISOString() }, { onConflict: "partner_order_id" });
  if (error) console.error("[hotel-booking] persist failed", error.message);
}

export async function applyBookingStatus(input: {
  partnerOrderId: string;
  status: BookingStatus;
  providerStatus?: string | null;
  orderId?: string | null;
  providerReference?: string | null;
  errorMessage?: string | null;
  payload?: unknown;
}): Promise<void> {
  const db = await admin();
  const { data: existing } = await db
    .from("hotel_bookings")
    .select("status, provider_status")
    .eq("partner_order_id", input.partnerOrderId)
    .maybeSingle();

  const currentRow = existing as { status?: string; provider_status?: string | null } | null;
  const current = currentRow?.status;
  const currentProviderStatus = String(currentRow?.provider_status ?? "").toLowerCase();
  const incomingProviderStatus = String(input.providerStatus ?? "").toLowerCase();
  const replacesLocalTimeout =
    current === "failed" &&
    currentProviderStatus === "booking_timeout" &&
    input.status === "failed" &&
    Boolean(incomingProviderStatus) &&
    !["booking_timeout", "unknown", "timeout", "processing"].includes(incomingProviderStatus);

  if (
    current === "ok" ||
    (current === "failed" && input.status !== "ok" && !replacesLocalTimeout)
  ) {
    return;
  }

  const patch: Record<string, unknown> = {
    status: input.status,
    updated_at: new Date().toISOString(),
  };
  if (input.providerStatus !== undefined) patch["provider_status"] = input.providerStatus;
  if (input.orderId !== undefined && input.orderId !== null) patch["order_id"] = input.orderId;
  if (input.providerReference !== undefined) patch["provider_reference"] = input.providerReference;
  if (input.errorMessage !== undefined) patch["error_message"] = input.errorMessage;
  if (input.payload !== undefined) patch["payload"] = input.payload as never;

  const { error } = await db
    .from("hotel_bookings")
    .update(patch)
    .eq("partner_order_id", input.partnerOrderId);
  if (error) console.error("[hotel-booking] status write failed", error.message);

  if (input.status === "ok") {
    await markRequestBooked(input.partnerOrderId, input.orderId ?? null);
  } else if (input.status === "failed") {
    await markRequestBookingStatus(input.partnerOrderId, "failed");
    await handlePaidBookingFailure(
      input.partnerOrderId,
      incomingProviderStatus,
      input.errorMessage,
    );
  } else {
    await markRequestBookingStatus(input.partnerOrderId, "processing");
  }
}

async function requestIdFor(partnerOrderId: string): Promise<string | null> {
  const db = await admin();
  const { data } = await db
    .from("hotel_bookings")
    .select("request_id")
    .eq("partner_order_id", partnerOrderId)
    .maybeSingle();
  return (data as { request_id?: string | null } | null)?.request_id ?? null;
}

/**
 * A definitive supplier failure on a paid request is refunded automatically.
 * A booking timeout has an UNKNOWN outcome (RateHawk may still confirm it), so
 * it is never auto-refunded; operations are alerted to check it instead.
 */
async function handlePaidBookingFailure(
  partnerOrderId: string,
  providerStatus: string,
  message: string | null | undefined,
) {
  const requestId = await requestIdFor(partnerOrderId);
  if (!requestId) return;
  if (providerStatus === "booking_timeout") {
    const { notifyAdminHotelBookingIssue } = await import("../notifications.server");
    await notifyAdminHotelBookingIssue({
      requestId,
      headline: "Hotel booking outcome UNKNOWN after timeout - check RateHawk before refunding",
      details: [`Partner order ID: ${partnerOrderId}`, message ?? ""],
    });
    return;
  }
  const { refundFailedPaidHotelBooking } = await import("../payment/hotel-refund.server");
  await refundFailedPaidHotelBooking(requestId, `${providerStatus || "failed"}: ${message ?? ""}`);
}

async function markRequestBookingStatus(partnerOrderId: string, status: string) {
  const db = await admin();
  const { data } = await db
    .from("hotel_bookings")
    .select("request_id")
    .eq("partner_order_id", partnerOrderId)
    .maybeSingle();
  const requestId = (data as { request_id?: string | null } | null)?.request_id;
  if (!requestId) return;
  await db.from("service_requests").update({ booking_status: status }).eq("id", requestId);
}

async function markRequestBooked(partnerOrderId: string, orderId: string | null) {
  const db = await admin();
  const { data } = await db
    .from("hotel_bookings")
    .select("request_id, order_id")
    .eq("partner_order_id", partnerOrderId)
    .maybeSingle();
  const row = data as { request_id?: string | null; order_id?: string | null } | null;
  if (!row?.request_id) return;

  const supplierOrderId = orderId ?? row.order_id ?? partnerOrderId;
  // Only the first transition to "confirmed" matches, so polling and the
  // webhook can never send the customer's confirmation email twice.
  const { data: updated, error } = await db
    .from("service_requests")
    .update({
      booking_status: "confirmed",
      hotel_booking_reference: supplierOrderId,
      booking_reference: supplierOrderId,
      pnr: supplierOrderId,
      hotel_booked_at: new Date().toISOString(),
    })
    .eq("id", row.request_id)
    .or("booking_status.is.null,booking_status.neq.confirmed")
    .select("id, payment_status");
  if (error) {
    console.error("[hotel-booking] confirm request failed", error.message);
    return;
  }
  if (!updated?.length) return;

  const { notifyHotelBookingConfirmed, notifyAdminHotelBookingIssue } =
    await import("../notifications.server");
  const paymentStatus = String((updated[0] as { payment_status?: string }).payment_status ?? "");
  if (paymentStatus.startsWith("refund")) {
    // Supplier confirmed after we refunded: a human must cancel or re-charge.
    await notifyAdminHotelBookingIssue({
      requestId: row.request_id,
      headline: "URGENT: hotel booking CONFIRMED after the payment was refunded",
      details: [
        `RateHawk order: ${supplierOrderId}`,
        "Cancel the booking or contact the customer.",
      ],
    });
    return;
  }
  await notifyHotelBookingConfirmed({ requestId: row.request_id, supplierOrderId });
}

export type CreateBookingResult = {
  partnerOrderId: string;
  orderId: string;
  itemId: string | null;
  paymentTypes: BookingFormPaymentOption[];
  attempts: number;
};

function mapBookingFormPaymentTypes(
  values: Array<Record<string, unknown>> | undefined,
): BookingFormPaymentOption[] {
  return (values ?? [])
    .map((value) => ({
      type: String(value["type"] ?? ""),
      amount: String(value["amount"] ?? ""),
      currencyCode: String(value["currency_code"] ?? ""),
      requiresCard: Boolean(value["is_need_credit_card_data"]),
      requiresCvc: Boolean(value["is_need_cvc"]),
    }))
    .filter((value) => value.type && value.amount && value.currencyCode);
}

export async function createBookingProcess(input: {
  bookHash: string;
  requestId?: string | null | undefined;
  userIp?: string | undefined;
  certificationScenario?: CertificationScenario | null | undefined;
}): Promise<CreateBookingResult> {
  let lastError: unknown = null;
  let lastPartnerOrderId = "";

  for (let attempt = 1; attempt <= MAX_CREATE_ATTEMPTS; attempt += 1) {
    const currentPartnerOrderId = partnerOrderId(input.certificationScenario);
    lastPartnerOrderId = currentPartnerOrderId;
    await upsertBooking({
      partner_order_id: currentPartnerOrderId,
      request_id: input.requestId ?? null,
      book_hash: input.bookHash,
      status: "created",
      attempts: attempt,
    });

    try {
      const envelope = await bookingRequest<{
        order_id?: string | number;
        item_id?: string | number;
        payment_types?: Array<Record<string, unknown>>;
      }>("/hotel/order/booking/form/", {
        partner_order_id: currentPartnerOrderId,
        book_hash: input.bookHash,
        language: "en",
        user_ip: resolveBookingRequestIp(input.userIp),
      });
      const data = envelope.data;
      if (!data?.order_id) throw new HotelBookingError("Provider did not return an order id.");

      const result: CreateBookingResult = {
        partnerOrderId: currentPartnerOrderId,
        orderId: String(data.order_id),
        itemId: data.item_id != null ? String(data.item_id) : null,
        paymentTypes: mapBookingFormPaymentTypes(data.payment_types),
        attempts: attempt,
      };
      await upsertBooking({
        partner_order_id: currentPartnerOrderId,
        request_id: input.requestId ?? null,
        book_hash: input.bookHash,
        order_id: result.orderId,
        item_id: result.itemId,
        status: "created",
        attempts: attempt,
        provider_status: envelope.status ?? "ok",
        payload: { payment_types: result.paymentTypes } as never,
      });
      return result;
    } catch (error) {
      lastError = error;
      console.error(
        `[hotel-booking] create attempt ${attempt}/${MAX_CREATE_ATTEMPTS} failed`,
        error instanceof Error ? error.message : error,
      );
      await upsertBooking({
        partner_order_id: currentPartnerOrderId,
        request_id: input.requestId ?? null,
        book_hash: input.bookHash,
        status: "failed",
        attempts: attempt,
        provider_status: errorCode(error) || "create_error",
        error_message: error instanceof Error ? error.message : "Create booking process failed.",
      });
      if (!isRetryableCreateError(error) || attempt === MAX_CREATE_ATTEMPTS) break;
      await sleep(CREATE_RETRY_DELAY_MS * attempt);
    }
  }

  const message =
    lastError instanceof Error
      ? lastError.message
      : "We could not start this booking with the hotel provider.";
  if (lastPartnerOrderId) {
    await applyBookingStatus({
      partnerOrderId: lastPartnerOrderId,
      status: "failed",
      providerStatus: errorCode(lastError) || "create_failed",
      errorMessage: message,
    });
  }
  throw new HotelBookingError(message, errorCode(lastError) || null);
}

export async function startBookingProcess(input: StartBookingInput): Promise<void> {
  const [lead] = input.guests;
  if (!lead) throw new HotelBookingError("At least one guest is required to book.");

  const isNow = input.paymentType === "now";
  const paymentType: Record<string, unknown> = {
    type: input.paymentType,
    amount: String(input.amount),
    currency_code: input.currency.toUpperCase(),
  };
  if (isNow) {
    // ETG credit-card model: the card token refs created via Payota init_partners.
    paymentType["pay_uuid"] = input.payUuid;
    paymentType["init_uuid"] = input.initUuid;
  }

  try {
    const envelope = await bookingRequest("/hotel/order/booking/finish/", {
      // B2B: ETG sends net-priced documents to user.email, so this must be our
      // corporate address. The customer gets Amazingfly's own confirmation.
      user: { email: b2bContactEmail(), phone: input.phone, comment: input.comment ?? "" },
      supplier_data: {
        first_name_original: lead.firstName,
        last_name_original: lead.lastName,
        phone: input.phone,
        email: input.email,
      },
      partner: {
        partner_order_id: input.partnerOrderId,
        // The full amount we sold to the customer (net + markup).
        ...(input.amountSellB2b2c ? { amount_sell_b2b2c: input.amountSellB2b2c } : {}),
      },
      language: "en",
      rooms: [
        {
          guests: input.guests.map((guest) => ({
            first_name: guest.firstName,
            last_name: guest.lastName,
          })),
        },
      ],
      payment_type: paymentType,
      // Required by ETG whenever the chosen rate's payment type is "now".
      ...(isNow && input.returnPath ? { return_path: input.returnPath } : {}),
    });
    await applyBookingStatus({
      partnerOrderId: input.partnerOrderId,
      status: "started",
      providerStatus: envelope.status ?? "processing",
    });
  } catch (error) {
    if (isTransientBookingError(error)) {
      await applyBookingStatus({
        partnerOrderId: input.partnerOrderId,
        status: "processing",
        providerStatus: errorCode(error) || "processing",
        errorMessage: error instanceof Error ? error.message : null,
      });
      return;
    }
    throw error;
  }
}

export type CheckBookingResult = {
  status: BookingStatus;
  providerStatus: string | null;
  percent: number | null;
  message: string | null;
};

async function checkOnce(partnerOrderId: string): Promise<CheckBookingResult> {
  try {
    const envelope = await bookingRequest<{ percent?: number }>(
      "/hotel/order/booking/finish/status/",
      { partner_order_id: partnerOrderId },
    );
    const providerStatus = String(envelope.status ?? "processing").toLowerCase();
    const percent = typeof envelope.data?.percent === "number" ? envelope.data.percent : null;
    if (providerStatus === "ok") {
      return { status: "ok", providerStatus, percent, message: null };
    }
    // "3ds": ETG is waiting for the corporate cardholder to pass the bank's
    // 3-D Secure check. Nothing changes until that happens, and the challenge
    // expires after a few minutes, so callers must surface it immediately.
    return { status: "processing", providerStatus, percent, message: null };
  } catch (error) {
    if (isTransientBookingError(error)) {
      return {
        status: "processing",
        providerStatus: errorCode(error) || "processing",
        percent: null,
        message: error instanceof Error ? error.message : null,
      };
    }
    return {
      status: "failed",
      providerStatus: errorCode(error) || "error",
      percent: null,
      message:
        error instanceof Error
          ? error.message
          : "The hotel provider could not confirm this booking.",
    };
  }
}

export async function checkBookingProcess(
  partnerOrderId: string,
  options: {
    /**
     * Keep polling while ETG reports "3ds" (used after the cardholder returns
     * from the bank). ETG requires polling booking/finish/status until a final
     * status; stopping at "3ds" left paid orders without a final status.
     */
    waitThroughThreeDs?: boolean;
    /** Overrides the polling window (ms). */
    timeoutMs?: number;
  } = {},
): Promise<CheckBookingResult> {
  const deadline = Date.now() + (options.timeoutMs ?? bookingTimeoutMs(partnerOrderId));
  let last: CheckBookingResult = {
    status: "processing",
    providerStatus: "processing",
    percent: null,
    message: null,
  };

  while (Date.now() + CHECK_POLL_DELAY_MS < deadline) {
    last = await checkOnce(partnerOrderId);
    if (last.providerStatus === "3ds" && !options.waitThroughThreeDs) {
      // Return straight away so the 3-D Secure challenge can be completed
      // while it is still valid. Waiting out the booking timeout here made the
      // challenge expire (ETG then auto-cancels: Internal_CronAutocancelThreeDs)
      // and wrongly marked the order failed on our side.
      await applyBookingStatus({
        partnerOrderId,
        status: "processing",
        providerStatus: "3ds",
        errorMessage: null,
      });
      return last;
    }
    if (last.status === "ok" || last.status === "failed") {
      await applyBookingStatus({
        partnerOrderId,
        status: last.status,
        providerStatus: last.providerStatus,
        errorMessage: last.message,
      });
      return last;
    }
    await applyBookingStatus({
      partnerOrderId,
      status: "processing",
      providerStatus: last.providerStatus,
      errorMessage: last.message,
    });
    await sleep(CHECK_POLL_DELAY_MS);
  }

  // ETG explicitly recommends one final request at the booking deadline.
  last = await checkOnce(partnerOrderId);
  if (last.status === "processing" && options.waitThroughThreeDs) {
    // Still in progress after the bank step: report it as processing so the
    // caller polls again, rather than marking a possibly paid order failed.
    await applyBookingStatus({
      partnerOrderId,
      status: "processing",
      providerStatus: last.providerStatus,
      errorMessage: last.message,
    });
    return last;
  }
  if (last.status === "processing") {
    last = {
      status: "failed",
      providerStatus: "booking_timeout",
      percent: last.percent,
      message:
        "The hotel provider did not return a final booking status before the booking timeout.",
    };
  }
  await applyBookingStatus({
    partnerOrderId,
    status: last.status,
    providerStatus: last.providerStatus,
    errorMessage: last.message,
  });
  return last;
}

export async function runBookingSequence(input: {
  bookHash: string;
  requestId?: string | null | undefined;
  userIp?: string | undefined;
  email: string;
  phone: string;
  guests: BookingGuest[];
  paymentType: HotelBookingPaymentType;
  comment?: string;
  certificationScenario?: CertificationScenario | null | undefined;
}): Promise<{ partnerOrderId: string; orderId: string; result: CheckBookingResult }> {
  const created = await createBookingProcess({
    bookHash: input.bookHash,
    requestId: input.requestId ?? null,
    userIp: input.userIp ?? "",
    certificationScenario: input.certificationScenario ?? null,
  });
  return finishCreatedBooking(created, input);
}

/** Runs booking/finish + status check for an already created booking process. */
async function finishCreatedBooking(
  created: Pick<CreateBookingResult, "partnerOrderId" | "orderId" | "paymentTypes">,
  input: {
    email: string;
    phone: string;
    guests: BookingGuest[];
    paymentType: HotelBookingPaymentType;
    comment?: string;
  },
): Promise<{ partnerOrderId: string; orderId: string; result: CheckBookingResult }> {
  const payment = created.paymentTypes.find((option) => option.type === input.paymentType);
  if (!payment) {
    const message =
      "The selected hotel payment method is no longer available. Please choose the rate again.";
    await applyBookingStatus({
      partnerOrderId: created.partnerOrderId,
      status: "failed",
      errorMessage: message,
    });
    throw new HotelBookingError(message);
  }
  const isNow = input.paymentType === "now";
  // Card tokenization is only supported for the "now" (credit-card) model. Any
  // other payment type that unexpectedly needs a card is still refused.
  if (!isNow && (payment.requiresCard || payment.requiresCvc)) {
    const message =
      "This hotel payment method now requires a card guarantee. Secure card tokenization is not enabled yet.";
    await applyBookingStatus({
      partnerOrderId: created.partnerOrderId,
      status: "failed",
      errorMessage: message,
    });
    throw new HotelBookingError(message);
  }

  const amount = Number(payment.amount);
  if (!Number.isFinite(amount) || amount < 0 || payment.currencyCode.length !== 3) {
    const message = "The hotel provider returned an invalid booking payment amount.";
    await applyBookingStatus({
      partnerOrderId: created.partnerOrderId,
      status: "failed",
      errorMessage: message,
    });
    throw new HotelBookingError(message);
  }

  // Credit-card model: register our corporate card with Payota (init_partners)
  // using fresh pay_uuid/init_uuid, then pass the same refs + return_path into finish.
  let payUuid: string | undefined;
  let initUuid: string | undefined;
  let amountSellB2b2c: string | undefined;
  if (isNow) {
    const [lead] = input.guests;
    if (!lead) {
      const message = "At least one guest is required to book.";
      await applyBookingStatus({
        partnerOrderId: created.partnerOrderId,
        status: "failed",
        errorMessage: message,
      });
      throw new HotelBookingError(message);
    }
    payUuid = crypto.randomUUID();
    initUuid = crypto.randomUUID();
    amountSellB2b2c = (amount * (1 + hotelMarkupPercent() / 100)).toFixed(2);
    try {
      await payotaInitPartners({
        objectId: created.orderId,
        payUuid,
        initUuid,
        firstName: lead.firstName,
        lastName: lead.lastName,
        isCvcRequired: payment.requiresCvc,
        card: readCorporateCard(),
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Could not register the payment card with the hotel provider.";
      await applyBookingStatus({
        partnerOrderId: created.partnerOrderId,
        status: "failed",
        providerStatus: "card_token_failed",
        errorMessage: message,
      });
      throw new HotelBookingError(message);
    }
  }

  try {
    await startBookingProcess({
      partnerOrderId: created.partnerOrderId,
      email: input.email,
      phone: input.phone,
      guests: input.guests,
      amount,
      currency: payment.currencyCode,
      paymentType: input.paymentType,
      comment: input.comment ?? "",
      ...(isNow
        ? {
            payUuid,
            initUuid,
            returnPath: hotelReturnPath(created.partnerOrderId),
            amountSellB2b2c,
          }
        : {}),
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "The hotel provider could not start this booking.";
    await applyBookingStatus({
      partnerOrderId: created.partnerOrderId,
      status: "failed",
      providerStatus: errorCode(error) || "start_failed",
      errorMessage: message,
    });
    throw error;
  }

  const result = await checkBookingProcess(created.partnerOrderId);
  return { partnerOrderId: created.partnerOrderId, orderId: created.orderId, result };
}

type StoredHotelBooking = {
  bookHash: string;
  searchBookHash: string | null;
  guests: BookingGuest[];
  email: string;
  phone: string;
  providerAmount: number | null;
  providerCurrency: string | null;
  certificationScenario: CertificationScenario | null;
};

/** Loads and validates everything needed to book a stored hotel request. */
async function loadStoredHotelBooking(
  requestId: string,
  expectedPaymentType: HotelBookingPaymentType,
): Promise<StoredHotelBooking> {
  const db = await admin();
  const { data: request, error: requestError } = await db
    .from("service_requests")
    .select("*")
    .eq("id", requestId)
    .maybeSingle();
  if (requestError || !request)
    throw new HotelBookingError("We could not find this hotel booking request.");

  const row = request as Record<string, unknown>;
  const category = String(row["service_category"] ?? "").toLowerCase();
  if (
    category !== "hotels" &&
    !String(row["service_type"] ?? "")
      .toLowerCase()
      .includes("hotel")
  ) {
    throw new HotelBookingError("This request is not a hotel booking.");
  }

  const bookHash = String(row["hotel_book_hash"] ?? "").trim();
  if (!bookHash)
    throw new HotelBookingError("This hotel rate no longer has a confirmed booking hash.");
  if (String(row["hotel_payment_type"] ?? "") !== expectedPaymentType) {
    throw new HotelBookingError(
      "The selected hotel payment method does not match this booking action.",
    );
  }
  if (row["hotel_payment_requires_card"]) {
    throw new HotelBookingError(
      "This rate requires a card guarantee. Secure card tokenization is not enabled yet.",
    );
  }
  const roomCount = Number(row["hotel_rooms"] ?? 1);
  if (roomCount !== 1) {
    throw new HotelBookingError(
      "Online RateHawk confirmation currently supports one room per booking. Please use one room or contact support for a multi-room stay.",
    );
  }

  const guestCount = Math.max(1, Number(row["hotel_guests"] ?? row["traveller_count"] ?? 1));
  const { data: passengerRows, error: passengerError } = await db
    .from("booking_passengers")
    .select("first_name, last_name, created_at")
    .eq("request_id", requestId)
    .order("created_at", { ascending: true });
  if (passengerError) throw new HotelBookingError("We could not load the hotel guest details.");

  const guests = ((passengerRows ?? []) as Record<string, unknown>[])
    .map((guest) => ({
      firstName: String(guest["first_name"] ?? "").trim(),
      lastName: String(guest["last_name"] ?? "").trim(),
    }))
    .filter((guest) => guest.firstName && guest.lastName);
  if (guests.length !== guestCount) {
    throw new HotelBookingError(
      `Please provide traveller details for all ${guestCount} hotel guest(s) before booking.`,
    );
  }

  const email = String(row["email"] ?? "").trim();
  const phone = String(row["phone"] ?? "").trim();
  if (!email || !phone || phone === "—") {
    throw new HotelBookingError("A booking contact email and phone number are required.");
  }

  const providerAmount = Number(row["hotel_provider_payment_amount"]);
  const providerCurrency = String(row["hotel_provider_payment_currency"] ?? "")
    .trim()
    .toUpperCase();
  const searchBookHash = String(row["hotel_search_book_hash"] ?? "").trim();
  return {
    bookHash,
    searchBookHash: searchBookHash || null,
    guests,
    email,
    phone,
    providerAmount: Number.isFinite(providerAmount) && providerAmount > 0 ? providerAmount : null,
    providerCurrency: providerCurrency.length === 3 ? providerCurrency : null,
    certificationScenario: CERTIFICATION_SCENARIOS.includes(
      row["hotel_certification_scenario"] as CertificationScenario,
    )
      ? (row["hotel_certification_scenario"] as CertificationScenario)
      : null,
  };
}

type LatestHotelBooking = {
  partner_order_id: string;
  status: BookingStatus;
  order_id?: string | null;
  payload?: { payment_types?: BookingFormPaymentOption[] } | null;
  created_at?: string | null;
};

async function latestHotelBooking(requestId: string): Promise<LatestHotelBooking | null> {
  const db = await admin();
  const { data } = await db
    .from("hotel_bookings")
    .select("partner_order_id, status, order_id, payload, created_at")
    .eq("request_id", requestId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as LatestHotelBooking | null) ?? null;
}

/** A reserved (booking/form) process is reused for payment within this window. */
const RESERVATION_REUSE_MS = 20 * 60 * 1000;

/**
 * Called when the post-payment booking step threw. Refunds only when there is
 * no supplier booking in flight (none created, or it definitively failed).
 */
export async function refundIfPaidBookingDidNotStart(requestId: string, reason: string) {
  const latest = await latestHotelBooking(requestId);
  if (latest && latest.status !== "failed") return; // still in flight or confirmed
  const db = await admin();
  const { data } = await db
    .from("hotel_bookings")
    .select("provider_status")
    .eq("partner_order_id", latest?.partner_order_id ?? "")
    .maybeSingle();
  if ((data as { provider_status?: string | null } | null)?.provider_status === "booking_timeout")
    return;
  const { refundFailedPaidHotelBooking } = await import("../payment/hotel-refund.server");
  await refundFailedPaidHotelBooking(requestId, reason);
}

/** Re-runs prebook for a hotelpage hash; null when unavailable or not stored. */
async function freshPrebookHash(searchBookHash: string | null): Promise<string | null> {
  if (!searchBookHash) return null;
  try {
    const envelope = await bookingRequest<{ hotels?: { rates?: { book_hash?: string }[] }[] }>(
      "/hotel/prebook/",
      { hash: searchBookHash, price_increase_percent: 10 },
    );
    return envelope.data?.hotels?.[0]?.rates?.[0]?.book_hash ?? null;
  } catch (error) {
    console.error("[hotel-booking] pre-payment re-prebook failed", errorCode(error));
    return null;
  }
}

export type HotelReservationCheck =
  { ok: true; partnerOrderId: string } | { ok: false; message: string };

/**
 * Runs BEFORE the customer is charged: creates the RateHawk booking process
 * (booking/form) so an unavailable or re-priced rate is caught while no money
 * has been taken. Payment is only started when this succeeds.
 */
export async function reserveHotelBeforePayment(
  requestId: string,
  userIp?: string,
): Promise<HotelReservationCheck> {
  let stored: StoredHotelBooking;
  try {
    stored = await loadStoredHotelBooking(requestId, "deposit");
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error ? error.message : "This hotel booking is not ready for payment.",
    };
  }

  const existing = await latestHotelBooking(requestId);
  if (existing && ["started", "processing", "ok"].includes(existing.status)) {
    return {
      ok: false,
      message: "This hotel booking is already being processed. No new payment is needed.",
    };
  }
  const reusable =
    existing?.status === "created" &&
    existing.order_id &&
    existing.payload?.payment_types?.length &&
    Date.now() - Date.parse(existing.created_at ?? "") < RESERVATION_REUSE_MS;
  if (reusable) return { ok: true, partnerOrderId: existing.partner_order_id };

  const unavailable =
    "Sorry, this room is no longer available at this price. You have not been charged. Please go back and choose another room.";
  // Prebook hashes go stale within minutes (the customer fills in traveller
  // details in between), so re-prebook the selected rate right now and reserve
  // with the fresh hash immediately.
  const freshHash = (await freshPrebookHash(stored.searchBookHash)) ?? stored.bookHash;
  if (freshHash !== stored.bookHash) {
    const db = await admin();
    await db.from("service_requests").update({ hotel_book_hash: freshHash }).eq("id", requestId);
  }

  let created: CreateBookingResult;
  try {
    created = await createBookingProcess({
      bookHash: freshHash,
      requestId,
      userIp: userIp ?? "",
      certificationScenario: stored.certificationScenario,
    });
  } catch (error) {
    console.error(
      "[hotel-booking] pre-payment reservation failed",
      errorCode(error),
      error instanceof Error ? error.message : error,
    );
    return { ok: false, message: unavailable };
  }

  const deposit = created.paymentTypes.find((option) => option.type === "deposit");
  const depositAmount = Number(deposit?.amount);
  const priceRose =
    stored.providerAmount !== null &&
    stored.providerCurrency !== null &&
    deposit !== undefined &&
    (deposit.currencyCode.toUpperCase() !== stored.providerCurrency ||
      depositAmount > stored.providerAmount + 0.01);
  if (
    !deposit ||
    deposit.requiresCard ||
    deposit.requiresCvc ||
    !Number.isFinite(depositAmount) ||
    priceRose
  ) {
    await applyBookingStatus({
      partnerOrderId: created.partnerOrderId,
      status: "failed",
      providerStatus: priceRose ? "price_changed_before_payment" : "payment_type_unavailable",
      errorMessage: "Rate changed before payment; customer was not charged.",
    });
    return { ok: false, message: unavailable };
  }
  return { ok: true, partnerOrderId: created.partnerOrderId };
}

export async function bookStoredHotelRequest(
  requestId: string,
  expectedPaymentType: HotelBookingPaymentType,
  certificationScenario?: CertificationScenario | null,
  userIp?: string,
): Promise<{ partnerOrderId: string; orderId: string | null; status: BookingStatus }> {
  const db = await admin();
  const existing = await latestHotelBooking(requestId);
  const reserved =
    existing?.status === "created" && existing.order_id && existing.payload?.payment_types?.length
      ? existing
      : null;
  if (existing && ["started", "processing", "ok"].includes(existing.status)) {
    return {
      partnerOrderId: existing.partner_order_id,
      orderId: existing.order_id ?? null,
      status: existing.status,
    };
  }
  // A failed, interrupted or incomplete attempt is not terminal: a reserved
  // process is finished below, anything else gets a fresh booking process.

  const stored = await loadStoredHotelBooking(requestId, expectedPaymentType);

  if (reserved) {
    // Paystack webhook and browser callback can both get here: only the caller
    // that moves the reserved process out of "created" may finish it.
    const { data: claimed } = await db
      .from("hotel_bookings")
      .update({ status: "started", updated_at: new Date().toISOString() })
      .eq("partner_order_id", reserved.partner_order_id)
      .eq("status", "created")
      .select("partner_order_id");
    if (!claimed?.length) {
      return {
        partnerOrderId: reserved.partner_order_id,
        orderId: reserved.order_id ?? null,
        status: "started",
      };
    }
  }

  await db.from("service_requests").update({ booking_status: "processing" }).eq("id", requestId);
  try {
    const bookingInput = {
      email: stored.email,
      phone: stored.phone,
      guests: stored.guests,
      paymentType: expectedPaymentType,
    };
    // Finish the process reserved before payment; otherwise create one now.
    const booked = reserved
      ? await finishCreatedBooking(
          {
            partnerOrderId: reserved.partner_order_id,
            orderId: String(reserved.order_id),
            paymentTypes: reserved.payload?.payment_types ?? [],
          },
          bookingInput,
        )
      : await runBookingSequence({
          ...bookingInput,
          bookHash: stored.bookHash,
          requestId,
          certificationScenario: certificationScenario ?? null,
          userIp,
        });
    return {
      partnerOrderId: booked.partnerOrderId,
      orderId: booked.orderId,
      status: booked.result.status,
    };
  } catch (error) {
    await db.from("service_requests").update({ booking_status: "failed" }).eq("id", requestId);
    throw error;
  }
}

export async function cancelStoredHotelRequest(
  requestId: string,
): Promise<{ partnerOrderId: string; cancelled: true }> {
  const db = await admin();
  const { data: booking } = await db
    .from("hotel_bookings")
    .select("partner_order_id, status")
    .eq("request_id", requestId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const row = booking as { partner_order_id?: string; status?: string } | null;
  if (!row?.partner_order_id)
    throw new HotelBookingError("We could not find a RateHawk booking to cancel.");
  if (row.status !== "ok")
    throw new HotelBookingError("Only a successfully confirmed hotel booking can be cancelled.");

  try {
    await bookingRequest("/hotel/order/cancel/", { partner_order_id: row.partner_order_id });
  } catch (error) {
    // A retry after a timed-out first attempt: RateHawk already cancelled it.
    const code = errorCode(error);
    if (!(code.includes("already") && code.includes("cancel"))) throw error;
  }
  await db
    .from("hotel_bookings")
    .update({ provider_status: "cancelled", updated_at: new Date().toISOString() })
    .eq("partner_order_id", row.partner_order_id);
  await db.from("service_requests").update({ booking_status: "cancelled" }).eq("id", requestId);
  await db.from("request_updates").insert({
    request_id: requestId,
    status: "cancelled",
    message: "Hotel booking cancelled with RateHawk.",
  });
  const { notifyHotelBookingCancelled } = await import("../notifications.server");
  await notifyHotelBookingCancelled({ requestId });
  return { partnerOrderId: row.partner_order_id, cancelled: true };
}

/**
 * Cancels a RateHawk order by partner_order_id (e.g. an admin test booking
 * that has no service request). Refundable rates are refunded to the card by
 * ETG. An "already cancelled" reply counts as success.
 */
export async function cancelProviderOrder(
  partnerOrderId: string,
): Promise<{ alreadyCancelled: boolean }> {
  let alreadyCancelled = false;
  try {
    await bookingRequest("/hotel/order/cancel/", { partner_order_id: partnerOrderId });
  } catch (error) {
    const code = errorCode(error);
    if (!(code.includes("already") && code.includes("cancel"))) throw error;
    alreadyCancelled = true;
  }
  const db = await admin();
  await db
    .from("hotel_bookings")
    .update({ provider_status: "cancelled", updated_at: new Date().toISOString() })
    .eq("partner_order_id", partnerOrderId);
  return { alreadyCancelled };
}
