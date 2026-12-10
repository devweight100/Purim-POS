'use client';

import { useState } from 'react';

/**
 * The shop logo on the POS screen (owner 2026-12-10): the logo set in ตั้งค่า > ข้อมูลร้าน, the same picture as the
 * app icon (`/app-icon/<size>`, docs/app-icon.md), so a new logo shows here without a program change. The built-in
 * icon if the picture cannot be loaded.
 */
export function PosShopLogo({ size, className }: { size: 192 | 512; className?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a PNG made by our own route, next/image adds nothing
    <img
      src={failed ? '/icon.svg' : `/app-icon/${size}`}
      alt="โลโก้ร้าน"
      className={className}
      draggable={false}
      onError={() => setFailed(true)}
      data-testid="pos-shop-logo"
    />
  );
}
