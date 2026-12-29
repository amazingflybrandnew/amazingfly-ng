import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";

// GA4 Measurement ID. Public by nature (it ships in the page), so it's safe to
// default here; an env var can still override it.
const GA_MEASUREMENT_ID =
  (import.meta.env["VITE_GA_MEASUREMENT_ID"] as string | undefined) || "G-0Q2JYYR4Q8";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { LiveChatWidget } from "@/components/LiveChatWidget";
import { CookieBanner } from "@/components/CookieBanner";
import { applyStoredConsent } from "@/lib/consent";

function NotFoundComponent() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-extrabold text-navy">404</h1>
        <h2 className="mt-4 text-xl font-semibold">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <div className="flex min-h-[60vh] items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight">This page didn't load</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => {
    const gscToken =
      (import.meta.env["VITE_GSC_VERIFICATION"] as string | undefined) ||
      "OSg-lijtUCeYVfMUdSXdWb0GRZeuMa-sklyvvkNdPnY";
    return {
      meta: [
        { charSet: "utf-8" },
        { name: "viewport", content: "width=device-width, initial-scale=1" },
        { title: "Amazingfly.ng | Amazingfly Travels" },
        {
          name: "description",
          content:
            "Amazingfly Travels helps Nigerian travellers with visa assistance, travel documentation, travel insurance and other essential travel services through Amazingfly.ng.",
        },
        { name: "author", content: "Amazingfly Travels" },
        { property: "og:site_name", content: "Amazingfly.ng" },
        { property: "og:type", content: "website" },
        { name: "twitter:card", content: "summary_large_image" },
        { property: "og:title", content: "Amazingfly.ng | Amazingfly Travels" },
        { name: "twitter:title", content: "Amazingfly.ng | Amazingfly Travels" },
        {
          property: "og:description",
          content:
            "Amazingfly Travels helps Nigerian travellers with visa assistance, travel documentation, travel insurance and other essential travel services through Amazingfly.ng.",
        },
        {
          name: "twitter:description",
          content:
            "Amazingfly Travels helps Nigerian travellers with visa assistance, travel documentation, travel insurance and other essential travel services through Amazingfly.ng.",
        },
        {
          property: "og:image",
          content:
            "https://storage.googleapis.com/gpt-engineer-file-uploads/attachments/og-images/7d1e60e5-4708-4187-ae59-1e1e7e092c92",
        },
        {
          name: "twitter:image",
          content:
            "https://storage.googleapis.com/gpt-engineer-file-uploads/attachments/og-images/7d1e60e5-4708-4187-ae59-1e1e7e092c92",
        },
        ...(gscToken ? [{ name: "google-site-verification", content: gscToken }] : []),
      ],
      links: [
        { rel: "stylesheet", href: appCss },
        { rel: "icon", href: "/favicon.ico", sizes: "any" },
        { rel: "icon", href: "/favicon-32x32.png", type: "image/png", sizes: "32x32" },
        { rel: "apple-touch-icon", href: "/apple-touch-icon.png", sizes: "180x180" },
        { rel: "manifest", href: "/site.webmanifest" },
        { rel: "preconnect", href: "https://fonts.googleapis.com" },
        { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
        {
          rel: "stylesheet",
          href: "https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap",
        },
      ],
      // Google Analytics is not loaded here: it loads only after the visitor
      // accepts cookies (see CookieBanner and src/lib/consent.ts).
    };
  },
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const router = useRouter();

  // Load Analytics for visitors who already accepted cookies.
  useEffect(() => {
    applyStoredConsent(GA_MEASUREMENT_ID);
  }, []);

  // Send a GA4 page_view on client-side route changes (the first page view is
  // sent when Analytics loads). No-op until the visitor accepts cookies.
  useEffect(() => {
    const gaId = GA_MEASUREMENT_ID;
    if (!gaId) return;
    return router.subscribe("onResolved", () => {
      const gtag = (globalThis as { gtag?: (...args: unknown[]) => void }).gtag;
      if (typeof gtag === "function") {
        gtag("event", "page_view", {
          page_path: window.location.pathname + window.location.search,
          page_location: window.location.href,
          page_title: document.title,
        });
      }
    });
  }, [router]);

  return (
    <QueryClientProvider client={queryClient}>
      <div className="flex min-h-screen flex-col">
        <SiteHeader />
        <main className="flex-1">
          {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
          <Outlet />
        </main>
        <SiteFooter />
        <LiveChatWidget />
        <CookieBanner gaId={GA_MEASUREMENT_ID} />
      </div>
    </QueryClientProvider>
  );
}
