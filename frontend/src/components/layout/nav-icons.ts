/**
 * Back-office navigation: menu structure, group colours and the duotone icon of every route (readability round,
 * owner 2026-12-09, docs/ui-style.md). One place for the sidebar, the collapsed rail and the page-title icons.
 * Icons are Phosphor (SVG), drawn with weight="duotone"; in-page controls keep lucide.
 * Owner's order: overview / reports first, then the daily shop work (stock, selling, purchasing); a divider,
 * then money and system pages. Keep BACK_OFFICE_HOMES (lib/permissions.ts, POS "เมนูหลัก") in the same order.
 */
import type { Icon } from '@phosphor-icons/react';
import {
  ArrowsLeftRight, Bank, Barcode, Buildings, CashRegister, ChartBar, ChartPieSlice, ClipboardText,
  ClockCounterClockwise, Coins, DeviceMobile, GearSix, HandCoins, Monitor, Money, Package, Receipt, SealCheck,
  SealWarning, ShieldWarning, ShoppingBag, ShoppingCart, Sparkle, SquaresFour, Stack, Storefront, Tag,
  TreeStructure, TrendUp, Truck, UserGear, Users, UsersThree, Wallet, Warehouse,
  FileText, ListChecks,
} from '@phosphor-icons/react/dist/ssr';

export type PhosphorIcon = Icon;
export type NavGroupId = 'overview' | 'inventory' | 'sales' | 'purchasing' | 'finance' | 'system';

export interface NavItem {
  href: string;
  label: string;
  children?: NavItem[];
  /** Other pages this one item opens (tabs on the page) and is highlighted for: the sidebar must fit 1366x768. */
  also?: string[];
}

export interface NavGroupDef {
  id: NavGroupId;
  title: string;
  items: NavItem[];
  /** Draw a divider (extra space) above this group when a group is shown before it. */
  separatorBefore?: boolean;
}

/** Group colour (icons, active title) and tint (icon tile background). */
export const GROUP_STYLE: Record<NavGroupId, { color: string; tint: string; icon: PhosphorIcon }> = {
  overview: { color: '#2563eb', tint: '#eff6ff', icon: ChartPieSlice },
  inventory: { color: '#d97706', tint: '#fffbeb', icon: Package },
  sales: { color: '#059669', tint: '#ecfdf5', icon: ShoppingCart },
  purchasing: { color: '#0891b2', tint: '#ecfeff', icon: Truck },
  finance: { color: '#e11d48', tint: '#fff1f2', icon: Wallet },
  system: { color: '#475569', tint: '#f1f5f9', icon: GearSix },
};

