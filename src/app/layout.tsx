import type { Metadata, Viewport } from "next";
import "./globals.css";
import { getSettingsSnapshot } from "@/lib/settings";
import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";
import { appIdentity } from "@/lib/settings/identity";
import { ServiceWorkerRegister } from "@/components/ServiceWorkerRegister";

/** Fonts: self-hosted Inter + Archivo Black in public/fonts (see globals.css @font-face). */

// Title and description follow Settings → Company Profile → Identity
// (Company Profile slice 4, census F7): the seed profile renders exactly
// the historical strings, and a settings read failure falls back to the
// seeds so metadata can never break a page.
export async function generateMetadata(): Promise<Metadata> {
  let settings = DEFAULT_SETTINGS;
  try {
    settings = (await getSettingsSnapshot()).settings;
  } catch {
    // Keep the seed profile.
  }
  const identity = appIdentity(settings);
  return {
    title: identity.title,
    description: `${identity.shortName} staff app`,
    robots: { index: false, follow: false },
    icons: {
      icon: [
        { url: "/favicon.ico", sizes: "any" },
        { url: "/brand/icon-32.png", sizes: "32x32", type: "image/png" },
        { url: "/brand/icon.svg", type: "image/svg+xml" },
      ],
      apple: [{ url: "/apple-icon.png", sizes: "512x512", type: "image/png" }],
    },
    manifest: "/site.webmanifest",
  };
}

export const viewport: Viewport = {
  // Deep Navy (Phase 3 #60): the browser / installed-app title-bar
  // colour. This meta and the manifest theme_color are the only two
  // places #0A1C42 exists — it is not an app colour and never enters
  // a stylesheet or component (grep-fenced, tests/pwa-shell.test.ts).
  // Not company identity.
  themeColor: "#0A1C42",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-PH">
      <body>
        {children}
        <ServiceWorkerRegister />
      </body>
    </html>
  );
}
