import type { Metadata, Viewport } from 'next';

export const metadata: Metadata = {
  title: 'จอลูกค้า',
  robots: { index: false, follow: false },
  // "Add to Home Screen" on the iPad opens full screen without the address bar (docs/customer-display-ipad.md)
  appleWebApp: { capable: true, title: 'จอลูกค้า', statusBarStyle: 'black-translucent' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
  themeColor: '#0f172a',
};

/** Customer-facing iPad screen. No back-office shell, no staff login; only the display token's own API. */
export default function CustomerDisplayLayout({ children }: { children: React.ReactNode }) {
  return <div className="fixed inset-0 overflow-hidden bg-slate-900 text-slate-900 select-none [-webkit-touch-callout:none]">{children}</div>;
}
