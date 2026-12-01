import { PRODUCT_VIEWER_HREFS } from '@/src/lib/product-viewer-pages';

/**
 * Pure so it's testable without rendering: while the role is still
 * loading (null), returns an empty list rather than the full one, so a
 * product_viewer never sees a flash of links they can't open.
 */
export function filterNavItemsForRole<T extends { href: string }>(
  items: readonly T[],
  role: { isProductViewerOnly: boolean } | null,
): readonly T[] {
  if (!role) return [];
  if (!role.isProductViewerOnly) return items;
  return items.filter((item) => PRODUCT_VIEWER_HREFS.has(item.href));
}
