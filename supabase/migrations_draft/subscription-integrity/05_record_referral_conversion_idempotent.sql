-- DRAFT — NOT APPLIED. Review before running.
-- record_referral_conversion: make it safe to call twice for the same user at the
-- same time (duplicate webhook deliveries; Stripe events reach both
-- /api/stripe/webhook and /api/webhooks/subscription). Before: two concurrent calls
-- could both see the signup as unconverted and add the commission to
-- partners.total_commission_earned twice.
-- Now: the signup row is locked, and the partner totals are only bumped when this
-- call is the one that flips converted_to_paid false -> true.
-- CREATE OR REPLACE keeps the existing owner and EXECUTE grants.

BEGIN;

CREATE OR REPLACE FUNCTION public.record_referral_conversion(
  p_referred_user_id uuid,
  p_subscription_tier text,
  p_monthly_value numeric
)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_signup        referral_signups%rowtype;
  v_commission    decimal;
  v_partner       partners%rowtype;
begin
  select rs.* into v_signup
  from referral_signups rs
  where rs.referred_user_id = p_referred_user_id
  and not rs.converted_to_paid
  limit 1
  for update;   -- a concurrent caller waits here, then sees converted_to_paid = true

  if not found then return; end if;

  select p.* into v_partner from partners p where p.id = v_signup.partner_id;
  if not found then return; end if;

  v_commission := p_monthly_value * v_partner.commission_rate;

  update referral_signups
  set converted_to_paid    = true,
      converted_at         = now(),
      subscription_tier    = p_subscription_tier,
      commission_amount    = v_commission
  where id = v_signup.id
    and not converted_to_paid;

  if not found then return; end if;   -- someone else converted it first

  update partners
  set total_subscribers_referred = total_subscribers_referred + 1,
      total_commission_earned    = total_commission_earned + v_commission
  where id = v_partner.id;
end;
$function$;

COMMIT;
