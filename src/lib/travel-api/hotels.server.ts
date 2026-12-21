/**
 * Server-only RateHawk / ETG B2B v3 hotel client.
 * Supports regular region search plus direct HID search used during certification.
 */

import {
  RateHawkApiError,
  RateHawkAuthError,
  contentBaseUrl,
  ratehawkFetch,
} from "@/lib/ratehawk.server";
import type {
  CancellationPenalty,
  CancellationPolicy,
  HotelPayableTax,
  HotelPaymentOption,
  HotelPaymentType,
  HotelResult,
  HotelSearchRequest,
  RoomResult,
} from "./hotel.types";
import { formatHotelMetapolicy, stripHtml, type HotelPolicySection } from "./hotel-metapolicy";

export class HotelApiNotConfiguredError extends Error {
  constructor(missing: string[]) {
    super(`Hotel search is not configured yet. Missing ${missing.join(", ")}.`);
    this.name = "HotelApiNotConfiguredError";
  }
}

export class HotelApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HotelApiError";
  }
}

const SUPPORTED_CURRENCIES = new Set(["USD", "EUR", "GBP", "AED", "PLN", "RUB"]);
const MAX_RATES_PER_HOTEL = 2;
const MAX_HOTELS = 12;
const PREBOOK_PRICE_INCREASE_PERCENT = 10;

function providerCurrency(requested: string | undefined): string {
  const code = (requested ?? "USD").toUpperCase();
  return SUPPORTED_CURRENCIES.has(code) ? code : "USD";
}

/** ETG search-side failures that are usually transient; retried once. */
const TRANSIENT_SEARCH_ERRORS = new Set(["core_search_error", "timeout", "unknown"]);

async function rateHawkFetch<T>(path: string, body: unknown): Promise<T | null> {
  try {
    try {
      return await ratehawkFetch<T>(`/api/b2b/v3${path}`, body);
    } catch (error) {
      if (
        path.startsWith("/search/") &&
        error instanceof RateHawkApiError &&
        TRANSIENT_SEARCH_ERRORS.has(error.code)
      ) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return await ratehawkFetch<T>(`/api/b2b/v3${path}`, body);
      }
      throw error;
    }
  } catch (error) {
    if (error instanceof RateHawkAuthError) {
      throw new HotelApiNotConfiguredError(["RATEHAWK_KEY_ID", "RATEHAWK_API_TOKEN"]);
    }
    if (error instanceof RateHawkApiError) {
      if (error.status === 401 || error.status === 403) {
        throw new HotelApiError("Hotel provider rejected our credentials. Please contact support.");
      }
      if (error.status === 429) {
        throw new HotelApiError("Too many hotel searches right now. Please retry shortly.");
      }
      throw new HotelApiError(friendlyProviderError(error.code, error.status));
    }
    throw new HotelApiError("Could not reach the hotel provider. Please try again.");
  }
}

function friendlyProviderError(code: string | null | undefined, status: number): string {
  switch (code) {
    case "invalid_params":
    case "invalid_checkin":
    case "invalid_checkout":
      return "Please check your travel dates and guest details and try again.";
    case "unsupported_currency":
      return "That currency isn't supported for hotel pricing.";
    case "decode_error":
    case "invalid_auth":
      return "Hotel provider rejected our credentials. Please contact support.";
    case "hotels_not_found":
    case "no_results":
      return "No hotels are available for those dates.";
    case "core_search_error":
      return "The hotel provider could not complete this search right now. Please try again in a moment, or try different dates.";
    default:
      return `Hotel search failed (${code ?? status}). Please try again.`;
  }
}

export function nightsBetween(checkIn: string, checkOut: string): number {
  const start = Date.parse(checkIn);
  const end = Date.parse(checkOut);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  return Math.round((end - start) / 86_400_000);
}

function assertValidStay(request: HotelSearchRequest): number {
  const nights = nightsBetween(request.checkInDate, request.checkOutDate);
  if (!nights) {
    throw new HotelApiError("Please choose a check-out date that is after the check-in date.");
  }
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  if (Date.parse(request.checkInDate) < today.getTime()) {
    throw new HotelApiError("Check-in date cannot be in the past.");
  }
  const expectedChildren = request.guests.children ?? 0;
  const childAges = request.guests.childAges ?? [];
  if (childAges.length !== expectedChildren) {
    throw new HotelApiError("Please provide the exact age of every child.");
  }
  return nights;
}

