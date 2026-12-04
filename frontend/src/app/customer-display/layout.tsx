import type { Metadata, Viewport } from 'next';

export const metadata: Metadata = {
  title: 'จอลูกค้า',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#0f172a',
};

/** Customer-facing second screen of the Android POS. No back-office shell, no login, no API calls. */
export default function CustomerDisplayLayout({ children }: { children: React.ReactNode }) {
  return <div className="h-dvh w-full overflow-hidden bg-slate-100 text-slate-900 select-none">{children}</div>;
}
