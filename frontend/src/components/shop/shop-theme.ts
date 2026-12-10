/**
 * Look of the LINE shop (docs/online-shop-home.md): light sage background, white rounded cards, a fresh green for
 * buttons and prices. Contrast: white on the button green 5.1:1, price green on white 5.8:1 (WCAG AA for the text
 * sizes used). Written out in full so Tailwind sees every class.
 */
export const shop = {
  /** page background */
  bg: 'bg-[#eef3ea]',
  /** button / active green and its pressed shade */
  green: 'bg-[#367d24] text-white active:bg-[#2d6a1d]',
  greenText: 'text-[#2f7420]',
  greenSoft: 'bg-[#e3f0dc] text-[#24601a]',
  card: 'rounded-2xl bg-white shadow-[0_2px_10px_rgba(40,70,30,0.08)]',
  focus: 'focus-visible:outline focus-visible:outline-4 focus-visible:outline-amber-400',
  /** chips (categories, popular words): >= 44 px tall like every tap target of the shop */
  chip: 'inline-flex min-h-11 shrink-0 items-center justify-center rounded-full px-4 text-base font-semibold',
  chipOff: 'bg-white text-slate-800 shadow-[0_1px_4px_rgba(40,70,30,0.10)] active:bg-slate-100',
  chipOn: 'bg-[#367d24] text-white',
} as const;
