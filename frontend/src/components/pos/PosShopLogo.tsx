/**
 * The shop logo on the POS screen (owner 2026-12-10, "ใช้โลโก้อันนี้"): the owner's rainbow "P"
 * (`public/brand/purim-logo.png`, 512 px transparent PNG), the same logo as the back-office sidebar (`BrandLogo`).
 * docs/app-icon.md §POS screen.
 */
export const POS_LOGO_SRC = '/brand/purim-logo.png';

export function PosShopLogo({ className }: { className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- small static logo, next/image adds nothing
    <img src={POS_LOGO_SRC} alt="โลโก้ร้าน" className={className} draggable={false} data-testid="pos-shop-logo" />
  );
}
