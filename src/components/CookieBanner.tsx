import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "@tanstack/react-router";
import { getConsent, OPEN_SETTINGS_EVENT, setConsent, type Consent } from "@/lib/consent";

/** Asks before Google Analytics cookies are used; reopened from "Cookie settings" in the footer. */
export function CookieBanner({ gaId }: { gaId: string | undefined }) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const [choice, setChoice] = useState<Consent | null>(null);
  const [open, setOpen] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  // Read the stored choice after the page loads (it lives in the browser only).
  useEffect(() => {
    const stored = getConsent();
    setChoice(stored);
    setOpen(stored === null);
    const reopen = () => {
      setChoice(getConsent());
      setOpen(true);
      requestAnimationFrame(() => heading.current?.focus());
    };
    window.addEventListener(OPEN_SETTINGS_EVENT, reopen);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, reopen);
  }, []);

  if (!open || pathname.startsWith("/admin")) return null;

  function choose(next: Consent) {
    setConsent(next, gaId);
    setChoice(next);
    setOpen(false);
  }

  return (
    <section
      aria-labelledby="cookie-heading"
      className="fixed inset-x-0 bottom-0 z-[70] border-t border-orange/40 bg-navy text-white shadow-[0_-8px_24px_rgba(7,40,90,0.3)]"
    >
      <div className="container-page flex flex-col gap-4 py-5 md:flex-row md:items-center md:justify-between md:gap-8">
        <div className="max-w-2xl">
          <h2
            id="cookie-heading"
            ref={heading}
            tabIndex={-1}
            className="text-base font-extrabold text-white focus:outline-none"
          >
            Cookies on Amazingfly.ng
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-white/85">
            We'd like to use Google Analytics cookies to see how visitors use the site, so we can
            improve it. They stay off unless you accept.{" "}
            <Link
              to="/cookie-policy"
              className="font-semibold text-white underline underline-offset-4 hover:text-orange"
            >
              Read our Cookie Policy
            </Link>
            {choice && (
              <span className="mt-1 block text-white/70">
                Your current choice: {choice === "granted" ? "accepted" : "declined"}.
              </span>
            )}
          </p>
        </div>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => choose("granted")}
            className="flex-1 whitespace-nowrap rounded-full bg-white px-6 py-2.5 text-sm font-bold text-navy transition-colors hover:bg-orange-tint md:flex-none"
          >
            Accept
          </button>
          <button
            type="button"
            onClick={() => choose("denied")}
            className="flex-1 whitespace-nowrap rounded-full border border-white/60 px-6 py-2.5 text-sm font-bold text-white transition-colors hover:bg-white/10 md:flex-none"
          >
            Decline
          </button>
        </div>
      </div>
    </section>
  );
}
