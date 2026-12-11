'use client';

import { create } from 'zustand';
import { api, apiFetch } from '@/lib/api';
import { refreshCustomersIfLoaded } from '@/lib/customer-service';

/** The system service product a POS fee line is sold as (SYS-DELIVERY-FEE, never touches stock). */
export interface DeliveryProduct {
  id: string;
  sku: string;
  name: string;
  unit: string;
}

let cached: DeliveryProduct | null = null;

/** GET /online-shop/delivery-product (created on first use); kept for the session. */
export async function deliveryProduct(): Promise<DeliveryProduct> {
  if (cached) return cached;
  cached = await apiFetch<DeliveryProduct>('/online-shop/delivery-product');
  return cached;
}

/** Saves the member's ค่าส่ง (customers.profile.deliveryFee, the same value the LINE shop and the members page use). */
export async function saveMemberDeliveryFee(customerId: string, fee: number): Promise<void> {
  await api.customers.update(customerId, { deliveryFee: fee } as never);
  await refreshCustomersIfLoaded();
}

/** POS "ค่าส่ง" window (F7): open / closed, shared by both POS layouts and the keyboard handler. */
export const useDeliveryFeeDialog = create<{ open: boolean; setOpen: (open: boolean) => void }>()((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));
