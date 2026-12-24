/**
 * Products ticked on /products, handed over to the photo editor page (kept for this tab only, so a reload of the
 * editor opens the same photos).
 */
const KEY = 'purim-photo-edit-products';

export function setPhotoEditProducts(ids: string[]) {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(ids));
  } catch {
    // blocked storage: the editor opens empty and products can be added there
  }
}

export function getPhotoEditProducts(): string[] {
  try {
    const v: unknown = JSON.parse(window.sessionStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
