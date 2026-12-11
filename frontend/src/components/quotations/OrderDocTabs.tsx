'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/**
 * ใบเสนอราคา and บิลสั่งของ (คีย์หลังบ้าน) (docs/quotations-and-picking-check.md). One menu item opens both pages:
 * two items made the sidebar scroll at 1366x768. Kept apart from ออเดอร์ออนไลน์ (owner 2026-12-11).
 */
const TABS = [
  { href: '/quotations', label: 'ใบเสนอราคา' },
  { href: '/customer-orders', label: 'บิลสั่งของ (คีย์หลังบ้าน)' },
];

export function OrderDocTabs() {
  const path = usePathname();
  return (
    <nav aria-label="ใบเสนอราคา และบิลสั่งของ" className="flex flex-wrap gap-2" data-testid="order-doc-tabs">
      {TABS.map((t) => {
        const on = path === t.href;
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={on ? 'page' : undefined}
            className={`inline-flex h-9 items-center rounded-lg border px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
              on ? 'border-sky-600 bg-sky-600 text-white' : 'border-slate-300 bg-white text-slate-800 hover:border-sky-400'
            }`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
