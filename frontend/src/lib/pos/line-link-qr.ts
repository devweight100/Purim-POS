import { create } from 'zustand';

/**
 * The counter "ผูก LINE" QR window (docs/line-link-qr.md). Opened from "ส่ง LINE" when the member has no LINE yet
 * (then `onLinked` continues the send) and from the customer form.
 */
export interface LineLinkQrRequest {
  /** '' with `signup`: the "สมัครสมาชิก" QR for a walk-in with no member record (owner 2026-12-23) */
  customerId: string;
  customerName: string;
  signup?: boolean;
  /** sign-up QR: the new member, as soon as it is made (the POS puts it on the bill) */
  onSignedUp?: (c: SignupMember) => void;
  /** shown as the main button once linked ("ส่งบิลต่อ"); without it the button only closes */
  onLinked?: () => void;
  continueLabel?: string;
  /** "ส่งไปไลน์ร้านแทน": the customer cannot link now, the bill goes to the shop's LINE group */
  onShop?: () => void;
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
  /** sign-up QR only */
  nonce?: string;
}

export interface SignupMember {
  id: string;
  name: string;
  phone: string | null;
  priceLevel: number;
}

/** GET /online-shop/line-signup-qr/:nonce */
export type SignupStatus =
  | { state: 'waiting' }
  | { state: 'member'; displayName: string | null; customer: SignupMember | null }
  | { state: 'pending'; displayName: string | null; name: string | null; phone: string | null };

export interface LinkedLine {
  lineUserId: string;
  displayName: string | null;
  linkedAt: string | null;
}

export const useLineLinkQr = create<{ req: LineLinkQrRequest | null }>(() => ({ req: null }));

/** the "สมัครสมาชิก" QR for a walk-in */
export const openLineSignupQr = (onSignedUp?: (c: SignupMember) => void) => useLineLinkQr.setState({ req: { customerId: '', customerName: '', signup: true, onSignedUp } });
export const openLineLinkQr = (req: LineLinkQrRequest) => useLineLinkQr.setState({ req });
export const closeLineLinkQr = () => useLineLinkQr.setState({ req: null });
