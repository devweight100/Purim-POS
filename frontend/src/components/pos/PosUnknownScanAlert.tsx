'use client';

import { useEffect } from 'react';
import { AlertTriangle, Volume2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useUnknownScanStore } from '@/lib/store/unknown-scan-store';

/**
 * High-visibility centered warning box for unknown POS barcode scans.
 *
 * Intentionally rendered WITHOUT `role="dialog"` / focus trap (`pointer-events-none` backdrop)
 * so subsequent barcode scans continue adding valid products to the cart without interruption,
 * while keeping this alert sticky at the center of the screen until the cashier acknowledges it.
 */
export function PosUnknownScanAlert({ onDismissRefocus }: { onDismissRefocus?: () => void }) {
  const items = useUnknownScanStore((s) => s.items);
  const pulseSeq = useUnknownScanStore((s) => s.pulseSeq);
  const dismissAll = useUnknownScanStore((s) => s.dismissAll);

  useEffect(() => {
    if (items.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // Only handle Escape when no modal dialog is open on top
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      e.preventDefault();
      dismissAll();
      onDismissRefocus?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [items.length, dismissAll, onDismissRefocus]);

  if (items.length === 0) return null;

  const latest = items[0];
  const totalMissed = items.reduce((sum, i) => sum + i.count, 0);

  const handleClose = () => {
    dismissAll();
    onDismissRefocus?.();
  };

  return (
    <div
      className="fixed inset-0 z-45 pointer-events-none flex items-center justify-center p-4"
      aria-live="assertive"
    >
      <div
        key={pulseSeq}
        role="alert"
        data-testid="pos-unknown-scan-alert"
        onClick={(e) => e.stopPropagation()}
        className="pointer-events-auto w-full max-w-lg rounded-3xl border-4 border-rose-600 bg-white shadow-[0_24px_70px_rgba(225,29,72,0.42)] overflow-hidden animate-in zoom-in-95 duration-150"
      >
        {/* High-contrast red warning banner */}
        <div className="bg-rose-600 px-5 py-4 text-white flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-7 h-7 text-white" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-lg sm:text-xl font-extrabold tracking-tight">
                  ไม่พบบาร์โค้ดสินค้าในระบบ!
                </h2>
                <Volume2 className="w-4 h-4 text-rose-100 shrink-0" aria-hidden="true" />
              </div>
              <p className="text-xs sm:text-sm text-rose-100 font-medium">
                สินค้าที่ยิงไม่ติด {totalMissed} ครั้ง · สแกนรายการถัดไปต่อได้ทันทีโดยไม่ต้องกดปิดก่อน
              </p>
            </div>
          </div>
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleClose}
            aria-label="ปิดข้อความเตือนบาร์โค้ดไม่พบ"
            className="w-9 h-9 rounded-xl bg-rose-700/80 hover:bg-rose-800 text-white flex items-center justify-center shrink-0 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scanned unknown code(s) */}
        <div className="p-5 space-y-3 bg-rose-50/50">
          <div className="rounded-2xl border-2 border-rose-200 bg-white px-4 py-3.5 text-center">
            <div className="text-xs font-bold uppercase tracking-wider text-rose-600">
              บาร์โค้ดล่าสุดที่สแกนไม่ติด {latest.lastTime ? `(${latest.lastTime})` : ''}
            </div>
            <div
              data-testid="pos-unknown-scan-code"
              className="mt-1 font-mono text-2xl sm:text-3xl font-extrabold text-slate-900 break-all tracking-wide"
            >
              {latest.code}
            </div>
            {latest.convertedCode && (
              <div className="mt-1 text-xs font-semibold text-slate-600">
                ลองแปลงแป้นไทยเป็น <span className="font-mono font-bold">{latest.convertedCode}</span> แล้วก็ไม่พบ
              </div>
            )}
            {latest.count > 1 && (
              <div className="mt-1.5 inline-flex items-center rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-bold text-rose-700">
                ยิงซ้ำรหัสนี้ {latest.count} ครั้ง
              </div>
            )}
          </div>

          {items.length > 1 && (
            <div className="rounded-xl border border-rose-200 bg-white px-3.5 py-2.5 space-y-1 max-h-28 overflow-y-auto">
              <div className="text-[11px] font-bold text-slate-500">
                รหัสอื่นที่สแกนไม่ติดก่อนหน้า ({items.length - 1} รหัส)
              </div>
              {items.slice(1).map((item) => (
                <div key={item.code} className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-mono font-bold text-slate-800 break-all">{item.code}</span>
                  <span className="text-slate-500 shrink-0 tabular-nums">
                    {item.count > 1 ? `×${item.count} · ` : ''}{item.lastTime}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between gap-3 pt-1">
            <span className="text-xs text-slate-600 font-medium">
              ตรวจสอบสินค้าชิ้นที่สแกนไม่ติดก่อนคิดเงิน (กด Esc เพื่อปิด)
            </span>
            <Button
              type="button"
              tabIndex={-1}
              data-testid="pos-unknown-scan-dismiss"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleClose}
              className="bg-rose-600 hover:bg-rose-700 text-white font-bold px-5 h-11 rounded-xl shrink-0"
            >
              รับทราบ / ปิดเตือน
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
