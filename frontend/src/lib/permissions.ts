export interface PermissionUser {
  role?: string;
  permissions?: string[] | null;
}

/**
 * Route -> required permission.
 *  - 'X'              : needs X
 *  - ['X', 'Y']       : needs X OR Y
 *  - [['X','Y'], ['Z']]: needs (X OR Y) AND Z  - used when a page calls several APIs with different guards
 * Keep these in line with the backend @RequirePermissions/@Roles of every API the page loads, otherwise a user
 * sees the page but gets 403s and empty lists.
 */
export type PermissionRequirement = string | string[] | string[][];

export const ROUTE_PERMISSIONS: Record<string, PermissionRequirement> = {
  '/monitor': 'VIEW_REPORTS',
  '/pos': 'POS_SELL',
  '/dashboard': 'VIEW_REPORTS',
  // สินค้าตามผู้จำหน่าย (docs/supplier-products-report.md): GET /reports/supplier-products needs VIEW_REPORTS|MANAGE_PURCHASES,
  // GET /suppliers needs MANAGE_PURCHASES|MANAGE_PAYABLES|MANAGE_INVENTORY (before '/reports': the first match wins)
  '/reports/suppliers': [['VIEW_REPORTS', 'MANAGE_PURCHASES'], ['MANAGE_PURCHASES', 'MANAGE_PAYABLES', 'MANAGE_INVENTORY']],
  '/reports': 'VIEW_REPORTS',
  '/orders': ['POS_SELL', 'VIEW_REPORTS'],
  // GET /online-shop/* needs POS_SELL (approving LINE links additionally POS_DISCOUNT / manager, checked by the API)
  '/online-orders': 'POS_SELL',
  // บิลสั่งของ / ใบเสนอราคา (owner 2026-12-11): /online-shop/* and /quotations need POS_SELL
  '/customer-orders': 'POS_SELL',
  '/quotations': 'POS_SELL',
  // การ์ดสินค้าร้านออนไลน์: GET / PUT /online-shop/card-layout need MANAGE_SETTINGS
  '/online-shop-cards': 'MANAGE_SETTINGS',
  // หน้าแรกร้านออนไลน์: /online-shop/home* need MANAGE_SETTINGS
  '/online-shop-home': 'MANAGE_SETTINGS',
  '/shifts': ['POS_SELL', 'VIEW_REPORTS'],
  '/debts': 'MANAGE_DEBTS',
  '/customers': ['POS_SELL', 'MANAGE_DEBTS', 'VIEW_REPORTS'],
  '/claims': 'MANAGE_CLAIMS',
  '/products': 'MANAGE_INVENTORY',
  '/barcode-labels': 'MANAGE_INVENTORY',
  '/categories': 'MANAGE_INVENTORY',
  '/inventory': 'MANAGE_INVENTORY',
  // GET /claims needs MANAGE_CLAIMS|POS_SELL; GET /suppliers needs MANAGE_PURCHASES|MANAGE_PAYABLES|MANAGE_INVENTORY
  '/claim-inventory': [['MANAGE_CLAIMS', 'POS_SELL'], ['MANAGE_INVENTORY', 'MANAGE_PURCHASES', 'MANAGE_PAYABLES']],
  '/suppliers': 'MANAGE_PURCHASES',
  '/purchase-orders': 'MANAGE_PURCHASES',
  '/payables': 'MANAGE_PAYABLES',
  // The page loads /suppliers and /purchase-orders (MANAGE_PURCHASES) besides /supplier-returns
  '/supplier-returns': 'MANAGE_PURCHASES',
  '/accounts': 'MANAGE_SETTINGS',
  '/finance': 'MANAGE_FINANCE',
  '/approvals': ['APPROVE_OVERRIDES', 'VIEW_REPORTS'],
  '/settings': 'MANAGE_SETTINGS',
  '/users': 'MANAGE_USERS',
  // mobile summary (sales / stock / bills, read-only): GET /reports/dashboard, /products/lookup need VIEW_REPORTS
  '/m': 'VIEW_REPORTS',
};

/** Roles that may open a route whatever their permissions (the backend lets them through as well). */
export const ROUTE_ROLES: Record<string, string[]> = {
  '/m': ['MANAGER'],
};

export function hasPermission(
  user: PermissionUser | null | undefined,
  requiredPermission?: PermissionRequirement
): boolean {
  if (!user) return true; // Standalone / unauthenticated fallback so menus don't disappear
  if (user.role === 'ADMIN') return true;

  const perms = Array.isArray(user.permissions) ? user.permissions : [];
  if (perms.includes('ALL')) return true;

  if (!requiredPermission) return true;

  if (Array.isArray(requiredPermission)) {
    if (requiredPermission.length > 0 && Array.isArray(requiredPermission[0])) {
      return (requiredPermission as string[][]).every((group) => group.some((p) => perms.includes(p)));
    }
    return (requiredPermission as string[]).some((p) => perms.includes(p));
  }

  return perms.includes(requiredPermission);
}

export function canAccessRoute(
  user: PermissionUser | null | undefined,
  pathname: string
): boolean {
  if (!user) return true; // Standalone / unauthenticated fallback so menus don't disappear
  if (user.role === 'ADMIN') return true;

  const perms = Array.isArray(user.permissions) ? user.permissions : [];
  if (perms.includes('ALL')) return true;

  // Exact match or sub-route match
  for (const [route, perm] of Object.entries(ROUTE_PERMISSIONS)) {
    if (pathname === route || pathname.startsWith(route + '/')) {
      if (user.role && ROUTE_ROLES[route]?.includes(user.role)) return true;
      return hasPermission(user, perm);
    }
  }

  return true;
}

/**
 * Back-office pages the POS "เมนูหลัก" button may open, in the sidebar's group order (ภาพรวม & รายงาน,
 * สินค้า & คลังสินค้า, งานขาย & ลูกค้า): admins land on the dashboard, a cashier without reports on the bills.
 */
export const BACK_OFFICE_HOMES = ['/dashboard', '/products', '/orders', '/customers', '/claims', '/shifts'];

/**
 * Where the POS "back to the main menu" button goes for this user: the first back-office page they may open
 * (a cashier without VIEW_REPORTS used to land on the "no access" page), or null = hide the button.
 */
export function backOfficeHomeFor(user: PermissionUser | null | undefined): string | null {
  return BACK_OFFICE_HOMES.find((route) => canAccessRoute(user, route)) ?? null;
}
