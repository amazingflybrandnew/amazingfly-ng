import { createFileRoute, Link } from "@tanstack/react-router";
import { PageHero, Prose } from "@/components/PageParts";
import { contactDetails } from "@/data/contact";

export const Route = createFileRoute("/privacy-policy")({
  head: () => ({
    meta: [
      { title: "Privacy Policy | Amazingfly.ng" },
      {
        name: "description",
        content:
          "How Amazingfly Travels handles the personal information shared with us through Amazingfly.ng.",
      },
      { property: "og:title", content: "Privacy Policy | Amazingfly.ng" },
      {
        property: "og:description",
        content:
          "How Amazingfly Travels handles personal information shared through Amazingfly.ng.",
      },
      { property: "og:url", content: "/privacy-policy" },
    ],
    links: [{ rel: "canonical", href: "/privacy-policy" }],
  }),
  component: PrivacyPolicy,
});

function PrivacyPolicy() {
  return (
    <>
      <PageHero
        eyebrow="Legal"
        title="Privacy Policy"
        description="How Amazingfly Travels collects, uses and protects the personal information you share through Amazingfly.ng."
      />
      <Prose>
        <p>
          <strong>Last updated:</strong> 29 December 2026
        </p>
        <p>
          Amazingfly Travels ("we", "us") runs Amazingfly.ng. We help Nigerian travellers with visa
          applications, travel documents, flights, hotels and travel insurance. To do that we need
          some personal information. This policy explains what we collect, why, who we share it with
          and the rights you have under the Nigeria Data Protection Act 2023.
        </p>

        <h2>Who is responsible for your information</h2>
        <p>
          Amazingfly Travels, {contactDetails.address}, is the data controller. For any privacy
          question or request, email <a href={contactDetails.emailHref}>{contactDetails.email}</a>{" "}
          or call <a href={contactDetails.phoneHref}>{contactDetails.phoneDisplay}</a>.
        </p>

        <h2>Information we collect</h2>
        <ul>
          <li>
            <strong>Account details:</strong> your name, email address, phone number and password
            (stored in a scrambled form we cannot read).
          </li>
          <li>
            <strong>Traveller details:</strong> what the service you choose requires, such as names,
            date of birth, gender, nationality, address, marital status, occupation and passport
            details, for you and anyone you apply for.
          </li>
          <li>
            <strong>Documents you upload:</strong> for example passport pages, photographs, bank
            statements and letters needed for a visa or other application.
          </li>
          <li>
            <strong>Trip and booking details:</strong> destinations, dates, flight and hotel
            choices.
          </li>
          <li>
            <strong>Payment records:</strong> the amount, date and reference of each payment. Card
            details are entered on Paystack's secure page; we never see or store your full card
            number.
          </li>
          <li>
            <strong>Messages:</strong> what you send us through live chat, WhatsApp, email or phone.
          </li>
          <li>
            <strong>Website use:</strong> only if you accept analytics cookies, anonymous
            information about the pages you visit. See our{" "}
            <Link to="/cookie-policy">Cookie Policy</Link>.
          </li>
        </ul>

        <h2>Why we use it</h2>
        <ul>
          <li>
            To provide the service you request, such as preparing and reviewing an application or
            making a booking (to perform our agreement with you).
          </li>
          <li>
            To take payment, issue receipts and keep financial records (to meet legal obligations).
          </li>
          <li>To update you about your request and answer your questions.</li>
          <li>To keep the site secure and prevent fraud (our legitimate interest).</li>
          <li>To improve the site using analytics, only with your consent.</li>
        </ul>
        <p>We do not sell your personal information, and we do not use it for advertising.</p>

        <h2>Who we share it with</h2>
        <p>We share only what each party needs to deliver your service:</p>
        <ul>
          <li>
            Embassies, visa application centres and government offices that handle your application.
          </li>
          <li>
            Airlines and our flight booking partner (Duffel), hotels and our hotel booking partner
            (RateHawk), and travel insurers.
          </li>
          <li>Paystack, to process payments.</li>
          <li>
            Service providers that run the site for us: Supabase (secure database and file storage),
            Vercel (hosting), Resend (service emails) and Google Analytics (only with your consent).
          </li>
          <li>Authorities, where the law requires it.</li>
        </ul>

        <h2>Information sent outside Nigeria</h2>
        <p>
          Some of these providers store or process information outside Nigeria, for example our
          database in the European Union, and embassies of the country you are travelling to. We
          only use providers that protect personal information to a standard the Nigeria Data
          Protection Act accepts, or where the transfer is needed to deliver the service you asked
          for.
        </p>

        <h2>How long we keep it</h2>
        <ul>
          <li>
            Uploaded documents: for as long as your request is open, then for up to 12 months in
            case you need to reapply or query it.
          </li>
          <li>Payment and transaction records: at least 6 years, as Nigerian tax law requires.</li>
          <li>Your account: until you ask us to close it.</li>
        </ul>

        <h2>How we protect it</h2>
        <p>
          Information is sent over encrypted connections, documents are kept in private storage that
          only you and authorised Amazingfly staff can open, and staff access is limited to what
          their work requires.
        </p>

        <h2>Your rights</h2>
        <p>Under the Nigeria Data Protection Act 2023 you can:</p>
        <ul>
          <li>ask for a copy of the information we hold about you;</li>
          <li>ask us to correct it;</li>
          <li>ask us to delete it, where we are not required by law to keep it;</li>
          <li>object to, or ask us to limit, how we use it;</li>
          <li>ask for your information in a format you can take elsewhere;</li>
          <li>withdraw your consent at any time, for example to analytics cookies.</li>
        </ul>
        <p>
          Email <a href={contactDetails.emailHref}>{contactDetails.email}</a> to use any of these
          rights. We reply within 30 days. If you are not satisfied, you can complain to the Nigeria
          Data Protection Commission (NDPC).
        </p>

        <h2>Children</h2>
        <p>
          Applications for travellers under 18 must be made by a parent or guardian, who provides
          the child's information on their behalf.
        </p>

        <h2>Changes to this policy</h2>
        <p>
          We will update this policy when our services change. The current version always appears on
          this page, with the date it was last updated.
        </p>
      </Prose>
    </>
  );
}
