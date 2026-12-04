'use client';

import { useEffect, useState } from 'react';
import type { DisplayAd } from '@/lib/customer-display/protocol';

/**
 * Loops the playlist: images for their duration, videos (muted) until they end. Minimal on purpose; failure
 * skipping and the empty-playlist fallback are added with the ad management task.
 */
export function AdPlayer({ items, className = '', fit = 'contain' }: { items: DisplayAd[]; className?: string; fit?: 'cover' | 'contain' }) {
  const [index, setIndex] = useState(0);
  const ad = items[index % items.length];
  const next = () => setIndex((i) => (i + 1) % items.length);

  useEffect(() => {
    if (!ad || ad.kind !== 'IMAGE') return;
    const t = setTimeout(next, Math.max(1, ad.durationSec) * 1000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ad?.id, index, items.length]);

  if (!ad) return null;
  const media = fit === 'cover' ? 'h-full w-full object-cover' : 'h-full w-full object-contain';
  return (
    <div data-testid="display-ad" className={`overflow-hidden bg-black ${className}`}>
      {ad.kind === 'VIDEO' ? (
        <video key={`${ad.id}-${index}`} src={ad.url} className={media} autoPlay muted playsInline onEnded={next} onError={next} />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={`${ad.id}-${index}`} src={ad.url} alt="" className={media} onError={next} />
      )}
    </div>
  );
}
