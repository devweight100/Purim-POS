import type { MetadataRoute } from 'next';

export function appManifest(): MetadataRoute.Manifest {
  return {
    name: 'ระบบขายหน้าร้าน ร้านปุริม (Purim POS)',
    short_name: 'ปุริม POS',
    description: 'ระบบบริหารจัดการจุดขายหน้าร้านและคลังสินค้า ร้านปุริม',
    start_url: '/pos',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#4f46e5',
    // long-press the installed app icon: the owner's read-only summary for phones (start_url stays the POS)
    shortcuts: [
      {
        name: 'สรุปร้าน (มือถือ)',
        short_name: 'สรุปร้าน',
        description: 'ยอดขาย สต็อก ราคา และบิล แบบดูอย่างเดียว',
        url: '/m',
        icons: [{ src: '/app-icon/192', sizes: '192x192', type: 'image/png' }],
      },
    ],
    // the shop's rainbow "P" on white with a margin (docs/app-icon.md)
    icons: [
      { src: '/app-icon/192', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/app-icon/512', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/app-icon/192', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/app-icon/512', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}

/** The customer display iPad (docs/customer-display-ipad.md): opens /customer-display full screen, landscape. */
export function displayManifest(): MetadataRoute.Manifest {
  return {
    name: 'จอลูกค้า ร้านปุริม',
    short_name: 'จอลูกค้า',
    start_url: '/customer-display',
    scope: '/customer-display',
    display: 'standalone',
    background_color: '#0f172a',
    theme_color: '#0f172a',
    icons: [
      { src: '/app-icon/192', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/app-icon/512', sizes: '512x512', type: 'image/png', purpose: 'any' },
    ],
  };
}
