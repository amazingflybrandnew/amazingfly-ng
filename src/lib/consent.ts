/**
 * Cookie consent for Google Analytics, as the Cookie Policy promises:
 * Analytics loads only after the visitor accepts, and they can change their
 * choice at any time from "Cookie settings" in the footer.
 * Everything here runs in the browser only (the site also renders on the server).
 */
const KEY = "af_cookie_consent";
export const OPEN_SETTINGS_EVENT = "af-cookie-settings";

export type Consent = "granted" | "denied";

type GtagWindow = Window & {
  dataLayer?: unknown[];
  gtag?: (...args: unknown[]) => void;
  [key: `ga-disable-${string}`]: boolean | undefined;
};

const isBrowser = () => typeof window !== "undefined";
const gtagWindow = () => window as unknown as GtagWindow;

export function getConsent(): Consent | null {
  if (!isBrowser()) return null;
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? "null") as { choice?: Consent } | null;
    return value?.choice === "granted" || value?.choice === "denied" ? value.choice : null;
  } catch {
    return null;
  }
}

let loaded = false;
function loadAnalytics(gaId: string) {
  const w = gtagWindow();
  w[`ga-disable-${gaId}`] = false;
  if (loaded) return;
  loaded = true;
  w.dataLayer = w.dataLayer || [];
  // gtag must push the arguments object itself, not an array.
  w.gtag = function gtag() {
    // eslint-disable-next-line prefer-rest-params
    w.dataLayer!.push(arguments);
  };
  w.gtag("js", new Date());
  w.gtag("config", gaId);
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${gaId}`;
  document.head.appendChild(script);
}

function stopAnalytics(gaId: string) {
  gtagWindow()[`ga-disable-${gaId}`] = true;
  // Remove the Google Analytics cookies already set on this site.
  const host = location.hostname;
  const domains = ["", host, `.${host}`, `.${host.replace(/^www\./, "")}`];
  for (const name of document.cookie.split(";").map((c) => (c.split("=")[0] ?? "").trim())) {
    if (name !== "_ga" && !name.startsWith("_ga_")) continue;
    for (const domain of domains) {
      document.cookie = `${name}=; Max-Age=0; Path=/${domain ? `; Domain=${domain}` : ""}`;
    }
  }
}

export function setConsent(choice: Consent, gaId: string | undefined) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ choice, at: new Date().toISOString() }));
  } catch {
    // Storage blocked: the choice still applies for this visit.
  }
  if (!gaId) return;
  if (choice === "granted") loadAnalytics(gaId);
  else stopAnalytics(gaId);
}

/** Call once in the browser: loads Analytics for visitors who already accepted. */
export function applyStoredConsent(gaId: string | undefined) {
  if (gaId && getConsent() === "granted") loadAnalytics(gaId);
}

export function openCookieSettings() {
  window.dispatchEvent(new Event(OPEN_SETTINGS_EVENT));
}
