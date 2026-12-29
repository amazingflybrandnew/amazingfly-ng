import { createFileRoute, Link } from "@tanstack/react-router";
import { PageHero, Prose } from "@/components/PageParts";
import { contactDetails } from "@/data/contact";
import { openCookieSettings } from "@/lib/consent";

export const Route = createFileRoute("/cookie-policy")({
  head: () => ({
    meta: [
      { title: "Cookie Policy | Amazingfly.ng" },
      {
        name: "description",
        content:
          "Which cookies and browser storage Amazingfly.ng uses, why, and how to accept or decline analytics cookies.",
      },
      { property: "og:title", content: "Cookie Policy | Amazingfly.ng" },
      {
        property: "og:description",
        content: "Which cookies Amazingfly.ng uses and how to change your choice.",
      },
      { property: "og:url", content: "/cookie-policy" },
    ],
    links: [{ rel: "canonical", href: "/cookie-policy" }],
  }),
  component: CookiePolicy,
});

function CookiePolicy() {
  return (
    <>
      <PageHero
        eyebrow="Legal"
        title="Cookie Policy"
        description="Which cookies and browser storage Amazingfly.ng uses, and how you stay in control of them."
      />
      <Prose>
        <p>
          <strong>Last updated:</strong> 29 December 2026
        </p>

        <h2>What cookies are</h2>
        <p>
          Cookies are small files a website saves in your browser. Similar technology, called local
          storage, keeps small pieces of information in your browser in the same way. This policy
          covers both and explains how Amazingfly Travels uses them on Amazingfly.ng.
        </p>

        <h2>Cookies that are always on</h2>
        <p>
          These are needed for the site to work, so they cannot be switched off. They do not track
          you for advertising.
        </p>
        <div
          className="not-prose overflow-x-auto"
          tabIndex={0}
          role="region"
          aria-label="Cookies that are always on"
        >
          <table className="w-full min-w-[34rem] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border">
                <th className="py-2 pr-4 font-bold">Name</th>
                <th className="py-2 pr-4 font-bold">Purpose</th>
                <th className="py-2 font-bold">How long</th>
              </tr>
            </thead>
            <tbody className="align-top">
              <tr className="border-b border-border">
                <td className="py-2 pr-4">sb-…-auth-token</td>
                <td className="py-2 pr-4">Keeps you signed in to your Amazingfly account.</td>
                <td className="py-2">Until you sign out</td>
              </tr>
              <tr className="border-b border-border">
                <td className="py-2 pr-4">af_cookie_consent</td>
                <td className="py-2 pr-4">
                  Remembers whether you accepted or declined analytics cookies.
                </td>
                <td className="py-2">Until you clear your browser</td>
              </tr>
              <tr className="border-b border-border">
                <td className="py-2 pr-4">amazingfly.selected-flight</td>
                <td className="py-2 pr-4">
                  Remembers the flight you picked while you complete a booking.
                </td>
                <td className="py-2">Until you clear your browser</td>
              </tr>
            </tbody>
          </table>
        </div>

        <h2>Analytics cookies, only if you accept</h2>
        <p>
          With your permission we use Google Analytics to count visits and see which pages are used,
          so we can improve the site. Google Analytics does not tell us who you are. These cookies
          are not set unless you click <strong>Accept</strong> on the cookie banner.
        </p>
        <div
          className="not-prose overflow-x-auto"
          tabIndex={0}
          role="region"
          aria-label="Analytics cookies"
        >
          <table className="w-full min-w-[34rem] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border">
                <th className="py-2 pr-4 font-bold">Name</th>
                <th className="py-2 pr-4 font-bold">Purpose</th>
                <th className="py-2 font-bold">How long</th>
              </tr>
            </thead>
            <tbody className="align-top">
              <tr className="border-b border-border">
                <td className="py-2 pr-4">_ga</td>
                <td className="py-2 pr-4">Tells visits apart, so we can count visitors.</td>
                <td className="py-2">2 years</td>
              </tr>
              <tr className="border-b border-border">
                <td className="py-2 pr-4">_ga_&lt;ID&gt;</td>
                <td className="py-2 pr-4">Keeps track of your current visit.</td>
                <td className="py-2">2 years</td>
              </tr>
            </tbody>
          </table>
        </div>

        <h2>Payment and booking partners</h2>
        <p>
          When you pay, you are taken to our payment provider, Paystack, which sets its own cookies
          to process the payment securely and prevent fraud. Those cookies are covered by Paystack's
          own cookie and privacy policies.
        </p>

        <h2>Changing your choice</h2>
        <p>
          You can change your choice at any time. If you decline after accepting, we stop Google
          Analytics and delete its cookies from your browser.
        </p>
        <p className="not-prose">
          <button
            type="button"
            onClick={openCookieSettings}
            className="rounded-full bg-navy px-6 py-2.5 text-sm font-bold text-white transition-colors hover:bg-navy/90"
          >
            Change cookie settings
          </button>
        </p>
        <p>
          You can also block or delete cookies in your browser settings. If you block the cookies
          that are always on, signing in and booking may stop working.
        </p>

        <h2>More information</h2>
        <p>
          Read our <Link to="/privacy-policy">Privacy Policy</Link> to see how we handle your
          personal information. For questions, email{" "}
          <a href={contactDetails.emailHref}>{contactDetails.email}</a> or call{" "}
          <a href={contactDetails.phoneHref}>{contactDetails.phoneDisplay}</a>.
        </p>
      </Prose>
    </>
  );
}
