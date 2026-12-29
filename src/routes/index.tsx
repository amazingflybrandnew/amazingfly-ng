import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  Banknote,
  BedDouble,
  Building2,
  FileCheck2,
  FileLock2,
  ListChecks,
  MessageCircle,
  MessagesSquare,
  Plane,
  PlaneTakeoff,
  ShieldCheck,
  Stamp,
  Syringe,
  UserCheck,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { HomeHero } from "@/components/HomeHero";
import { getCustomerSuccessRecords } from "@/lib/customer-success-service";
import { Disclaimer } from "@/components/PageParts";
import { contactDetails } from "@/data/contact";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Amazingfly.ng | Amazingfly Travels" },
      {
        name: "description",
        content:
          "Amazingfly Travels helps Nigerian travellers with visa assistance, travel documentation, travel insurance and other essential travel services through Amazingfly.ng.",
      },
      { property: "og:title", content: "Amazingfly.ng | Amazingfly Travels" },
      {
        property: "og:description",
        content:
          "Amazingfly Travels helps Nigerian travellers with visa assistance, travel documentation, travel insurance and other essential travel services through Amazingfly.ng.",
      },
      { property: "og:url", content: "/" },
    ],
    links: [{ rel: "canonical", href: "/" }],
  }),
  component: Home,
});

type Task = {
  label: string;
  description: string;
  icon: LucideIcon;
  link:
    | {
        to:
          | "/visa"
          | "/flights"
          | "/hotels"
          | "/travel-insurance"
          | "/visa-hotel-reservation"
          | "/flight-charter";
      }
    | { to: "/request"; service: string };
};

// Every service, once. Each card goes straight to where the customer does it.
const tasks: Task[] = [
  {
    label: "Apply for a visa",
    description: "Guidance, checklist and application review",
    icon: Stamp,
    link: { to: "/visa" },
  },
  {
    label: "Book a flight",
    description: "Search fares and book",
    icon: Plane,
    link: { to: "/flights" },
  },
  {
    label: "Book a hotel",
    description: "Search hotels worldwide",
    icon: BedDouble,
    link: { to: "/hotels" },
  },
  {
    label: "Travel insurance",
    description: "Cover for your trip",
    icon: ShieldCheck,
    link: { to: "/travel-insurance" },
  },
  {
    label: "Hotel booking for visa",
    description: "Reservation for your application",
    icon: Building2,
    link: { to: "/visa-hotel-reservation" },
  },
  {
    label: "Proof of funds",
    description: "Help with your financial documents",
    icon: Banknote,
    link: { to: "/request", service: "proof-of-funds" },
  },
  {
    label: "Police character certificate",
    description: "For travel and immigration",
    icon: FileCheck2,
    link: { to: "/request", service: "police-character-certificate" },
  },
  {
    label: "Yellow fever card",
    description: "Required by many destinations",
    icon: Syringe,
    link: { to: "/request", service: "yellow-fever-card" },
  },
  {
    label: "Private flight charter",
    description: "Charter a jet for your group",
    icon: PlaneTakeoff,
    link: { to: "/flight-charter" },
  },
];

const steps = [
  { title: "Choose a service", description: "Pick what you need above." },
  { title: "Fill in your details", description: "Tell us about your trip and travellers." },
  { title: "Review and pay", description: "Check everything and the fee before you pay." },
  { title: "We take it from there", description: "We process your request and keep you updated." },
];

const reasons = [
  { icon: UserCheck, text: "Real experts, not bots" },
  { icon: FileLock2, text: "Documents kept confidential" },
  { icon: ListChecks, text: "You always know the next step" },
  { icon: MessagesSquare, text: "WhatsApp, phone and email support" },
];

const cardClass =
  "group flex h-full items-start gap-4 rounded-2xl border border-[#1268d8]/10 bg-white p-5 shadow-[0_14px_34px_-28px_rgba(18,60,115,0.55)] transition hover:-translate-y-0.5 hover:border-[#ff651f]/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0756c7]";

