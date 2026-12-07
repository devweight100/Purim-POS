'use client';

import { useMemo, useState } from 'react';
import type { Product } from '@/lib/types';
import { matchesOtherNames, searchWords } from '@shared/product-names';

/**
 * Every barcode of the product (`barcodes`: the product_barcodes rows; objects from the server, plain strings in the
 * offline cache). The units carry only the first one, so a part of a second barcode was never found although the
 * whole code scanned fine (owner 2026-12-07).
 */
function extraBarcodes(p: Product): string[] {
  return (p.barcodes || []).map((b) => String((typeof b === 'string' ? b : b?.barcode) || '')).filter(Boolean);
}

/** One search word (lower case) in the product's name, SKU, any barcode, a unit name, or another name. */
function productHasWord(p: Product, word: string): boolean {
  return (
    p.name.toLowerCase().includes(word) ||
    String(p.sku || '').toLowerCase().includes(word) ||
    (p.units || []).some((u) => (u.barcode && u.barcode.toLowerCase().includes(word)) || (u.unitName && u.unitName.toLowerCase().includes(word))) ||
    extraBarcodes(p).some((b) => b.toLowerCase().includes(word)) ||
    matchesOtherNames(p, word)
  );
}

/**
 * POS search rule (both POS layouts): the whole text, or EVERY word of it in any field and any order
 * ("ปูน 50" finds "ปูนซีเมนต์ ตราช้าง 50 กก."). Empty text matches everything.
 */
export function posProductMatches(p: Product, searchQuery: string): boolean {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return true;
  return productHasWord(p, q) || searchWords(q).every((w) => productHasWord(p, w));
}

/**
 * Products matching the search text (posProductMatches: name, SKU, any barcode or unit name, or another name of
 * the product: ชื่อผู้ผลิต / ชื่อ / รหัสสินค้าของผู้ขาย) and the chosen category. Every match, never capped: the screens
 * page what they show.
 */
export function filterPosProducts(products: Product[], searchQuery: string, categoryId: string | null): Product[] {
  return products.filter((p) => (categoryId ? p.categoryId === categoryId : true) && posProductMatches(p, searchQuery));
}

/**
 * Search text, category and "load more" paging of the product grid. Changing the search or the
 * category starts again from the first page.
 */
export function useProductFilter(products: Product[], pageSize: number) {
  const [searchQuery, setSearchQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  // the page count belongs to one search + category; any other filter shows the first page
  const filterKey = `${activeCategory ?? ''}\u0000${searchQuery}`;
  const [paging, setPaging] = useState({ key: filterKey, limit: pageSize });
  const displayLimit = paging.key === filterKey ? paging.limit : pageSize;

  const filteredProducts = useMemo(
    () => filterPosProducts(products, searchQuery, activeCategory),
    [products, searchQuery, activeCategory],
  );
  const visibleProducts = useMemo(() => filteredProducts.slice(0, displayLimit), [filteredProducts, displayLimit]);

  return {
    searchQuery,
    setSearchQuery,
    activeCategory,
    setActiveCategory,
    filteredProducts,
    visibleProducts,
    /** products not shown yet */
    hiddenCount: Math.max(0, filteredProducts.length - displayLimit),
    loadMore: () => setPaging({ key: filterKey, limit: displayLimit + pageSize }),
  };
}

export type ProductFilter = ReturnType<typeof useProductFilter>;
