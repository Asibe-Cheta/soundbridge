import type { NextRequest } from 'next/server';
import { getSiteUrl } from '@/src/lib/site-url';

/**
 * Where a new signing link points. On a Vercel preview it points at that
 * preview (the main site may not have the signing page yet); everywhere else
 * it is the main site address.
 */
export function signingLinkOrigin(request: NextRequest, vercelEnv = process.env.VERCEL_ENV): string {
  if (vercelEnv === 'preview' && request.nextUrl.hostname.endsWith('.vercel.app')) return request.nextUrl.origin;
  return getSiteUrl();
}
