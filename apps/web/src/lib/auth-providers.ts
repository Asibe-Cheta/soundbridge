/**
 * True when the account signs in only through a social provider (Google, Apple, ...) and has no
 * email-and-password login yet. Used by Settings > Security to offer "Set a password".
 */
export function isOAuthOnly(user: { app_metadata?: Record<string, unknown> | null } | null | undefined): boolean {
  const meta = user?.app_metadata ?? {};
  const list = Array.isArray(meta.providers) ? meta.providers : typeof meta.provider === 'string' ? [meta.provider] : [];
  const providers = list.filter((p): p is string => typeof p === 'string' && p.length > 0);
  return providers.length > 0 && !providers.includes('email');
}