/** RateHawk expects guests grouped per room. */
function buildGuests(request: HotelSearchRequest) {
  const rooms = Math.max(1, request.rooms || 1);
  const adults = Math.max(1, request.guests.adults || 1);
  const childAges = request.guests.childAges ?? [];
  const perRoomAdults = Math.max(1, Math.ceil(adults / rooms));

  return Array.from({ length: rooms }, (_, index) => ({
    adults: index === rooms - 1 ? Math.max(1, adults - perRoomAdults * (rooms - 1)) : perRoomAdults,
    children: index === 0 ? childAges : [],
  }));
}

type RhDailyPrice = { amount?: string; currency_code?: string };

type RhPaymentType = {
  type?: string;
  amount?: string;
  currency_code?: string;
  show_amount?: string;
  show_currency_code?: string;
  is_need_credit_card_data?: boolean;
  is_need_cvc?: boolean;
  cancellation_penalties?: {
    free_cancellation_before?: string | null;
    policies?: {
      start_at?: string | null;
      end_at?: string | null;
      amount_charge?: string;
      amount_show?: string;
    }[];
  };
  tax_data?: {
    taxes?: {
      name?: string;
      included_by_supplier?: boolean;
      amount?: string;
      currency_code?: string;
    }[];
  };
};

type RhRate = {
  match_hash?: string;
  book_hash?: string;
  room_name?: string;
  meal?: string;
  room_data_info?: { types?: { bedding_type?: string } };
  /** Unique room identifier within the hotel; matched against room_groups. */
  rg_ext?: Record<string, number>;
  room_data_trans?: {
    main_room_type?: string;
    main_name?: string;
    bathroom?: string | null;
    bedding_type?: string | null;
    misc_room_type?: string | null;
  };
  amenities_data?: string[];
  payment_options?: { payment_types?: RhPaymentType[] };
  daily_prices?: RhDailyPrice[] | string[];
};

type RhSerpHotel = { id?: string; hid?: number; rates?: RhRate[] };

type RhHotelInfo = {
  id?: string;
  hid?: number;
  name?: string;
  star_rating?: number;
  address?: string;
  region?: { name?: string; country_code?: string };
  latitude?: number;
  longitude?: number;
  images?: string[];
  images_ext?: { url?: string }[];
  amenity_groups?: { group_name?: string; amenities?: string[] }[];
  description_struct?: { title?: string; paragraphs?: string[] }[];
  policy_struct?: { title?: string; paragraphs?: string[] }[];
  check_in_time?: string | null;
  check_out_time?: string | null;
  room_groups?: RhRoomGroup[];
  /** Our cache format version; older cached rows are refreshed. */
  cache_version?: number;
  metapolicy_struct?: unknown;
  metapolicy_extra_info?: string | null;
};

type RhRoomGroup = {
  room_group_id?: number;
  name?: string;
  name_struct?: { main_name?: string; bedding_type?: string | null; bathroom?: string | null };
  rg_ext?: Record<string, number>;
  images?: string[];
  images_ext?: { url?: string }[];
  room_amenities?: string[];
};

/** Bump when trimHotelInfo keeps new fields so stale cached rows refresh. */
const HOTEL_CONTENT_CACHE_VERSION = 2;

type RoomContext = { groups?: RhRoomGroup[] | undefined; guests?: number | undefined };

type HotelRef = { id?: string; hid?: number };

function parseHotelRef(value: string): HotelRef {
  const trimmed = value.trim();
  const match = trimmed.match(/^(?:hid:)?(\d{6,10})$/i);
  if (match?.[1]) return { hid: Number(match[1]) };
  return { id: trimmed };
}

function refKey(ref: HotelRef): string {
  return ref.hid ? `hid:${ref.hid}` : (ref.id ?? "");
}

function serpRef(hotel: RhSerpHotel): string {
  return hotel.hid ? `hid:${hotel.hid}` : (hotel.id ?? "");
}

