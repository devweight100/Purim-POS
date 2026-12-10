import { create } from 'zustand';

/**
 * The counter "ผูก LINE" QR window (docs/line-link-qr.md). Opened from "ส่ง LINE" when the member has no LINE yet
 * (then `onLinked` continues the send) and from the customer form.
 */
export interface LineLinkQrRequest {
  customerId: string;
  customerName: string;
  /** shown as the main button once linked ("ส่งบิลต่อ"); without it the button only closes */
  onLinked?: () => void;
  continueLabel?: string;
}

export interface LineLinkQrAnswer {
  token: string;
  expiresAt: string;
  customerName: string;
  /** LIFF link; null when LINE login is not set (then `path` on this server, for tests in the shop only) */
  url: string | null;
  path: string;
  lineReady: boolean;
  linked: LinkedLine[];
}

export interface LinkedLine {
  lineUserId: string;
  displayName: string | null;
  linkedAt: string | null;
}

export const useLineLinkQr = create<{ req: LineLinkQrRequest | null }>(() => ({ req: null }));

export const openLineLinkQr = (req: LineLinkQrRequest) => useLineLinkQr.setState({ req });
export const closeLineLinkQr = () => useLineLinkQr.setState({ req: null });
