'use client';

import { useMemo } from 'react';
import { qrModules, qrPath } from '@/lib/promptpay-qr';
import { displayImageSrc } from '@/lib/customer-display/display-client';

/** The PromptPay QR drawn from the cashier's payload (amount locked), else the account's fixed QR picture. */
export function QrCode({ payload, imageUrl, token, className = '', testId = 'display-qr', label = 'QR พร้อมเพย์' }: { payload: string | null; imageUrl: string | null; token: string | null; className?: string; testId?: string; label?: string }) {
  const modules = useMemo(() => {
    if (!payload) return null;
    try {
      return qrModules(payload);
    } catch {
      return null;
    }
  }, [payload]);
  if (modules) {
    const quiet = 4;
    const n = modules.length + quiet * 2;
    return (
      <svg data-testid={testId} data-payload={payload ?? undefined} role="img" aria-label={label} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" className={`bg-white ${className}`}>
        <rect width={n} height={n} fill="#ffffff" />
        <path d={qrPath(modules, quiet)} fill="#000000" />
      </svg>
    );
  }
  if (imageUrl) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img data-testid="display-qr-image" src={displayImageSrc(imageUrl, token)} alt="QR ชำระเงิน" className={`bg-white object-contain ${className}`} />;
  }
  return null;
}
