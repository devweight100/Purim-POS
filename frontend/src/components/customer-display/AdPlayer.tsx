'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { DisplayAd } from '@/lib/customer-display/protocol';
import { nextAdIndex, playlistKey as keyOf, scheduleFailedRetry, RETRY_FAILED_MS } from '@/lib/customer-display/playlist';

/**
 * Loops the playlist: images for their duration, videos (muted) until they end. An ad that fails to load is skipped,
 * then retried when the playlist changes or after RETRY_FAILED_MS (a server restart must not blank an ad for good); with nothing playable `fallback` is shown. A playlist change keeps the current ad playing
 * while it is still in the list. A single playable ad stays up (image) or loops (video).
 */
export function AdPlayer({
  items,
  className = '',
  fit = 'contain',
  fallback = null,
}: {
  items: DisplayAd[];
  className?: string;
  fit?: 'cover' | 'contain';
  fallback?: ReactNode;
}) {
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [tick, setTick] = useState(0);

  // a changed playlist (ids / urls) gives every ad a fresh chance; failures also expire on their own
  const playlistKey = keyOf(items);
  const [seenKey, setSeenKey] = useState(playlistKey);
  if (seenKey !== playlistKey) {
    setSeenKey(playlistKey);
    if (failed.size > 0) setFailed(new Set());
  }
  useEffect(() => {
    return scheduleFailedRetry(failed.size > 0, () => setFailed(new Set()), RETRY_FAILED_MS);
  }, [failed]);

  let index = items.findIndex((a) => a.id === currentId && !failed.has(a.id));
  if (index < 0) index = nextAdIndex(items, -1, failed) ?? -1;
  const ad: DisplayAd | undefined = items[index];
  const playable = items.filter((a) => !failed.has(a.id)).length;

  const advance = (nextFailed: ReadonlySet<string> = failed) => {
    const n = nextAdIndex(items, index, nextFailed);
    setCurrentId(n === null ? null : items[n].id);
    setTick((t) => t + 1);
  };
  const advanceRef = useRef(advance);
  useEffect(() => { advanceRef.current = advance; });

  const onError = () => {
    if (!ad) return;
    const nextFailed = new Set(failed).add(ad.id);
    setFailed(nextFailed);
    advance(nextFailed);
  };

  // pin what is showing, so a later playlist change cannot move us off it while it is still listed
  const shownId = ad?.id ?? null;
  if (shownId !== currentId) setCurrentId(shownId);

  const isImage = !!ad && ad.kind !== 'VIDEO';
  const adId = ad?.id;
  const durationSec = ad?.durationSec ?? 8;
  useEffect(() => {
    if (!adId || !isImage) return;
    const t = setTimeout(() => advanceRef.current(), Math.max(1, durationSec) * 1000);
    return () => clearTimeout(t);
  }, [adId, isImage, durationSec, tick]);

  if (!ad) return <>{fallback}</>;
  const media = fit === 'cover' ? 'h-full w-full object-cover' : 'h-full w-full object-contain';
  return (
    <div data-testid="display-ad" className={`overflow-hidden bg-black ${className}`}>
      {ad.kind === 'VIDEO' ? (
        <video key={`${ad.id}-${tick}`} src={ad.url} className={media} autoPlay muted playsInline loop={playable === 1} onEnded={() => advance()} onError={onError} />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={`${ad.id}-${tick}`} src={ad.url} alt="" className={media} onError={onError} />
      )}
    </div>
  );
}
