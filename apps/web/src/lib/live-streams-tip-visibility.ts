/**
 * product_viewer sees everything else on /admin/live-streams, but not tip
 * amounts (even aggregated per-stream, by currency) -- tip amounts are one
 * of the explicitly excluded categories for this role. Full admins keep it.
 */
export function redactTipTotalsForProductViewer<T extends { tip_totals_by_currency?: unknown }>(
  rows: T[],
  isProductViewerOnly: boolean,
): T[] {
  if (!isProductViewerOnly) return rows;
  return rows.map((row) => {
    const { tip_totals_by_currency, ...rest } = row;
    return rest as T;
  });
}