function TaskCard({ task }: { task: Task }) {
  const content = (
    <>
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#eaf3ff] text-[#0756c7] transition-colors group-hover:bg-[#fff1e8] group-hover:text-[#e95516]">
        <task.icon className="h-5 w-5" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-extrabold text-[#123c73]">{task.label}</span>
        <span className="mt-1 block text-sm leading-snug text-[#5a7087]">{task.description}</span>
      </span>
      <ArrowRight
        className="mt-1 h-4 w-4 shrink-0 text-[#9fb3c8] transition-colors group-hover:text-[#e95516]"
        aria-hidden="true"
      />
    </>
  );
  return task.link.to === "/request" ? (
    <Link to="/request" search={{ service: task.link.service }} className={cardClass}>
      {content}
    </Link>
  ) : (
    <Link to={task.link.to} className={cardClass}>
      {content}
    </Link>
  );
}

function Home() {
  const { data: customerSuccesses = [] } = useQuery({
    queryKey: ["customer-successes"],
    queryFn: getCustomerSuccessRecords,
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });

  return (
    <>
      <HomeHero customerSuccesses={customerSuccesses} />

      <section id="services" aria-labelledby="services-heading" className="bg-[linear-gradient(180deg,#e8f0fc_0%,#f1eefb_55%,#fcefe5_100%)]">
        <div className="container-page section-y">
          <h2 id="services-heading" className="text-3xl font-extrabold text-[#123c73] md:text-4xl">
            What do you need today?
          </h2>
          <p className="mt-3 text-base text-[#536f8c]">Choose one and you'll go straight to it.</p>
          <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {tasks.map((task) => (
              <li key={task.label}>
                <TaskCard task={task} />
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section aria-labelledby="how-heading" className="bg-white">
        <div className="container-page section-y">
          <h2 id="how-heading" className="text-3xl font-extrabold text-[#123c73] md:text-4xl">
            How it works
          </h2>
          <ol className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {steps.map((step, index) => (
              <li key={step.title} className="flex gap-4 lg:block">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#0756c7] text-sm font-extrabold text-white">
                  {index + 1}
                </span>
                <span className="block lg:mt-4">
                  <span className="block font-extrabold text-[#123c73]">{step.title}</span>
                  <span className="mt-1 block text-sm leading-relaxed text-[#5a7087]">
                    {step.description}
                  </span>
                </span>
              </li>
            ))}
          </ol>
          <ul className="mt-12 grid gap-3 border-t border-[#1268d8]/10 pt-8 sm:grid-cols-2 lg:grid-cols-4">
            {reasons.map((reason) => (
              <li
                key={reason.text}
                className="flex items-center gap-3 text-sm font-semibold text-[#123c73]"
              >
                <reason.icon className="h-5 w-5 shrink-0 text-[#18a97d]" aria-hidden="true" />
                {reason.text}
              </li>
            ))}
          </ul>
          <div className="mt-10 max-w-3xl">
            <Disclaimer>
              Amazingfly Travels provides visa application assistance but does not guarantee visa
              approval; decisions rest with the embassy. Flight fares and hotel rates come from live
              supplier systems and may change until the booking is confirmed.
            </Disclaimer>
          </div>
        </div>
      </section>

      <section className="container-page pb-16 md:pb-24">
        <div className="relative overflow-hidden rounded-[2rem] bg-[linear-gradient(135deg,_#064ba9_0%,_#1d66ce_48%,_#ff651f_135%)] px-6 py-12 text-center shadow-[0_30px_70px_-35px_rgba(7,86,199,0.7)] md:px-16 md:py-16">
          <h2 className="text-3xl font-extrabold text-white md:text-4xl">
            Not sure where to start?
          </h2>
          <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed text-white/85">
            Tell us about your trip and our team will guide you, any time of day.
          </p>
          <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
            <Button
              asChild
              size="lg"
              className="border-0 bg-white font-extrabold text-[#0756c7] hover:bg-[#fff4ec] hover:text-[#e95516]"
            >
              <Link to="/request">Start a request</Link>
            </Button>
            <Button
              asChild
              size="lg"
              variant="outline"
              className="border-white/70 bg-transparent font-extrabold text-white hover:bg-white/10 hover:text-white"
            >
              <a href={contactDetails.whatsappHref} target="_blank" rel="noreferrer">
                <MessageCircle className="mr-2 h-4 w-4" aria-hidden="true" />
                Chat on WhatsApp
              </a>
            </Button>
          </div>
        </div>
      </section>
    </>
  );
}
