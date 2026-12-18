'use client';

/** Corner dot (green = live, grey = reconnecting) and, after a while offline, a thin banner. Never blocks the screen. */
export function ConnectionBadge({ live, showBanner, label }: { live: boolean; showBanner: boolean; label: string }) {
  return (
    <>
      <div
        data-testid="display-status"
        data-live={live ? 'true' : 'false'}
        title={label}
        className={`pointer-events-none fixed bottom-3 right-3 z-50 size-3 rounded-full ${live ? 'bg-emerald-500' : 'bg-slate-400'}`}
      />
      {showBanner && (
        <div data-testid="display-offline-banner" className="pointer-events-none fixed inset-x-0 top-0 z-50 bg-amber-500 py-1.5 text-center text-lg font-semibold text-slate-900">
          กำลังเชื่อมต่อเครื่องแม่…
        </div>
      )}
    </>
  );
}
