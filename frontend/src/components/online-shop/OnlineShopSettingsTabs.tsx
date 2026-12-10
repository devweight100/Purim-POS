'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/**
 * The two pages that set up the LINE shop's look (docs/online-shop-home.md): หน้าแรกร้าน (banners, popular words) and
 * การ์ดสินค้า. One menu item (การ์ดสินค้าร้านออนไลน์) opens them: a second item made the sidebar scroll at 1366x768.
 */
const TABS = [
  { href: '/online-shop-cards', label: 'การ์ดสินค้า' },
  { href: '/online-shop-home', label: 'หน้าแรกร้าน (แบนเนอร์ / คำค้นยอดนิยม)' },
];

export function OnlineShopSettingsTabs() {
  const path = usePathname();
  return (
    <nav aria-label="ตั้งค่าหน้าร้านออนไลน์" className="flex flex-wrap gap-2" data-testid="shop-settings-tabs">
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
