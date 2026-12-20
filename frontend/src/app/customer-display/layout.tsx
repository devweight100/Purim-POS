import type { Metadata, Viewport } from 'next';
import { ManifestLink } from '@/components/common/ManifestLink';

export const metadata: Metadata = {
  title: 'จอลูกค้า',
  robots: { index: false, follow: false },
  // "Add to Home Screen" on the iPad opens full screen without the address bar (docs/customer-display-ipad.md)
  appleWebApp: { capable: true, title: 'จอลูกค้า', statusBarStyle: 'default' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
  themeColor: '#ffffff',
};

/** Customer-facing iPad screen. No back-office shell, no staff login; only the display token's own API. */
export default function CustomerDisplayLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="display-screen fixed inset-0 overflow-hidden bg-white text-slate-900 select-none [-webkit-touch-callout:none]">
      {/* in the server HTML: the Home Screen icon opens /customer-display (not the POS login) */}
      <ManifestLink app="display" />
      {children}
    </div>
  );
}
