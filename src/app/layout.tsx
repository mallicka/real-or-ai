import type { Metadata, Viewport } from "next";
import "@fontsource-variable/bricolage-grotesque/opsz.css";
import "@fontsource-variable/inter";
import "./globals.css";
import { Analytics } from "@/components/Analytics";
import { SiteFooter, SiteHeader } from "@/components/SiteHeader";
import { PREFS_BOOT_SCRIPT } from "@/components/client/prefs";
import { siteUrl } from "@/server/env";

const description = "10 portraits a day. 5 are real photos, 5 are AI. Can you tell which is which?";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: { default: "Real or AI: the daily face test", template: "%s · Real or AI" },
  description,
  applicationName: "Real or AI",
  openGraph: { type: "website", siteName: "Real or AI", title: "Real or AI", description },
  twitter: { card: "summary_large_image", title: "Real or AI", description },
};

export const viewport: Viewport = {
  themeColor: "#12100e",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: PREFS_BOOT_SCRIPT }} />
      </head>
      <body>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        <SiteHeader />
        <main id="main" className="site-main">
          {children}
        </main>
        <SiteFooter />
        <Analytics />
      </body>
    </html>
  );
}
