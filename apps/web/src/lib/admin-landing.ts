export type AdminRole = { isAdmin: boolean; isProductViewerOnly: boolean };

export type AdminLandingAction = 'loading' | 'show_product_pages' | 'redirect_dashboard' | 'redirect_home';

/**
 * Pure decision for app/admin/page.tsx, split out so the role -> action
 * mapping is testable without a rendering harness. A full admin goes to
 * the real dashboard; a product_viewer sees the page list; anyone else
 * (role resolved to null, meaning /api/admin/me itself denied them) is
 * sent home rather than shown a raw error.
 */
export function resolveAdminLandingAction(role: AdminRole | null, hasError: boolean): AdminLandingAction {
  if (role) {
    return role.isProductViewerOnly ? 'show_product_pages' : 'redirect_dashboard';
  }
  return hasError ? 'redirect_home' : 'loading';
}
