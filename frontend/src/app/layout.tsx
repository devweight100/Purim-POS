import type { Metadata, Viewport } from "next";
import { Inter, Sarabun } from "next/font/google";
import "./globals.css";
import { uiAreaBootScript } from "@/lib/ui-area";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
});

const sarabun = Sarabun({
  weight: ["300", "400", "500", "600", "700"],
  subsets: ["thai", "latin"],
  variable: "--font-sarabun",
});

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#4f46e5",
};

export const metadata: Metadata = {
  title: "ระบบขายหน้าร้าน ร้านปุริม (Purim POS)",
  description: "ระบบบริหารจัดการจุดขายหน้าร้านและคลังสินค้า ร้านปุริม",
  // the shop's rainbow "P" (public/brand/purim-logo.png) as the tab / home-screen icon (docs/app-icon.md)
  icons: {
    icon: [{ url: "/app-icon/32", sizes: "32x32", type: "image/png" }],
    apple: [{ url: "/app-icon/180", sizes: "180x180", type: "image/png" }],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // suppressHydrationWarning: the boot script sets data-area on <html> before React hydrates
    <html lang="th" suppressHydrationWarning>
      <head>
        {/* back-office area marker for the first paint (lib/ui-area.ts; blue + larger type, POS / shop untouched) */}
        <script dangerouslySetInnerHTML={{ __html: uiAreaBootScript() }} />
        {/* with cookies: on the staff host (Cloudflare Access) a manifest fetched without them never loads, so a phone
            gets no rainbow "P" and no standalone app (app/manifest.webmanifest/route.ts, docs/app-icon.md) */}
        <link rel="manifest" href="/manifest.webmanifest" crossOrigin="use-credentials" />
      </head>
      <body
        className={`${inter.variable} ${sarabun.variable} font-sans antialiased min-h-dvh bg-background text-foreground flex flex-col`}
      >
        {/* back office chrome lives in (backoffice)/layout.tsx; the online shop has its own in shop/layout.tsx */}
        {children}
      </body>
    </html>
  );
}
