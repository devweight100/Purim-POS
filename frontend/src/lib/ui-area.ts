/**
 * Which screens are "back office" for the area-scoped theme (docs/ui-style.md, owner 2026-12-09):
 * the back office shows blue and a larger type scale through `html[data-area='backoffice']` in globals.css.
 * POS, the online shop and the login / start screens are NOT marked, so they keep their look.
 * The rule lives here once; the root layout's boot script (first paint) and UiAreaMarker (client navigation) use it.
 */
export const NON_BACKOFFICE_PREFIXES: readonly string[] = ['/pos', '/shop', '/login', '/start', '/change-password'];

export const UI_AREA_ATTR = 'area';
export const UI_AREA_BACKOFFICE = 'backoffice';

/** True for a back-office path. Prefixes match whole segments: `/pos` and `/pos/x` are POS, `/possible` is not. */
export function isBackOfficeArea(pathname: string): boolean {
  return !NON_BACKOFFICE_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** Self-contained script for the root layout <head>: marks <html> before the first paint (no purple flash). */
export function uiAreaBootScript(): string {
  return `(function(){try{var x=${JSON.stringify(NON_BACKOFFICE_PREFIXES)},p=location.pathname,d=document.documentElement.dataset;`
    + `for(var i=0;i<x.length;i++){if(p===x[i]||p.indexOf(x[i]+'/')===0){delete d.${UI_AREA_ATTR};return;}}`
    + `d.${UI_AREA_ATTR}=${JSON.stringify(UI_AREA_BACKOFFICE)};}catch(e){}})();`;
}
