import { afterEach, describe, expect, test } from "bun:test";
import { searchHotels } from "./hotels.server";

const originalFetch = globalThis.fetch;
const keys = ["RATEHAWK_KEY_ID", "RATEHAWK_API_TOKEN", "RATEHAWK_ENVIRONMENT", "RATEHAWK_PROXY_URL"];
const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const k of keys) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("Content API host", () => {
  test("production searches use api.ratehawk.com and content uses api.worldota.net", async () => {
    process.env["RATEHAWK_KEY_ID"] = "k";
    process.env["RATEHAWK_API_TOKEN"] = "t";
    process.env["RATEHAWK_ENVIRONMENT"] = "production";
    delete process.env["RATEHAWK_PROXY_URL"];

    const urls: string[] = [];
    globalThis.fetch = (async (input) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith("/search/serp/hotels/")) {
        return Response.json({
          status: "ok",
          data: {
            hotels: [
              {
                hid: 13122482,
                rates: [
                  {
                    book_hash: "h",
                    daily_prices: ["10"],
                    room_name: "Room",
                    payment_options: {
                      payment_types: [{ show_amount: "20", show_currency_code: "USD", amount: "20", currency_code: "USD", type: "now" }],
                    },
                  },
                ],
              },
            ],
          },
        });
      }
      if (url.endsWith("/api/content/v1/hotel_content_by_ids/")) {
        return Response.json({ status: "ok", data: [{ hid: 13122482, name: "Real Dubai Hotel" }] });
      }
      throw new Error(`Unexpected request: ${url}`);
    }) as typeof fetch;

    const results = await searchHotels({
      destination: "13122482",
      checkInDate: "2027-02-10",
      checkOutDate: "2027-02-12",
      guests: { adults: 2, children: 0, childAges: [] },
      rooms: 1,
      nationality: "NG",
      currency: "USD",
    });

    expect(urls[0]).toBe("https://api.ratehawk.com/api/b2b/v3/search/serp/hotels/");
    expect(urls).toContain("https://api.worldota.net/api/content/v1/hotel_content_by_ids/");
    expect(results[0]?.hotelName).toBe("Real Dubai Hotel");
  });
});