export const NAV_GROUPS: NavGroupDef[] = [
  {
    id: 'overview',
    title: 'ภาพรวม & รายงาน',
    items: [
      { href: '/dashboard', label: 'แดชบอร์ดสรุปภาพรวม' },
      {
        href: '/reports',
        label: 'รายงาน & สถิติธุรกิจ',
        children: [
          { href: '/reports/sales', label: 'ยอดขาย & กำไรขั้นต้น' },
          { href: '/reports/bestsellers', label: 'สินค้าขายดี & ทำกำไร' },
          { href: '/reports/inventory', label: 'มูลค่าคลัง & สต็อกช้า' },
          { href: '/reports/payments', label: 'ช่องทางชำระ & ปิดกะ' },
          { href: '/reports/customers', label: 'วิเคราะห์ลูกค้า & อายุหนี้' },
          { href: '/reports/purchases', label: 'ยอดจัดซื้อ & สถิติของเคลม' },
          { href: '/reports/suppliers', label: 'สินค้าตามผู้จำหน่าย' },
        ],
      },
      { href: '/m', label: 'มุมมองมือถือ' },
    ],
  },
  {
    id: 'inventory',
    title: 'สินค้า & คลังสินค้า',
    items: [
      { href: '/products', label: 'รายการสินค้า & ราคา' },
      { href: '/barcode-labels', label: 'พิมพ์บาร์โค้ดสินค้า' },
      { href: '/inventory', label: 'คลังสินค้า & สต็อก' },
      { href: '/categories', label: 'หมวดหมู่สินค้า' },
      { href: '/claim-inventory', label: 'สต๊อกของเคลม' },
    ],
  },
  {
    id: 'sales',
    title: 'งานขาย & ลูกค้า',
    items: [
      { href: '/online-orders', label: 'ออเดอร์ออนไลน์' },
      { href: '/quotations', label: 'ใบเสนอราคา & บิลสั่งของ', also: ['/customer-orders'] },
      { href: '/online-shop-cards', label: 'การ์ดสินค้าร้านออนไลน์' },
      { href: '/orders', label: 'ประวัติการขาย (บิล)' },
      { href: '/customers', label: 'ลูกค้าสมาชิก' },
      { href: '/debts', label: 'ลูกหนี้ & ค้างชำระ' },
      { href: '/claims', label: 'เคลมสินค้า (ลูกค้า)' },
      { href: '/shifts', label: 'กะการขาย' },
    ],
  },
  {
    id: 'purchasing',
    title: 'จัดซื้อ & ผู้จำหน่าย',
    items: [
      { href: '/purchase-orders', label: 'ใบสั่งซื้อสินค้า (PO)' },
      { href: '/payables', label: 'เจ้าหนี้การค้า & จ่ายเงิน' },
      { href: '/supplier-returns', label: 'ส่งเคลม & ใบลดหนี้บริษัท' },
      { href: '/suppliers', label: 'บริษัทผู้จำหน่าย' },
    ],
  },
  {
    id: 'finance',
    title: 'การเงิน',
    separatorBefore: true,
    items: [
      { href: '/finance', label: 'เงินสด / บัญชี / ค่าใช้จ่าย' },
      { href: '/accounts', label: 'บัญชีธนาคาร & QR Code' },
      { href: '/approvals', label: 'การอนุมัติ (ส่วนลด / ต่ำกว่าทุน)' },
    ],
  },
  {
    id: 'system',
    title: 'ตั้งค่า & ระบบ',
    items: [
      { href: '/settings', label: 'ตั้งค่าร้าน' },
      { href: '/users', label: 'พนักงาน & สิทธิ์' },
      { href: '/monitor', label: 'มอนิเตอร์ร้าน (Pixel View)' },
    ],
  },
];

/** The duotone icon of each route (owner-approved mockup, 2026-12-09). */
export const ROUTE_ICON: Record<string, PhosphorIcon> = {
  '/pos': CashRegister,
  '/dashboard': SquaresFour,
  '/reports': ChartBar,
  '/reports/sales': TrendUp,
  '/reports/bestsellers': Sparkle,
  '/reports/inventory': Stack,
  '/reports/payments': Coins,
  '/reports/customers': Users,
  '/reports/purchases': Truck,
  '/reports/suppliers': Package,
  '/m': DeviceMobile,
  '/products': Tag,
  '/barcode-labels': Barcode,
  '/inventory': Warehouse,
  '/categories': TreeStructure,
  '/claim-inventory': SealWarning,
  '/online-orders': ShoppingBag,
  '/customer-orders': ListChecks,
  '/quotations': FileText,
  '/online-shop-home': Storefront,
  '/online-shop-cards': Storefront,
  '/orders': Receipt,
  '/customers': UsersThree,
  '/debts': Money,
  '/claims': ShieldWarning,
  '/shifts': ClockCounterClockwise,
  '/purchase-orders': ClipboardText,
  '/payables': HandCoins,
  '/supplier-returns': ArrowsLeftRight,
  '/suppliers': Buildings,
  '/finance': Wallet,
  '/accounts': Bank,
  '/approvals': SealCheck,
  '/settings': GearSix,
  '/users': UserGear,
  '/monitor': Monitor,
};

const hit = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/** The menu group holding a page (its own route, a report under it, or a sub page such as /products/x). */
export function routeGroup(pathname: string): NavGroupId | null {
  return NAV_GROUPS.find((g) => g.items.some((i) => hit(pathname, i.href) || i.also?.some((a) => hit(pathname, a)) || i.children?.some((c) => hit(pathname, c.href))))?.id ?? null;
}
