/** Client-callable wrappers around the RateHawk hotel booking sequence. */
import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { z } from "zod";

const certificationScenario = z
  .enum(["unknown_success", "unknown_soldout", "unknown_book_limit"])
  .nullable()
  .optional();

const partnerOrderId = z.string().trim().min(3).max(256);

const checkInput = z.object({ partnerOrderId }).strict();
const requestInput = z.object({ request_id: z.string().uuid() }).strict();
const reserveInput = z
  .object({ request_id: z.string().uuid(), certificationScenario })
  .strict();

export type CheckBookingPayload =
  | {
      ok: true;
      status: "ok" | "processing" | "failed";
      providerStatus: string | null;
      percent: number | null;
      message: string | null;
    }
  | { ok: false; error: string };

export type StoredHotelBookingPayload =
  | {
      ok: true;
      status: "created" | "started" | "processing" | "ok" | "failed";
      partnerOrderId: string;
      orderId: string | null;
    }
  | { ok: false; error: string };

export type CancelHotelBookingPayload =
  | { ok: true; partnerOrderId: string }
  | { ok: false; error: string };

function toMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function currentRequestIp(): string | undefined {
  const forwarded = getRequestHeader("x-forwarded-for")?.split(",")[0]?.trim();
  return (
    getRequestHeader("cf-connecting-ip")?.trim() ||
    getRequestHeader("x-real-ip")?.trim() ||
    forwarded ||
    undefined
  );
}

/**
 * Called by the 3-D Secure return page: keeps polling booking/finish/status
 * (through the "3ds" state) until ETG returns a final status, as ETG requires.
 * Each call polls for up to 45 s; the page calls again while it is processing.
 * The partner_order_id is an unguessable UUID and only a status is returned.
 */
export const confirmHotelPaymentAfterThreeDs = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) => checkInput.parse(data))
  .handler(async ({ data }): Promise<CheckBookingPayload> => {
    const { checkBookingProcess } = await import("./hotel-booking.server");
    try {
      const result = await checkBookingProcess(data.partnerOrderId, {
        waitThroughThreeDs: true,
        timeoutMs: 45_000,
      });
      return {
        ok: true,
        status:
          result.status === "created" || result.status === "started"
            ? "processing"
            : result.status,
        providerStatus: result.providerStatus,
        percent: result.percent,
        message: result.message,
      };
    } catch (error) {
      console.error("[Hotels] post-3DS status check failed", error);
      return { ok: false, error: toMessage(error, "We could not read the booking status.") };
    }
  });

async function ownedHotelRequest(requestId: string) {
  const { requireUser } = await import("../auth.server");
  const { createExternalSupabaseAdmin } = await import("../external-supabase.server");
  const { user } = await requireUser();
  const db = createExternalSupabaseAdmin();
  const { data: request } = await db
    .from("service_requests")
    .select("user_id, service_category, service_type")
    .eq("id", requestId)
    .maybeSingle();
  if (!request || String((request as Record<string, unknown>)["user_id"] ?? "") !== user.id) {
    return { ok: false as const, db, user };
  }
  return { ok: true as const, db, user };
}

/**
 * Customer action for a RateHawk `hotel` payment type (reserve now / pay at property).
 * Disabled: under the ETG B2B contract regular hotel bookings use Deposit only.
 * Visa Hotel Reservation uses its own card-guarantee flow and is unaffected.
 */
const PAY_AT_PROPERTY_ENABLED = false;

export const reserveHotelAtProperty = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) => reserveInput.parse(data))
  .handler(async ({ data }): Promise<StoredHotelBookingPayload> => {
    if (!PAY_AT_PROPERTY_ENABLED) {
      return {
        ok: false,
        error: "Pay at property is not available. Please choose another room and pay now.",
      };
    }
    const owned = await ownedHotelRequest(data.request_id);
    if (!owned.ok) {
      return { ok: false, error: "We could not find that hotel booking on your account." };
    }
    const { bookStoredHotelRequest } = await import("./hotel-booking.server");
    try {
      const result = await bookStoredHotelRequest(
        data.request_id,
        "hotel",
        data.certificationScenario ?? null,
        currentRequestIp(),
      );
      return {
        ok: true,
        status: result.status,
        partnerOrderId: result.partnerOrderId,
        orderId: result.orderId,
      };
    } catch (error) {
      console.error("[Hotels] pay-at-property booking failed", error);
      return {
        ok: false,
        error: toMessage(error, "We could not reserve this hotel at the property rate."),
      };
    }
  });

/** Cancel a confirmed RateHawk hotel booking owned by the signed-in customer. */
export const cancelHotelBooking = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) => requestInput.parse(data))
  .handler(async ({ data }): Promise<CancelHotelBookingPayload> => {
    const owned = await ownedHotelRequest(data.request_id);
    if (!owned.ok) {
      return { ok: false, error: "We could not find that hotel booking on your account." };
    }
    const { cancelStoredHotelRequest } = await import("./hotel-booking.server");
    try {
      const result = await cancelStoredHotelRequest(data.request_id);
      return { ok: true, partnerOrderId: result.partnerOrderId };
    } catch (error) {
      console.error("[Hotels] cancellation failed", error);
      return { ok: false, error: toMessage(error, "We could not cancel this hotel booking.") };
    }
  });
