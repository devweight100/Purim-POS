import { cn } from '@/lib/utils';
import { GROUP_STYLE, ROUTE_ICON, routeGroup, type NavGroupId } from './nav-icons';

/**
 * Back-office icons of the readability round (owner 2026-12-09, docs/ui-style.md): Phosphor duotone in the menu
 * group's colour; white on the selected (blue) menu item.
 */
export function NavIcon({ href, group, size = 20, active = false, className }: {
  href: string;
  group?: NavGroupId | null;
  size?: number;
  active?: boolean;
  className?: string;
}) {
  const Icon = ROUTE_ICON[href];
  if (!Icon) return null;
  const g = group ?? routeGroup(href);
  const color = active ? '#ffffff' : g ? GROUP_STYLE[g].color : 'currentColor';
  // colour through CSS (fill = currentColor), so a parent's hover / active styles and tests can read it
  return <Icon weight="duotone" size={size} style={{ color }} aria-hidden="true" className={cn('shrink-0', className)} />;
}

/** The group's icon in a tile of the group's tint (group headings in the sidebar). */
export function GroupTile({ id, size = 30, className }: { id: NavGroupId; size?: number; className?: string }) {
  const s = GROUP_STYLE[id];
  const Icon = s.icon;
  return (
    <span
      aria-hidden="true"
      data-group-tile={id}
      className={cn('inline-flex shrink-0 items-center justify-center rounded-[9px]', className)}
      style={{ width: size, height: size, background: s.tint, color: s.color }}
    >
      <Icon weight="duotone" size={Math.round(size * 0.66)} />
    </span>
  );
}

/** The shop logo (owner's rainbow "P", transparent PNG). */
export function BrandLogo({ size = 40, className }: { size?: number; className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- small static logo, no optimisation needed
    <img src="/brand/purim-logo.png" alt="ร้านปุริม" width={size} height={size} className={cn('shrink-0 select-none', className)} draggable={false} />
  );
}

/** Page-title icon: the page's menu icon (duotone, group colour) in a 42 px tile of the group's tint. */
export function PageTitleIcon({ href }: { href: string }) {
  const g = routeGroup(href);
  const s = g ? GROUP_STYLE[g] : null;
  return (
    <span aria-hidden="true" className="title-tile" style={{ background: s?.tint ?? '#eff6ff' }}>
      <NavIcon href={href} group={g} size={24} />
    </span>
  );
}
