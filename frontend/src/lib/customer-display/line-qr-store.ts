import { create } from 'zustand';

/**
 * LINE QR the cashier puts on the customer display (owner 2026-12-23, docs/customer-display-ipad.md):
 * - `friend`: the shop's LINE OA add-friend QR, shown from the POS "จอลูกค้า" window until hidden (or FRIEND_QR_MS);
 * - `link`: the "ผูก LINE" QR window (LineLinkQrDialog) mirrors its QR while open; `linked` once the account is seen.
 * - `signup` (link with `signup`): the "สมัครสมาชิก" QR for a walk-in (same window, no member yet).
 * The link QR wins while both are set. The publisher masks the member's name.
 */
export const FRIEND_QR_MS = 2 * 60_000;

export interface ShownLinkQr {
  customerId: string;
  customerName: string;
  /** LIFF / public link, or /shop/join?t=… (test profile) */
  url: string;
  linked: boolean;
  /** "สมัครสมาชิก" QR: customerId is '', `linked` = a member was made, `pending` = the phone needs staff approval */
  signup?: boolean;
  pending?: boolean;
}

interface LineQrState {
  /** ms when the add-friend QR was put up; null = not shown */
  friendSince: number | null;
  link: ShownLinkQr | null;
  showFriend: () => void;
  hideFriend: () => void;
  setLink: (l: ShownLinkQr | null) => void;
}

export const useDisplayLineQr = create<LineQrState>((set) => ({
  friendSince: null,
  link: null,
  showFriend: () => set({ friendSince: Date.now() }),
  hideFriend: () => set({ friendSince: null }),
  setLink: (l) =>
    set((s) => {
      const a = s.link;
      if (a === l || (a && l && a.customerId === l.customerId && a.url === l.url && a.linked === l.linked && a.customerName === l.customerName && !!a.signup === !!l.signup && !!a.pending === !!l.pending)) return s;
      return { link: l };
    }),
}));