function imageUrl(template: string | undefined, size = "640x400"): string | null {
  if (!template) return null;
  return template.replace("{size}", size);
}

function hotelImages(info: RhHotelInfo | undefined): string[] {
  const templates = [
    ...(info?.images ?? []),
    ...((info?.images_ext ?? []).map((image) => image.url).filter(Boolean) as string[]),
  ];
  return Array.from(
    new Set(templates.map((template) => imageUrl(template)).filter(Boolean)),
  ) as string[];
}

function isPaymentType(value: string | undefined): value is HotelPaymentType {
  return value === "deposit" || value === "hotel" || value === "now";
}

function numberOrZero(value: string | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function mapPaymentOptions(rate: RhRate, fallbackCurrency: string): HotelPaymentOption[] {
  const mapped: HotelPaymentOption[] = [];
  for (const option of rate.payment_options?.payment_types ?? []) {
    if (!isPaymentType(option.type)) continue;
    const currency = option.currency_code ?? fallbackCurrency;
    const showCurrency = option.show_currency_code ?? currency;
    mapped.push({
      type: option.type,
      amount: numberOrZero(option.amount),
      currency,
      showAmount: numberOrZero(option.show_amount ?? option.amount),
      showCurrency,
      requiresCard: Boolean(option.is_need_credit_card_data),
      requiresCvc: Boolean(option.is_need_cvc),
    });
  }
  return mapped;
}

function ratePrice(rate: RhRate, fallbackCurrency: string): { price: number; currency: string } {
  const option = rate.payment_options?.payment_types?.[0];
  const amount = numberOrZero(option?.show_amount ?? option?.amount);
  const currency = option?.show_currency_code ?? option?.currency_code ?? fallbackCurrency;
  return { price: amount, currency };
}

/** ETG returns UTC+0 times without a zone suffix; make that explicit. */
function utcTimestamp(value: string | null | undefined): string | null {
  if (!value) return null;
  return /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`;
}

function mapCancellation(rate: RhRate, fallbackCurrency: string): CancellationPolicy {
  const option = rate.payment_options?.payment_types?.[0];
  const penalties = option?.cancellation_penalties;
  const freeUntil = utcTimestamp(penalties?.free_cancellation_before);
  const currency = option?.show_currency_code ?? option?.currency_code ?? fallbackCurrency;
  const periods: CancellationPenalty[] = (penalties?.policies ?? []).map((policy) => ({
    startAt: utcTimestamp(policy.start_at),
    endAt: utcTimestamp(policy.end_at),
    amount: numberOrZero(policy.amount_show ?? policy.amount_charge),
    currency,
  }));
  return {
    // A free-cancellation deadline that has already passed is not refundable now.
    refundable: Boolean(freeUntil && Date.parse(freeUntil) > Date.now()),
    freeCancellationUntil: freeUntil,
    description: freeUntil ? `Free cancellation until ${freeUntil}` : "Non-refundable rate",
    penalties: periods,
  };
}

function mapPayableTaxes(rate: RhRate): HotelPayableTax[] {
  const taxes = rate.payment_options?.payment_types?.[0]?.tax_data?.taxes ?? [];
  return taxes
    .filter((tax) => tax.included_by_supplier === false)
    .map((tax) => ({
      name: humanise(tax.name ?? "Local tax"),
      amount: numberOrZero(tax.amount),
      currency: (tax.currency_code ?? "").toUpperCase(),
    }))
    .filter((tax) => tax.amount > 0 && tax.currency);
}

/**
 * ETG: room images/amenities may only be taken from a static room group whose
 * rg_ext matches the rate's rg_ext on every field; otherwise use the rate's own
 * amenities_data / room_name / room_data_trans.
 */
export function matchRoomGroup(
  rgExt: Record<string, number> | undefined,
  groups: RhRoomGroup[] | undefined,
): RhRoomGroup | null {
  if (!rgExt || !groups?.length) return null;
  return (
    groups.find((group) => {
      if (!group.rg_ext) return false;
      const keys = new Set([...Object.keys(rgExt), ...Object.keys(group.rg_ext)]);
      return [...keys].every((key) => (rgExt[key] ?? 0) === (group.rg_ext?.[key] ?? 0));
    }) ?? null
  );
}

function roomGroupImages(group: RhRoomGroup | null): string[] {
  if (!group) return [];
  const templates = [
    ...(group.images ?? []),
    ...((group.images_ext ?? []).map((image) => image.url).filter(Boolean) as string[]),
  ];
  return Array.from(new Set(templates.map((t) => imageUrl(t)).filter(Boolean) as string[])).slice(
    0,
    6,
  );
}

function mapRate(rate: RhRate, fallbackCurrency: string, context: RoomContext = {}): RoomResult {
  const { price, currency } = ratePrice(rate, fallbackCurrency);
  const name = rate.room_name ?? "Standard room";
  const group = matchRoomGroup(rate.rg_ext, context.groups);
  const trans = rate.room_data_trans;
  const bedType =
    group?.name_struct?.bedding_type ||
    trans?.bedding_type ||
    rate.room_data_info?.types?.bedding_type ||
    "";
  const amenities =
    (group?.room_amenities?.length ? group.room_amenities : rate.amenities_data) ?? [];
  const images = roomGroupImages(group);
  return {
    roomId: rate.book_hash ?? rate.match_hash ?? name,
    bookHash: rate.book_hash ?? null,
    roomName: name,
    roomType: group?.name_struct?.main_name || trans?.main_room_type || name,
    bedType: bedType ? humanise(bedType) : "",
    // Rates are returned for the searched occupancy; rg_ext.capacity is a
    // room-class code, not a reliable guest count.
    capacity: context.guests || rate.rg_ext?.["capacity"] || 2,
    ...(images.length ? { images } : {}),
    ...(amenities.length
      ? { amenities: Array.from(new Set(amenities.map(humanise))).slice(0, 10) }
      : {}),
    ...(trans?.bathroom ? { bathroom: humanise(trans.bathroom) } : {}),
    cancellationPolicy: mapCancellation(rate, fallbackCurrency),
    ...(rate.meal ? { boardType: mealLabel(rate.meal) } : {}),
    price,
    currency,
    paymentOptions: mapPaymentOptions(rate, fallbackCurrency),
    taxesPayableAtHotel: mapPayableTaxes(rate),
  };
}

function guestCount(request: HotelSearchRequest): number {
  return Math.max(1, request.guests.adults || 1) + (request.guests.children ?? 0);
}

function mealLabel(meal: string): string {
  return meal === "nomeal" ? "Room only" : humanise(meal);
}

function humanise(value: string): string {
  const text = value.replace(/[-_]/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function mapHotel(
  serp: RhSerpHotel,
  info: RhHotelInfo | undefined,
  request: HotelSearchRequest,
  nights: number,
): HotelResult {
  const currency = providerCurrency(request.currency);
  const context: RoomContext = { groups: info?.room_groups, guests: guestCount(request) };
  const rooms = (serp.rates ?? [])
    .map((rate) => mapRate(rate, currency, context))
    .sort((a, b) => a.price - b.price)
    .slice(0, MAX_RATES_PER_HOTEL);
  const cheapest = rooms[0] ?? null;
  const images = hotelImages(info);
  const amenities = (info?.amenity_groups ?? []).flatMap((g) => g.amenities ?? []);
  const hotelId = serpRef(serp) || (info?.hid ? `hid:${info.hid}` : (info?.id ?? ""));

  return {
    hotelId,
    hotelName: info?.name ?? hotelId,
    hotelImage: images[0] ?? null,
    images,
    rating: info?.star_rating ?? 0,
    reviewScore: null,
    reviewCount: null,
    location: info?.region?.name ?? request.destination,
    address: info?.address ?? "",
    latitude: info?.latitude ?? null,
    longitude: info?.longitude ?? null,
    rooms,
    amenities: Array.from(new Set(amenities)).slice(0, 30),
    price: cheapest?.price ?? 0,
    currency: cheapest?.currency ?? currency,
    availability: rooms.length > 0,
    checkInDate: request.checkInDate,
    checkOutDate: request.checkOutDate,
    nights,
  };
}

async function resolveRegionId(destination: string): Promise<number> {
  const data = await rateHawkFetch<{ regions?: { id?: number; name?: string }[] }>(
    "/search/multicomplete/",
    { query: destination, language: "en" },
  );
  const region = data?.regions?.[0];
  if (!region?.id)
    throw new HotelApiError(`We couldn't find "${destination}". Try a different city.`);
  return region.id;
}

/** Keep only the static fields we render, so cached rows stay small. */
function trimHotelInfo(hotel: RhHotelInfo): RhHotelInfo {
  return {
    ...(hotel.id ? { id: hotel.id } : {}),
    ...(hotel.hid ? { hid: hotel.hid } : {}),
    ...(hotel.name ? { name: hotel.name } : {}),
    ...(hotel.star_rating != null ? { star_rating: hotel.star_rating } : {}),
    ...(hotel.address ? { address: hotel.address } : {}),
    ...(hotel.region ? { region: hotel.region } : {}),
    ...(hotel.latitude != null ? { latitude: hotel.latitude } : {}),
    ...(hotel.longitude != null ? { longitude: hotel.longitude } : {}),
    ...(hotel.images ? { images: hotel.images.slice(0, 30) } : {}),
    ...(hotel.images_ext ? { images_ext: hotel.images_ext.slice(0, 30) } : {}),
    ...(hotel.amenity_groups ? { amenity_groups: hotel.amenity_groups } : {}),
    ...(hotel.description_struct ? { description_struct: hotel.description_struct } : {}),
    ...(hotel.policy_struct ? { policy_struct: hotel.policy_struct } : {}),
    ...(hotel.metapolicy_struct ? { metapolicy_struct: hotel.metapolicy_struct } : {}),
    ...(hotel.check_in_time ? { check_in_time: hotel.check_in_time } : {}),
    ...(hotel.check_out_time ? { check_out_time: hotel.check_out_time } : {}),
    ...(hotel.room_groups
      ? {
          room_groups: hotel.room_groups.map((group) => ({
            ...(group.room_group_id != null ? { room_group_id: group.room_group_id } : {}),
            ...(group.name ? { name: group.name } : {}),
            ...(group.name_struct ? { name_struct: group.name_struct } : {}),
            ...(group.rg_ext ? { rg_ext: group.rg_ext } : {}),
            ...(group.room_amenities ? { room_amenities: group.room_amenities } : {}),
            ...(group.images ? { images: group.images.slice(0, 6) } : {}),
            ...(group.images_ext ? { images_ext: group.images_ext.slice(0, 6) } : {}),
          })),
        }
      : {}),
    cache_version: HOTEL_CONTENT_CACHE_VERSION,
    ...(hotel.metapolicy_extra_info ? { metapolicy_extra_info: hotel.metapolicy_extra_info } : {}),
  };
}

/**
 * Static hotel content comes from our cache. The Content API is only called
 * (once, batched) for hotels seen for the first time or whose cached content
 * is missing or older than the refresh window — never on every search.
 */
async function fetchHotelInfo(refs: string[]): Promise<Map<string, RhHotelInfo>> {
  const keys = Array.from(new Set(refs.map((ref) => refKey(parseHotelRef(ref))).filter(Boolean)));
  const { readCachedHotelContent, writeCachedHotelContent } =
    await import("./hotel-content-cache.server");
  const cached = await readCachedHotelContent<RhHotelInfo>(keys);
  const mapped = new Map(
    [...cached].filter(([, content]) => content.cache_version === HOTEL_CONTENT_CACHE_VERSION),
  );
  const missing = keys.filter((key) => !mapped.has(key)).map(parseHotelRef);
  if (!missing.length) return mapped;

  const hids = missing.flatMap((ref) => (ref.hid ? [ref.hid] : []));
  const ids = missing.flatMap((ref) => (ref.id ? [ref.id] : []));
  try {
    const content = await ratehawkFetch<RhHotelInfo[]>(
      "/api/content/v1/hotel_content_by_ids/",
      {
        ...(hids.length ? { hids } : {}),
        ...(ids.length ? { ids } : {}),
        language: "en",
      },
      { baseUrl: contentBaseUrl() },
    );
    const rows: { key: string; content: RhHotelInfo }[] = [];
    for (const hotel of content ?? []) {
      const trimmed = trimHotelInfo(hotel);
      if (hotel.hid) mapped.set(`hid:${hotel.hid}`, trimmed);
      if (hotel.id) mapped.set(hotel.id, trimmed);
      const key = hotel.hid && hids.includes(hotel.hid) ? `hid:${hotel.hid}` : hotel.id;
      if (key) rows.push({ key, content: trimmed });
    }
    await writeCachedHotelContent(rows);
  } catch (error) {
    // Rates stay usable without static content; details fall back separately.
    console.warn(
      "[Hotels] content API lookup failed",
      error instanceof Error ? error.message : error,
    );
  }
  return mapped;
}

function directHid(destination: string): number | null {
  const match = destination.trim().match(/^(?:hid\s*:?[ ]*)?(\d{6,10})$/i);
  return match?.[1] ? Number(match[1]) : null;
}

export async function searchHotels(request: HotelSearchRequest): Promise<HotelResult[]> {
  const nights = assertValidStay(request);
  const common = {
    checkin: request.checkInDate,
    checkout: request.checkOutDate,
    guests: buildGuests(request),
    residency: (request.nationality ?? "gb").toLowerCase(),
    currency: providerCurrency(request.currency),
    language: "en",
  };

  const hid = directHid(request.destination);
  const data = hid
    ? await rateHawkFetch<{ hotels?: RhSerpHotel[] }>("/search/serp/hotels/", {
        ...common,
        hids: [hid],
      })
    : await rateHawkFetch<{ hotels?: RhSerpHotel[] }>("/search/serp/region/", {
        ...common,
        region_id: await resolveRegionId(request.destination),
        hotels_limit: MAX_HOTELS,
      });

  const hotels = (data?.hotels ?? [])
    .filter((hotel) => (hotel.rates ?? []).length > 0)
    .slice(0, MAX_HOTELS);
  if (!hotels.length) return [];

  const refs = hotels.map(serpRef).filter(Boolean);
  const info = await fetchHotelInfo(refs);
  return hotels
    .map((hotel) => mapHotel(hotel, info.get(serpRef(hotel)), request, nights))
    .sort((a, b) => a.price - b.price);
}

export type HotelStaticDetails = {
  description: string;
  policies: string;
  importantInfo: HotelPolicySection[];
  /** Local hotel times, e.g. "14:00". */
  checkInTime: string | null;
  checkOutTime: string | null;
};

/** "14:00:00" -> "14:00". */
function hotelTime(value: string | null | undefined): string | null {
  const match = value?.trim().match(/^(\d{1,2}):(\d{2})/);
  return match ? `${match[1]!.padStart(2, "0")}:${match[2]}` : null;
}

/** Static details printed on the customer's hotel confirmation (from cache). */
export async function getHotelVoucherDetails(hotelId: string): Promise<{
  checkInTime: string | null;
  checkOutTime: string | null;
  importantInfo: HotelPolicySection[];
} | null> {
  const key = refKey(parseHotelRef(hotelId));
  if (!key) return null;
  const info = (await fetchHotelInfo([key])).get(key);
  if (!info) return null;
  return {
    checkInTime: hotelTime(info.check_in_time),
    checkOutTime: hotelTime(info.check_out_time),
    importantInfo: formatHotelMetapolicy(info.metapolicy_struct, info.metapolicy_extra_info),
  };
}

export async function getHotelDetails(
  hotelId: string,
): Promise<(HotelResult & HotelStaticDetails) | null> {
  const ref = parseHotelRef(hotelId);
  const key = refKey(ref);
  const info = (await fetchHotelInfo([key])).get(key);
  if (!info) return null;

  const images = hotelImages(info);
  const amenities = (info.amenity_groups ?? []).flatMap((g) => g.amenities ?? []);
  const flatten = (blocks: { title?: string; paragraphs?: string[] }[] | undefined) =>
    (blocks ?? [])
      .map((b) =>
        [b.title, ...(b.paragraphs ?? [])]
          .map((text) => stripHtml(text ?? ""))
          .filter(Boolean)
          .join("\n"),
      )
      .filter(Boolean)
      .join("\n\n");
  // "Extra info" repeats metapolicy_extra_info, already shown under Important information.
  const policyBlocks = info.metapolicy_extra_info
    ? (info.policy_struct ?? []).filter((b) => b.title?.trim().toLowerCase() !== "extra info")
    : info.policy_struct;

  return {
    hotelId: info.hid ? `hid:${info.hid}` : (info.id ?? hotelId),
    hotelName: info.name ?? hotelId,
    hotelImage: images[0] ?? null,
    images,
    rating: info.star_rating ?? 0,
    reviewScore: null,
    reviewCount: null,
    location: info.region?.name ?? "",
    address: info.address ?? "",
    latitude: info.latitude ?? null,
    longitude: info.longitude ?? null,
    rooms: [],
    amenities: Array.from(new Set(amenities)),
    price: 0,
    currency: "USD",
    availability: false,
    description: flatten(info.description_struct),
    policies: flatten(policyBlocks),
    importantInfo: formatHotelMetapolicy(info.metapolicy_struct, info.metapolicy_extra_info),
    checkInTime: hotelTime(info.check_in_time),
    checkOutTime: hotelTime(info.check_out_time),
  };
}

export async function getHotelRooms(
  hotelId: string,
  request: HotelSearchRequest,
): Promise<RoomResult[]> {
  assertValidStay(request);
  const currency = providerCurrency(request.currency);
  const ref = parseHotelRef(hotelId);
  const key = refKey(ref);
  // Static room groups come from our content cache (not a live call per page).
  const [data, info] = await Promise.all([
    rateHawkFetch<{ hotels?: RhSerpHotel[] }>("/search/hp/", {
      ...ref,
      checkin: request.checkInDate,
      checkout: request.checkOutDate,
      guests: buildGuests(request),
      residency: (request.nationality ?? "gb").toLowerCase(),
      currency,
      language: "en",
    }),
    fetchHotelInfo([key]).then((map) => map.get(key)),
  ]);
  const context: RoomContext = { groups: info?.room_groups, guests: guestCount(request) };

  const rates = data?.hotels?.[0]?.rates ?? [];
  const seen = new Set<string>();
  const rooms: RoomResult[] = [];
  for (const rate of rates) {
    const room = mapRate(rate, currency, context);
    const dedupeKey = `${room.roomId}|${room.price}|${room.boardType ?? ""}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    rooms.push(room);
  }
  return rooms.sort((a, b) => a.price - b.price);
}

export type PrebookOutcome =
  | { status: "available"; room: RoomResult }
  | { status: "price_changed"; room: RoomResult; previousPrice: number }
  | { status: "unavailable"; message: string };

export async function prebookHotelRate(
  bookHash: string,
  expectedPrice: number,
  expectedCurrency: string,
): Promise<PrebookOutcome> {
  const currency = providerCurrency(expectedCurrency);

  let data: { hotels?: RhSerpHotel[] } | null = null;
  try {
    data = await rateHawkFetch<{ hotels?: RhSerpHotel[] }>("/hotel/prebook/", {
      hash: bookHash,
      price_increase_percent: PREBOOK_PRICE_INCREASE_PERCENT,
    });
  } catch (error) {
    return {
      status: "unavailable",
      message:
        error instanceof HotelApiError
          ? error.message
          : "This rate could not be confirmed. Please pick another room.",
    };
  }

  const rate = data?.hotels?.[0]?.rates?.[0];
  if (!rate) {
    return {
      status: "unavailable",
      message: "This rate has just sold out. Please choose another room.",
    };
  }
  if (!rate.book_hash) {
    return {
      status: "unavailable",
      message: "This rate could not be confirmed. Please choose another room.",
    };
  }

  const room: RoomResult = { ...mapRate(rate, currency), bookHash: rate.book_hash };
  if (!room.price) {
    return {
      status: "unavailable",
      message: "This rate is no longer priced by the hotel. Please choose another room.",
    };
  }
  if (!room.paymentOptions.length) {
    return {
      status: "unavailable",
      message: "This rate no longer has a supported payment method. Please choose another room.",
    };
  }

  const moved = Math.abs(room.price - expectedPrice) > 0.01 || room.currency !== expectedCurrency;
  return moved
    ? { status: "price_changed", room, previousPrice: expectedPrice }
    : { status: "available", room };
}
