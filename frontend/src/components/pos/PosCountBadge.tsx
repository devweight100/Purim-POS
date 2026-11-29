'use client';

interface PosCountBadgeProps {
  count: number;
  testId?: string;
}

/**
 * Notification-style pill badge anchored at the top-right corner of a `relative` POS button.
 * Hidden when count <= 0; `aria-hidden` so screen-reader / Playwright role-by-name queries keep
 * matching the button's own label cleanly.
 */
export function PosCountBadge({ count, testId }: PosCountBadgeProps) {
  if (!Number.isFinite(count) || count <= 0) return null;
  return (
    <span
      data-testid={testId}
      aria-hidden="true"
      className="pointer-events-none absolute -top-2 -right-1.5 z-10 inline-flex min-w-[20px] h-5 items-center justify-center rounded-full bg-rose-600 px-1.5 text-[11px] font-extrabold leading-none text-white ring-2 ring-white shadow-sm tabular-nums"
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}
