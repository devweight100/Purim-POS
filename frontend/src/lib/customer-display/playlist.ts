import type { DisplayAd, DisplayAds } from './protocol';
import type { DisplayMediaItem } from './media-service';

/**
 * Index of the next playable ad after `current` (wrapping), skipping `failedIds`. With a single playable ad it is
 * `current` itself (a lone image stays up, a lone video loops). `current` may be -1 to start from the first ad.
 * Null when nothing is playable.
 */
export function nextAdIndex(items: DisplayAd[], current: number, failedIds: ReadonlySet<string>): number | null {
  const n = items.length;
  for (let step = 1; step <= n; step++) {
    const i = (((current + step) % n) + n) % n;
    if (!failedIds.has(items[i].id)) return i;
  }
  return null;
}

/** The playlist the customer screen gets: active items only, in sortOrder. */
export function buildAds(media: DisplayMediaItem[], idleSec: number, duringSale: boolean): DisplayAds {
  const items: DisplayAd[] = media
    .filter((m) => m.isActive)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((m) => ({ id: m.id, kind: m.kind.toLowerCase() === 'video' ? 'VIDEO' : 'IMAGE', url: m.url, durationSec: m.durationSec }));
  return { items, idleSec, duringSale };
}
