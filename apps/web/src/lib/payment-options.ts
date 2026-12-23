/**
 * PayPal checkout is not offered for now (founder decision, Dec 2026). The PayPal code stays
 * in place; this only hides the "Card / PayPal" choice so buyers see card payment alone.
 * To offer PayPal again, set NEXT_PUBLIC_PAYPAL_CHECKOUT_ENABLED=true in Vercel and redeploy.
 */
export function isPayPalCheckoutEnabled(value: string | undefined = process.env.NEXT_PUBLIC_PAYPAL_CHECKOUT_ENABLED): boolean {
  return value === 'true';
}

export const PAYPAL_CHECKOUT_ENABLED = isPayPalCheckoutEnabled();
