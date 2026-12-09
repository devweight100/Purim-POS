'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { isBackOfficeArea, UI_AREA_ATTR, UI_AREA_BACKOFFICE } from '@/lib/ui-area';

/**
 * Keeps `<html data-area="backoffice">` in step with client-side navigation (the root layout's boot script sets it
 * for the first paint). Going to /pos removes it, so POS never takes the back-office colours or type scale.
 */
export function UiAreaMarker() {
  const pathname = usePathname();
  useEffect(() => {
    const ds = document.documentElement.dataset;
    if (isBackOfficeArea(pathname || '/')) ds[UI_AREA_ATTR] = UI_AREA_BACKOFFICE;
    else delete ds[UI_AREA_ATTR];
  }, [pathname]);
  useEffect(() => () => { delete document.documentElement.dataset[UI_AREA_ATTR]; }, []);
  return null;
}
